// Pago con tarjeta para las retas vía Mercado Pago Checkout Pro.
//  POST {action:"create", token, match_id, return_url} -> {url}   crea el cobro y regresa el link de pago
//  POST {action:"verify", token, payment_id}           -> {paid}  confirma al regresar de Mercado Pago
//  POST/GET ?type=payment&data.id=...                  (webhook de Mercado Pago)
// Requiere el secreto MP_ACCESS_TOKEN. Nunca confía en lo que dice el navegador: siempre consulta el pago en Mercado Pago.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const MP = "https://api.mercadopago.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function mpToken() {
  const t = Deno.env.get("MP_ACCESS_TOKEN");
  if (!t) throw new Error("Falta configurar Mercado Pago (MP_ACCESS_TOKEN)");
  return t;
}

async function mp(path: string, init: RequestInit = {}) {
  const res = await fetch(MP + path, {
    ...init,
    headers: { Authorization: `Bearer ${mpToken()}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Mercado Pago ${res.status}: ${body?.message || "error"}`);
  return body;
}

// Consulta el pago en Mercado Pago y, si está aprobado, lo registra.
async function settle(paymentId: string) {
  const p = await mp(`/v1/payments/${encodeURIComponent(paymentId)}`);
  const [matchId, playerId, w] = String(p.external_reference || "").split(":");
  if (p.status !== "approved" || !matchId || !playerId) return { paid: false, status: p.status };
  const { error } = await db.rpc("retas_card_mark_paid", {
    p_match: matchId, p_player: playerId, p_amount: p.transaction_amount, p_payment_id: String(p.id), p_weeks: Number(w) || 1,
  });
  if (error) throw new Error(error.message);
  return { paid: true, player_id: playerId, match_id: matchId };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    // Webhook de Mercado Pago
    const topic = url.searchParams.get("type") || url.searchParams.get("topic") || body?.type || body?.topic;
    const dataId = url.searchParams.get("data.id") || url.searchParams.get("id") || body?.data?.id;
    if (!body?.action?.startsWith?.("create") && !body?.token && topic) {
      if (topic === "payment" && dataId) await settle(String(dataId));
      return json({ ok: true });
    }

    if (body.action === "create") {
      const { data: info, error } = await db.rpc("retas_card_checkout", { p_token: body.token, p_match: body.match_id, p_weeks: Number(body.weeks) || 1 });
      if (error) return json({ error: error.message }, 400);
      const back = String(body.return_url || "").split("#")[0];
      const date = new Date(info.starts_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" });
      const pref = await mp("/checkout/preferences", {
        method: "POST",
        body: JSON.stringify({
          items: [{ title: info.weeks > 1 || info.already_paid
            ? `Retas del sábado (${info.weeks} sáb. desde ${date}) · ${info.name}`
            : `Reta del sábado ${date} · ${info.name}`, quantity: 1, unit_price: Number(info.total), currency_id: "MXN" }],
          external_reference: `${info.match_id}:${info.player_id}:${info.weeks}`,
          notification_url: `${SUPABASE_URL}/functions/v1/retas-mp`,
          statement_descriptor: "RETAS SABADO",
          back_urls: { success: back, failure: back, pending: back },
          auto_return: "approved",
          payment_methods: { installments: 1 },
        }),
      });
      return json({ url: pref.init_point, total: info.total });
    }

    if (body.action === "verify" && body.payment_id) {
      // El token solo valida que es un jugador real; el pago se confirma con Mercado Pago.
      const { error } = await db.rpc("retas_card_quote", { p_token: body.token, p_match: "00000000-0000-0000-0000-000000000000" });
      if (error && /Link no válido/.test(error.message)) return json({ error: "Link no válido" }, 401);
      return json(await settle(String(body.payment_id)));
    }

    return json({ error: "Acción no válida" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
