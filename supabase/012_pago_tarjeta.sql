-- Pago con tarjeta vía Mercado Pago. La comisión se le suma a quien paga con tarjeta.
alter table public.retas_rsvps drop constraint if exists retas_rsvps_paid_method_check;
alter table public.retas_rsvps add constraint retas_rsvps_paid_method_check
  check (paid_method in ('transfer','cash','prepaid','card'));
alter table public.retas_rsvps add column if not exists mp_payment_id text;

alter table public.retas_matches
  add column if not exists card_enabled boolean not null default false,
  add column if not exists card_fee_pct numeric not null default 3.49,
  add column if not exists card_fee_fixed numeric not null default 4;

-- Cuota por persona = costo / max(confirmados dentro del cupo, mínimo), redondeada hacia arriba.
create or replace function public.retas_per_person(m public.retas_matches) returns numeric
language sql stable security definer set search_path = public as $$
  select ceil(m.cost / greatest(least((select count(*) from retas_rsvps r where r.match_id = m.id and r.status = 'in'), m.max_players), m.min_players, 1))
$$;

-- Total con tarjeta: (cuota + fijo·1.16) / (1 − %·1.16), para que después de comisión + IVA llegue completa la cuota.
create or replace function public.retas_card_total(m public.retas_matches, base numeric) returns numeric
language sql immutable as $$
  select ceil((base + m.card_fee_fixed * 1.16) / (1 - (m.card_fee_pct / 100) * 1.16))
$$;

-- Solo la Edge Function (service_role) usa estas dos.
create or replace function public.retas_card_checkout(p_token text, p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches; r retas_rsvps; base numeric;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if m.id is null or not m.card_enabled then raise exception 'El pago con tarjeta no está activo'; end if;
  select * into r from retas_rsvps where match_id = p_match and player_id = me.id;
  if r.player_id is null or r.status <> 'in' then raise exception 'Primero confirma que vas'; end if;
  if r.paid then raise exception 'Ya está pagado'; end if;
  base := retas_per_person(m);
  return jsonb_build_object('player_id', me.id, 'name', me.name, 'match_id', m.id, 'starts_at', m.starts_at,
                            'base', base, 'total', retas_card_total(m, base));
end $$;

create or replace function public.retas_card_mark_paid(p_match uuid, p_player uuid, p_amount numeric, p_payment_id text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  insert into retas_rsvps(match_id, player_id, status) values (p_match, p_player, 'in')
  on conflict (match_id, player_id) do nothing;
  update retas_rsvps set paid = true, paid_method = 'card', paid_amount = p_amount, paid_at = coalesce(paid_at, now()),
         mp_payment_id = p_payment_id, status = 'in'
   where match_id = p_match and player_id = p_player and (not paid or mp_payment_id = p_payment_id);
end $$;

-- Cotización para mostrar en la app.
create or replace function public.retas_card_quote(p_token text, p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m retas_matches; base numeric;
begin
  perform retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  base := retas_per_person(m);
  return jsonb_build_object('enabled', m.card_enabled, 'base', base, 'total', retas_card_total(m, base));
end $$;

-- Admin: activar tarjeta y ajustar comisión desde la app.
create or replace function public.retas_admin_card_settings(p_token text, p_match uuid, p_enabled boolean, p_pct numeric, p_fixed numeric) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  update retas_matches set card_enabled = coalesce(p_enabled, card_enabled),
    card_fee_pct = coalesce(p_pct, card_fee_pct), card_fee_fixed = coalesce(p_fixed, card_fee_fixed)
  where id = p_match;
end $$;

revoke all on function public.retas_per_person(public.retas_matches), public.retas_card_total(public.retas_matches, numeric),
  public.retas_card_checkout(text, uuid), public.retas_card_mark_paid(uuid, uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.retas_card_checkout(text, uuid), public.retas_card_mark_paid(uuid, uuid, numeric, text) to service_role;
grant execute on function public.retas_card_quote(text, uuid), public.retas_admin_card_settings(text, uuid, boolean, numeric, numeric) to anon, authenticated;
