import { useCallback, useEffect, useMemo, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { balanceTeams, teamStrength, POS, POS_LABEL } from './teams.js';

const sb = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, {
  auth: { persistSession: false },
});
const APP_URL = (import.meta.env.VITE_APP_URL || window.location.origin + window.location.pathname).replace(/\/$/, '');

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

// El token se queda en la URL a propósito: al "Agregar a inicio" el ícono abre con tu link personal
// (en iPhone la app instalada no comparte datos con Safari).
function getToken() {
  const url = new URL(window.location.href);
  let t = url.searchParams.get('t');
  if (!t) {
    try { t = localStorage.getItem('retas_token'); } catch {}
    if (t) { url.searchParams.set('t', t); window.history.replaceState({}, '', url.toString()); }
  }
  if (t) { try { localStorage.setItem('retas_token', t); } catch {} }
  // Si la app se mudó de dirección, manda a cada quien a la nueva con su mismo link.
  const moved = import.meta.env.VITE_MOVED_TO;
  if (moved && t) { window.location.replace(moved.replace(/\/$/, '') + '/?t=' + encodeURIComponent(t)); return null; }
  return t;
}

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

function InstallBanner() {
  const [hidden, setHidden] = useState(() => {
    try { return isStandalone() || localStorage.getItem('retas_install_hidden') === '1'; } catch { return isStandalone(); }
  });
  if (hidden) return null;
  const close = () => { try { localStorage.setItem('retas_install_hidden', '1'); } catch {} setHidden(true); };
  return (
    <div className="card install">
      <span className="grow small">
        <b>Ponla en tu pantalla de inicio</b>
        <br />
        {isIOS()
          ? <>En Safari toca <b>Compartir</b> ⬆️ y luego <b>Agregar a inicio</b>.</>
          : <>En Chrome toca el menú <b>⋮</b> y luego <b>Agregar a la pantalla principal</b> o <b>Instalar app</b>.</>}
      </span>
      <button className="icon" onClick={close} aria-label="Cerrar">✕</button>
    </div>
  );
}

const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Mexico_City' });
const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Mexico_City' });
export const inviteText = (name, link) =>
  `Hola ${name.split(' ')[0]} ⚽ Ya tenemos app para las retas del sábado: ahí confirmas, ves cuánto toca pagar, te tocan equipo y calificas al final.\n\n` +
  `Este es *tu link personal* (no lo compartas):\n${link}\n\n` +
  `La primera vez te pide tu nombre completo y tus posiciones.\n\n` +
  `📲 *Para tenerla como app en tu celular:*\n` +
  `• iPhone: ábrelo en *Safari* (si se abre en WhatsApp, toca "Abrir en Safari"), luego Compartir ⬆️ → *Agregar a inicio*.\n` +
  `• Android: ábrelo en *Chrome*, menú ⋮ → *Instalar app* o *Agregar a la pantalla principal*.`;
const me_prepaid = (state) => Number(state.me?.prepaid_weeks || 0);
const METHOD = { transfer: 'Transferencia', cash: 'Efectivo', prepaid: 'Adelantado', card: 'Tarjeta' };
const fmtShort = (iso) =>
  new Date(iso).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Mexico_City' });
const money = (n) => '$' + Math.round(n).toLocaleString('es-MX');
const initials = (name) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

function Avatar({ name, team }) {
  return <span className={'avatar' + (team ? ' t-' + team : '')}>{initials(name)}</span>;
}

function Stars({ value, onChange }) {
  return (
    <span className="stars">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} className={n <= (value || 0) ? 'on' : ''} onClick={() => onChange(n)} aria-label={n + ' estrellas'}>
          ★
        </button>
      ))}
    </span>
  );
}

export default function App() {
  const [token] = useState(getToken);
  const [forceLogin, setForceLogin] = useState(false);
  const [state, setState] = useState(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('partido');
  useEffect(() => { window.scrollTo(0, 0); }, [tab]);
  const [toast, setToast] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setState(await rpc('retas_state', { p_token: token }));
      setErr('');
    } catch (e) {
      setErr(e.message);
      if (/Link no válido/.test(e.message)) { try { localStorage.removeItem('retas_token'); } catch {} }
    }
  }, [token]);

  // Al regresar de Mercado Pago confirmamos el pago con el servidor (que lo consulta en Mercado Pago).
  useEffect(() => {
    if (!token) return;
    const url = new URL(window.location.href);
    const pid = url.searchParams.get('payment_id') || url.searchParams.get('collection_id');
    if (!pid) return;
    const st = url.searchParams.get('status') || url.searchParams.get('collection_status');
    ['payment_id', 'collection_id', 'status', 'collection_status', 'external_reference', 'payment_type', 'merchant_order_id',
     'preference_id', 'site_id', 'processing_mode', 'merchant_account_id'].forEach((k) => url.searchParams.delete(k));
    window.history.replaceState({}, '', url.toString());
    if (pid === 'null') return;
    sb.functions.invoke('retas-mp', { body: { action: 'verify', token, payment_id: pid } }).then(({ data }) => {
      setToast(data?.paid ? '✅ ¡Pago con tarjeta recibido!' : st === 'pending' || st === 'in_process' ? 'Tu pago está en revisión' : 'El pago no se completó');
      setTimeout(() => setToast(''), 3500);
      load();
    });
  }, [token, load]);

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(id); window.removeEventListener('focus', onFocus); };
  }, [load]);

  const act = useCallback(
    async (fn, args, msg) => {
      try {
        await rpc(fn, { p_token: token, ...args });
        if (msg) { setToast(msg); setTimeout(() => setToast(''), 2200); }
        await load();
      } catch (e) {
        setToast('⚠️ ' + e.message); setTimeout(() => setToast(''), 3500);
      }
    },
    [token, load]
  );

  if (!token || forceLogin) return <Login />;
  if (err && !state)
    return (
      <div className="center">
        <div className="logo">⚽</div>
        {/Link no válido/.test(err) ? (
          <>
            <h1>Este link no funciona</h1>
            <p className="muted">
              Puede que se haya cortado al copiarlo. Entra con tu nombre y PIN, o pide a un admin que te reenvíe tu link.
            </p>
            <button className="btn yes" onClick={() => { window.history.replaceState({}, '', window.location.pathname); setForceLogin(true); }}>Entrar con mi nombre</button>
          </>
        ) : (
          <>
            <h1>Algo falló</h1>
            <p className="muted">{err}. Revisa tu internet.</p>
            <button className="btn" onClick={load}>Reintentar</button>
          </>
        )}
      </div>
    );
  if (!state) return <div className="center"><div className="spinner" /></div>;

  const ctx = { state, act, token, load, setToast, setTab };
  if (!state.me.onboarded)
    return (
      <div className="app">
        <Onboarding {...ctx} />
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  const isAdmin = state.me.is_admin;
  // Antes del próximo partido, "Resultado" sigue mostrando el anterior para votar MVP, anotar goles y calificar.
  const rstate = state.prev && !state.match?.ratings_open
    ? { ...state, match: state.prev.match, rsvps: state.prev.rsvps, my_ratings: state.prev.my_ratings }
    : state;
  const resultOpen = !!rstate.match?.ratings_open;
  const tabs = [
    ['partido', 'Partido', '📅'],
    ['pagos', 'Pagos', '💸'],
    ['equipos', 'Equipos', '👕'],
    ['calificar', resultOpen ? 'Resultado' : 'Calificar', '⭐'],
    ...(isAdmin ? [['admin', 'Admin', '⚙️']] : []),
  ];

  return (
    <div className="app">
      <header className="top">
        <div>
          <div className="eyebrow">Retas del sábado</div>
          <div className="hello">Hola, {state.me.name.split(' ')[0]}</div>
        </div>
        <span>
          <button className="icon" onClick={load} aria-label="Actualizar">↻</button>
          <button className="me-btn" onClick={() => setTab('perfil')} aria-label="Mi perfil"><Avatar name={state.me.name} /></button>
        </span>
      </header>
      <main>
        {tab === 'partido' && <InstallBanner />}
        {tab === 'partido' && <PinNudge token={token} go={() => setTab('perfil')} />}
        {tab === 'partido' && resultOpen ? (
          <button className="card nudge" onClick={() => setTab('calificar')}>
            <span className="grow">
              <b>⚽ {rstate !== state ? `Partido del ${fmtDate(rstate.match.starts_at)}` : 'Ya terminó el partido'}</b>
              <small>Anota tus goles y asistencias, vota por el MVP y ve el marcador.</small>
            </span>
            <span>›</span>
          </button>
        ) : tab === 'partido' && <RateNudge token={token} total={state.players.length - 1} go={() => setTab('calificar')} />}
        {!state.match ? (
          <NoMatch isAdmin={isAdmin} go={() => setTab('admin')} />
        ) : tab === 'partido' ? (
          <Partido {...ctx} />
        ) : tab === 'pagos' ? (
          <Pagos {...ctx} />
        ) : tab === 'equipos' ? (
          <Equipos {...ctx} />
        ) : tab === 'calificar' ? (
          <Calificar {...ctx} state={rstate} />
        ) : null}
        {tab === 'admin' && isAdmin && <Admin {...ctx} />}
        {tab === 'perfil' && <Perfil {...ctx} />}
      </main>
      <nav className="tabs">
        {tabs.map(([k, label, icon]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function NoMatch({ isAdmin, go }) {
  return (
    <div className="card center-card">
      <p>Todavía no hay partido programado.</p>
      {isAdmin && <button className="btn" onClick={go}>Crear partido</button>}
    </div>
  );
}

// Derivados comunes
function useDerived(state) {
  return useMemo(() => {
    const byId = Object.fromEntries(state.players.map((p) => [p.id, p]));
    const m = state.match;
    // Los que ya pagaron tienen prioridad (por orden de pago); luego los demás por orden de confirmación.
    const t = (x) => new Date(x).getTime();
    const ins = state.rsvps
      .filter((r) => r.status === 'in' && byId[r.player_id])
      .sort((a, b) => (b.paid ? 1 : 0) - (a.paid ? 1 : 0) || (a.paid ? t(a.paid_at) - t(b.paid_at) : t(a.responded_at) - t(b.responded_at)));
    const closed = !!(m?.rsvp_closes_at && Date.now() > t(m.rsvp_closes_at));
    const payLate = !!(m?.pay_deadline && Date.now() > t(m.pay_deadline));
    const confirmed = ins.slice(0, m?.max_players ?? 99);
    const waitlist = ins.slice(m?.max_players ?? 99);
    const outs = state.rsvps.filter((r) => r.status === 'out' && byId[r.player_id]);
    const answered = new Set(state.rsvps.map((r) => r.player_id));
    const pending = state.players.filter((p) => !answered.has(p.id));
    const mine = state.rsvps.find((r) => r.player_id === state.me.id);
    const perPerson = m ? Math.ceil(m.cost / Math.max(confirmed.length, m.min_players || 1)) : 0;
    return { byId, ins, confirmed, waitlist, outs, pending, mine, perPerson, closed, payLate };
  }, [state]);
}

function Partido({ state, act }) {
  const m = state.match;
  const d = useDerived(state);
  const isAdmin = state.me.is_admin;
  const myIdx = d.ins.findIndex((r) => r.player_id === state.me.id);
  const [picker, setPicker] = useState(null);

  const share = () => {
    const lines = [
      `⚽ *Reta ${fmtDate(m.starts_at)} ${fmtTime(m.starts_at)}* en ${m.venue}`,
      `Van ${d.confirmed.length}/${m.max_players}` + (d.waitlist.length ? ` (+${d.waitlist.length} en espera)` : ''),
      d.pending.length ? `Faltan por responder: ${d.pending.map((p) => p.name).join(', ')}` : '',
      `Confirma y paga aquí 👉 ${APP_URL}`,
    ].filter(Boolean);
    window.open('https://wa.me/?text=' + encodeURIComponent(lines.join('\n')), '_blank');
  };

  const gate = () => {
    const names = d.confirmed.map((r, i) => `${i + 1}. ${d.byId[r.player_id].name}`);
    const text = `Hola Jessica, buen día. Esta es la lista para la cancha del ${fmtDate(m.starts_at)} a las ${fmtTime(m.starts_at)}:\n${names.join('\n')}\n¡Gracias!`;
    const phone = (m.gate_phone || '').replace(/\D/g, '');
    window.open(`https://wa.me/${phone}?text=` + encodeURIComponent(text), '_blank');
  };

  const row = (r, i, extra) => {
    const p = d.byId[r.player_id];
    return (
      <li key={r.player_id} onClick={isAdmin ? () => setPicker(p) : undefined}>
        {i != null && <span className="num">{i + 1}</span>}
        <Avatar name={p.name} />
        <span className="grow">
          {p.name}
          <small>{POS_LABEL[p.primary_pos]}</small>
        </span>
        {extra}
      </li>
    );
  };

  return (
    <>
      <section className="card hero">
        <div className="hero-date">
          <span className="cal">
            <b>{new Date(m.starts_at).toLocaleDateString('es-MX', { month: 'short', timeZone: 'America/Mexico_City' })}</b>
            {new Date(m.starts_at).toLocaleDateString('es-MX', { day: 'numeric', timeZone: 'America/Mexico_City' })}
          </span>
          <div>
            <h2>{fmtDate(m.starts_at)}</h2>
            <div className="muted">{fmtTime(m.starts_at)} · {m.venue}</div>
          </div>
        </div>
        {(m.rsvp_closes_at || m.pay_deadline) && (
          <div className="deadlines">
            {m.rsvp_closes_at && <span className={d.closed ? 'pill bad' : 'pill'}>Confirmar hasta {fmtShort(m.rsvp_closes_at)}</span>}
            {m.pay_deadline && <span className={d.payLate ? 'pill bad' : 'pill'}>Pagar hasta {fmtShort(m.pay_deadline)}</span>}
          </div>
        )}
        {m.notes && <p className="note">{m.notes}</p>}
        <div className="meter">
          <div style={{ width: Math.min(100, (d.confirmed.length / m.max_players) * 100) + '%' }} />
        </div>
        <div className="meter-label">
          <b>{d.confirmed.length}</b> de {m.max_players} confirmados
          {d.confirmed.length < m.min_players && <span className="warn"> · faltan {m.min_players - d.confirmed.length} para el mínimo</span>}
        </div>
        <div className="rsvp">
          <button
            disabled={d.closed && !isAdmin}
            className={'btn big ' + (d.mine?.status === 'in' ? 'yes on' : 'yes')}
            onClick={() => act('retas_rsvp', { p_match: m.id, p_status: 'in' }, '¡Listo, vas! Ahora paga en la pestaña Pagos')}
          >
            👍 Voy
          </button>
          <button
            disabled={d.closed && !isAdmin}
            className={'btn big ' + (d.mine?.status === 'out' ? 'no on' : 'no')}
            onClick={() => act('retas_rsvp', { p_match: m.id, p_status: 'out' }, 'Anotado, no vas')}
          >
            😢 No voy
          </button>
        </div>
        {d.closed && <p className="muted center-text small">Las confirmaciones ya cerraron.</p>}
        {myIdx >= m.max_players && <p className="warn center-text">Estás en lista de espera (#{myIdx - m.max_players + 1}). Si pagas, subes en la lista.</p>}
      </section>

      {isAdmin && (
        <div className="row-btns">
          <button className="btn ghost grow" onClick={share}>Resumen al grupo</button>
          <button className="btn ghost grow" onClick={gate}>Lista a Jess (caseta)</button>
        </div>
      )}
      {isAdmin && <p className="hint">Toca a un jugador para marcarlo como que va o no va (si te respondió por WhatsApp).</p>}

      <h3>Van ({d.confirmed.length})</h3>
      <ul className="list">{d.confirmed.map((r, i) => row(r, i, <>
        {r.no_show && <span className="pill warn">No vino</span>}
        {r.paid ? <span className="pill ok">Pagado</span> : <span className="pill bad">Sin pagar</span>}
      </>))}</ul>
      {d.waitlist.length > 0 && (
        <>
          <h3>Lista de espera ({d.waitlist.length})</h3>
          <ul className="list">{d.waitlist.map((r, i) => row(r, i))}</ul>
        </>
      )}
      <h3>Sin responder ({d.pending.length})</h3>
      <ul className="list dim">
        {d.pending.map((p) => (
          <li key={p.id} onClick={isAdmin ? () => setPicker(p) : undefined}>
            <Avatar name={p.name} />
            <span className="grow">{p.name}</span>
          </li>
        ))}
      </ul>
      <h3>No van ({d.outs.length})</h3>
      <ul className="list dim">{d.outs.map((r) => row(r))}</ul>

      {picker && (
        <Sheet onClose={() => setPicker(null)} title={picker.name}>
          <div className="stack">
            {[['in', '👍 Va'], ['out', '😢 No va'], [null, 'Sin responder']].map(([s, l]) => (
              <button key={l} className="btn wide" onClick={() => { act('retas_admin_set_rsvp', { p_match: m.id, p_player: picker.id, p_status: s }, 'Actualizado'); setPicker(null); }}>
                {l}
              </button>
            ))}
            {(() => {
              const r = state.rsvps.find((x) => x.player_id === picker.id && x.status === 'in');
              if (!r) return null;
              return (
                <button className="btn wide no" onClick={() => { act('retas_admin_no_show', { p_match: m.id, p_player: picker.id, p_no_show: !r.no_show }, r.no_show ? 'Marcado: sí vino' : 'Marcado: no vino'); setPicker(null); }}>
                  {r.no_show ? '↩️ Sí vino (quitar "No vino")' : '🚫 Confirmó y no vino'}
                </button>
              );
            })()}
            <p className="muted small">"No vino" lo deja en la lista y con su pago pendiente, pero no cuenta como que jugó.</p>
          </div>
        </Sheet>
      )}
    </>
  );
}

function Sheet({ title, children, onClose }) {
  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <b>{title}</b>
          <button className="icon" onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Pagos({ state, act, setToast, token }) {
  const m = state.match;
  const d = useDerived(state);
  const isAdmin = state.me.is_admin;
  const paid = d.confirmed.filter((r) => r.paid);
  const collected = Math.min(m.cost, paid.length * d.perPerson);
  const [picker, setPicker] = useState(null);
  const iAmIn = d.mine?.status === 'in';
  const [quote, setQuote] = useState(null);
  const [paying, setPaying] = useState(false);
  useEffect(() => {
    if (m.card_enabled) rpc('retas_card_quote', { p_token: token, p_match: m.id }).then(setQuote).catch(() => {});
  }, [m.id, m.card_enabled, d.confirmed.length, token]);
  const payCard = async (weeks = 1) => {
    setPaying(true);
    const { data, error } = await sb.functions.invoke('retas-mp', { body: { action: 'create', token, match_id: m.id, weeks, return_url: window.location.href } });
    if (data?.url) { window.location.href = data.url; return; }
    setPaying(false);
    setToast('⚠️ ' + (data?.error || error?.message || 'No se pudo abrir Mercado Pago')); setTimeout(() => setToast(''), 3500);
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(m.payment_info); setToast('Copiado'); setTimeout(() => setToast(''), 1500); } catch {}
  };

  const owe = d.confirmed.filter((r) => !r.paid && !r.claimed_paid);
  const claimed = d.confirmed.filter((r) => !r.paid && r.claimed_paid);

  const remind = () => {
    const text = `💸 Reta ${fmtDate(m.starts_at)}: faltan de pagar ${owe.concat(claimed).map((r) => d.byId[r.player_id].name).join(', ')}. Son ${money(d.perPerson)} c/u. ${APP_URL}`;
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  };

  const row = (r, extra) => {
    const p = d.byId[r.player_id];
    return (
      <li key={r.player_id} onClick={isAdmin ? () => setPicker(r) : undefined}>
        <Avatar name={p.name} />
        <span className="grow">{p.name}</span>
        {extra}
      </li>
    );
  };

  return (
    <>
      <section className="card">
        <div className="eyebrow">Cancha</div>
        <div className="amount">{money(collected)} <span className="muted">de {money(m.cost)}</span></div>
        <div className="meter"><div style={{ width: (collected / m.cost) * 100 + '%' }} /></div>
        <div className="meter-label">
          {paid.length}/{d.confirmed.length} pagados · <b>{money(d.perPerson)} por persona</b>
        </div>
        <small className="muted">Se divide entre los confirmados (mínimo {m.min_players}){d.closed ? '' : ' y puede bajar si se confirman más'}.</small>
      </section>

      {iAmIn && (
        <section className="card">
          {d.mine.paid ? (
            <p className="ok-text">✅ Ya está registrado tu pago ({METHOD[d.mine.paid_method].toLowerCase()}). ¡Gracias!</p>
          ) : (
            <>
              <div className="eyebrow">Tu pago: {money(d.perPerson)}</div>
              {m.pay_deadline && <p className={d.payLate ? 'warn small' : 'muted small'}>Fecha límite: {fmtShort(m.pay_deadline)}</p>}
              {m.payment_info ? (
                <pre className="payinfo" onClick={copy}>{m.payment_info}<small>Toca para copiar</small></pre>
              ) : (
                <p className="muted">Pregunta al admin a qué cuenta transferir.</p>
              )}
              <button
                className={'btn wide ' + (d.mine.claimed_paid ? 'ghost' : 'yes')}
                onClick={() => act('retas_claim_paid', { p_match: m.id, p_claim: !d.mine.claimed_paid }, d.mine.claimed_paid ? 'Quitado' : 'Avisado. El admin lo confirma.')}
              >
                {d.mine.claimed_paid ? 'Deshacer "ya transferí"' : 'Ya transferí'}
              </button>
              <small className="muted">Si pagas en efectivo, el admin lo marca cuando lo reciba.</small>
            </>
          )}
        </section>
      )}

      {quote?.enabled && (
        <section className="card">
          <div className="eyebrow">💳 Pagar con tarjeta</div>
          {d.mine?.paid ? (
            <>
              <p className="muted small">Ya pagaste este sábado. Puedes adelantar el siguiente y quedará a tu favor.</p>
              <button className="btn wide card-btn" disabled={paying} onClick={() => payCard(1)}>
                {paying ? 'Abriendo Mercado Pago…' : `Adelantar el próximo sábado · ${money(quote.total)}`}
              </button>
            </>
          ) : (
            <>
              <p className="muted small">Pagar también confirma tu lugar. Se marca pagado solo.</p>
              <button className="btn wide card-btn" disabled={paying} onClick={() => payCard(1)}>
                {paying ? 'Abriendo Mercado Pago…' : `Este sábado · ${money(quote.total)}`}
              </button>
              <button className="btn wide card-btn alt" disabled={paying} onClick={() => payCard(2)}>
                {`Este y el próximo · ${money(quote.total2)}`}
              </button>
            </>
          )}
          <small className="muted">Incluye la comisión de Mercado Pago ({money(quote.total - quote.base)} por sábado aprox.).</small>
          {me_prepaid(state) > 0 && <p className="ok-text small">Tienes {me_prepaid(state)} sábado(s) a favor.</p>}
        </section>
      )}

      {isAdmin && (owe.length > 0 || claimed.length > 0) && (
        <button className="btn ghost wide" onClick={remind}>Recordar a los que deben por WhatsApp</button>
      )}
      {isAdmin && <p className="hint">Toca a un jugador para registrar su pago.</p>}

      {claimed.length > 0 && (
        <>
          <h3>Dicen que ya transfirieron ({claimed.length})</h3>
          <ul className="list">{claimed.map((r) => row(r, <span className="pill warn">Por confirmar</span>))}</ul>
        </>
      )}
      <h3>Confirmaron y no han pagado ({owe.length})</h3>
      <ul className="list">{owe.map((r) => row(r, <span className="pill bad">Debe {money(d.perPerson)}</span>))}</ul>
      <h3>Pagados ({paid.length})</h3>
      <ul className="list">
        {paid.map((r) => row(r, <span className="pill ok">{METHOD[r.paid_method]}</span>))}
      </ul>

      {picker && (
        <Sheet onClose={() => setPicker(null)} title={d.byId[picker.player_id].name}>
          <div className="stack">
            {[['transfer', 'Transferencia'], ['cash', 'Efectivo']].map(([method, label]) =>
              [1, 2].map((w) => (
                <button key={method + w} className="btn wide yes" onClick={() => { act('retas_admin_set_paid', { p_match: m.id, p_player: picker.player_id, p_paid: true, p_method: method, p_weeks: w }, w > 1 ? 'Pago registrado (+1 sábado a favor)' : 'Pago registrado'); setPicker(null); }}>
                  {label} · {w === 1 ? 'este sábado' : 'este y el próximo'}
                </button>
              ))
            )}
            <button className="btn wide no" onClick={() => { act('retas_admin_set_paid', { p_match: m.id, p_player: picker.player_id, p_paid: false, p_method: null }, 'Marcado sin pagar'); setPicker(null); }}>
              No ha pagado
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}

function TeamColumn({ title, team, players, teams, onTap, showScore }) {
  const list = players
    .filter((p) => teams[p.id] === team)
    .sort((a, b) => POS.indexOf(a.primary_pos) - POS.indexOf(b.primary_pos));
  const st = teamStrength(players, teams, team);
  return (
    <div className={'team team-' + team}>
      <div className="team-head">
        <b>{title}</b>
        <span>{st.n} jug.{showScore && ' · ' + st.total.toFixed(1)}</span>
      </div>
      {list.map((p) => (
        <button key={p.id} className="team-row" onClick={onTap ? () => onTap(p) : undefined}>
          <span className="pos">{p.primary_pos}</span>
          <span className="grow">{p.name}</span>
          {showScore && <small>{Number(p.score ?? 3).toFixed(1)}</small>}
        </button>
      ))}
    </div>
  );
}

function Equipos({ state, act }) {
  const m = state.match;
  const d = useDerived(state);
  const isAdmin = state.me.is_admin;
  const confirmedIds = new Set(d.confirmed.map((r) => r.player_id));
  const rsvpOf = Object.fromEntries(state.rsvps.map((r) => [r.player_id, r]));
  const players = d.ins.filter((r) => !r.no_show && (confirmedIds.has(r.player_id) || r.team)).map((r) => d.byId[r.player_id]);
  const noShows = d.ins.filter((r) => r.no_show).map((r) => d.byId[r.player_id]);
  const saved = Object.fromEntries(state.rsvps.filter((r) => r.team && !r.no_show).map((r) => [r.player_id, r.team]));
  const [draft, setDraft] = useState(null);
  const [tapped, setTapped] = useState(null);
  const [adding, setAdding] = useState(false);
  const teams = draft || saved;
  const hasTeams = Object.keys(teams).length > 0;
  const unassigned = players.filter((p) => !teams[p.id]);

  if (!isAdmin) {
    if (!m.teams_published || !hasTeams)
      return <div className="card center-card"><p>Los equipos se publican cuando estén pagados los lugares.</p></div>;
    const mine = teams[state.me.id];
    return (
      <>
        {mine && (
          <div className={'card banner team-' + mine}>
            Juegas <b>{mine === 'casaca' ? 'CON casaca' : 'SIN casaca'}</b>
          </div>
        )}
        <div className="teams">
          <TeamColumn title="Con casaca" team="casaca" players={players} teams={teams} />
          <TeamColumn title="Sin casaca" team="sin" players={players} teams={teams} />
        </div>
      </>
    );
  }

  const move = (p) => (draft ? setDraft({ ...teams, [p.id]: teams[p.id] === 'casaca' ? 'sin' : 'casaca' }) : setTapped(p));
  const setTeam = (p, team, msg) => { act('retas_admin_set_team', { p_match: m.id, p_player: p.id, p_team: team }, msg); setTapped(null); setAdding(false); };
  const teamName = (t) => (t === 'casaca' ? 'Con casaca' : 'Sin casaca');
  const others = state.players.filter((p) => !teams[p.id]);

  return (
    <>
      <section className="card">
        <div className="eyebrow">Armar equipos</div>
        <p className="muted small">
          Usa a los {players.length} confirmados. Primero porteros, luego defensas, medios y delanteros, emparejando la calificación.
          Toca un jugador para cambiarlo de equipo.
        </p>
        {players.filter((p) => p.primary_pos === 'POR').length < 2 && (
          <p className="warn small">
            Hay {players.filter((p) => p.primary_pos === 'POR').length} portero(s) confirmado(s). Si alguien tiene Portero como secundaria, cubre el otro arco.
          </p>
        )}
        <div className="row-btns">
          <button className="btn" onClick={() => setDraft(balanceTeams(players))}>Sortear balanceado</button>
          <button className="btn ghost" onClick={() => setDraft(balanceTeams(players, { noise: 1.2 }))}>Otra opción</button>
        </div>
        {draft && (
          <div className="row-btns">
            <button className="btn yes" onClick={() => { act('retas_admin_set_teams', { p_match: m.id, p_teams: draft }, 'Equipos guardados'); setDraft(null); }}>
              Guardar
            </button>
            <button className="btn ghost" onClick={() => setDraft(null)}>Descartar</button>
          </div>
        )}
        {!draft && hasTeams && (
          <label className="switch">
            <input
              type="checkbox"
              checked={m.teams_published}
              onChange={(e) => act('retas_admin_save_match', { p: { id: m.id, teams_published: e.target.checked } }, e.target.checked ? 'Equipos publicados' : 'Equipos ocultos')}
            />
            Publicar equipos para todos
          </label>
        )}
      </section>
      {hasTeams && (
        <div className="teams">
          <TeamColumn title="Con casaca" team="casaca" players={players} teams={teams} onTap={move} showScore />
          <TeamColumn title="Sin casaca" team="sin" players={players} teams={teams} onTap={move} showScore />
        </div>
      )}
      {hasTeams && unassigned.length > 0 && (
        <p className="warn">Sin equipo: {unassigned.map((p) => p.name).join(', ')}. Usa "Meter a alguien" o vuelve a sortear.</p>
      )}
      {hasTeams && !draft && (
        <>
          <button className="btn wide" onClick={() => setAdding(true)}>➕ Meter a alguien de última hora</button>
          <p className="hint">Toca a un jugador para cambiarlo de equipo, sacarlo o marcar que no vino. Se guarda al momento.</p>
        </>
      )}
      {noShows.length > 0 && (
        <>
          <h3>No vinieron ({noShows.length})</h3>
          <ul className="list dim">
            {noShows.map((p) => (
              <li key={p.id} onClick={() => setTapped(p)}><Avatar name={p.name} /><span className="grow">{p.name}</span><span className="pill warn">No vino</span></li>
            ))}
          </ul>
        </>
      )}
      {tapped && (
        <Sheet title={tapped.name} onClose={() => setTapped(null)}>
          <div className="stack">
            {['casaca', 'sin'].filter((t) => t !== saved[tapped.id]).map((t) => (
              <button key={t} className="btn wide yes" onClick={() => setTeam(tapped, t, 'Ahora juega ' + teamName(t).toLowerCase())}>
                {saved[tapped.id] ? 'Pasar a ' : 'Meter a '}{teamName(t).toLowerCase()}
              </button>
            ))}
            {rsvpOf[tapped.id]?.no_show ? (
              <button className="btn wide" onClick={() => { act('retas_admin_no_show', { p_match: m.id, p_player: tapped.id, p_no_show: false }, 'Marcado: sí vino'); setTapped(null); }}>↩️ Sí vino</button>
            ) : (
              <>
                <button className="btn wide no" onClick={() => { act('retas_admin_no_show', { p_match: m.id, p_player: tapped.id, p_no_show: true }, 'Marcado: no vino'); setTapped(null); }}>🚫 No vino (sigue debiendo su pago)</button>
                {saved[tapped.id] && <button className="btn wide ghost" onClick={() => setTeam(tapped, null, 'Sacado del equipo')}>Sacar del equipo</button>}
              </>
            )}
          </div>
        </Sheet>
      )}
      {adding && (
        <Sheet title="Meter de última hora" onClose={() => setAdding(false)}>
          <p className="muted small">Queda confirmado en el partido y en el equipo que elijas.</p>
          <ul className="list flat">
            {others.map((p) => (
              <li key={p.id}>
                <span className="grow">{p.name}<small>{rsvpOf[p.id]?.status === 'in' ? 'Confirmado' : rsvpOf[p.id]?.status === 'out' ? 'Había dicho que no' : 'Sin responder'}</small></span>
                <button className="btn small" onClick={() => setTeam(p, 'casaca', p.name + ' entra con casaca')}>Casaca</button>
                <button className="btn small" onClick={() => setTeam(p, 'sin', p.name + ' entra sin casaca')}>Sin</button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </>
  );
}

function Calificar({ state, act, token, setTab, setToast }) {
  const m = state.match;
  const d = useDerived(state);
  const played = state.rsvps.filter((r) => r.status === 'in' && r.team && !r.no_show);
  const iPlayed = played.some((r) => r.player_id === state.me.id);
  const others = played.filter((r) => r.player_id !== state.me.id);
  const done = others.filter((r) => state.my_ratings[r.player_id]).length;

  if (m.ratings_open && !iPlayed)
    return (
      <>
        <MatchStats state={state} token={token} setToast={setToast} />
        <p className="hint center-text">Las estrellas del partido son solo para los que jugaron.</p>
      </>
    );
  if (!m.ratings_open)
    return (
      <>
        <InitialRatings state={state} token={token} setTab={setTab} setToast={setToast} />
        <p className="hint center-text">
          Goles, asistencias, voto de MVP y estrellas del partido se abren solos 1 hora después de que empieza.
        </p>
      </>
    );

  return (
    <>
      <MatchStats state={state} token={token} setToast={setToast} />
      <h3>Estrellas</h3>
      <section className="card">
        <div className="eyebrow">¿Cómo jugó cada quien hoy?</div>
        <p className="muted small">1 a 5 estrellas. Es anónimo y sirve para que los equipos salgan parejos la próxima.</p>
        <div className="meter"><div style={{ width: (others.length ? (done / others.length) * 100 : 0) + '%' }} /></div>
        <div className="meter-label">{done} de {others.length} calificados</div>
      </section>
      <ul className="list">
        {others.map((r) => {
          const p = d.byId[r.player_id];
          return (
            <li key={r.player_id}>
              <Avatar name={p.name} team={r.team} />
              <span className="grow">{p.name}<small>{POS_LABEL[p.primary_pos]}</small></span>
              <Stars value={state.my_ratings[r.player_id]} onChange={(n) => act('retas_rate', { p_match: m.id, p_ratee: r.player_id, p_stars: n })} />
            </li>
          );
        })}
      </ul>
    </>
  );
}

function toLocalInput(iso) {
  const dt = new Date(iso);
  const off = dt.getTimezoneOffset();
  return new Date(dt.getTime() - off * 60000).toISOString().slice(0, 16);
}
function nextSaturday(h = 9, min = 30) {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
  d.setHours(h, min, 0, 0);
  return d;
}
const nextSaturday930 = () => nextSaturday().toISOString();
// Jueves (2 días antes) a las 23:59 para el pago; confirmar cierra 7 h antes del partido.
function beforeGame(days) {
  const d = nextSaturday(23, 59);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function Admin({ state, act, token, setToast }) {
  const m = state.match;
  const [players, setPlayers] = useState(null);
  const [edit, setEdit] = useState(null);
  const [mf, setMf] = useState(null);

  const loadPlayers = useCallback(async () => {
    setPlayers(await rpc('retas_admin_players', { p_token: token }));
  }, [token]);
  useEffect(() => { loadPlayers(); }, [loadPlayers]);

  useEffect(() => {
    setMf(m ? { ...m, starts_local: toLocalInput(m.starts_at), closes_local: m.rsvp_closes_at ? toLocalInput(m.rsvp_closes_at) : '', pay_local: m.pay_deadline ? toLocalInput(m.pay_deadline) : '' } : null);
  }, [m?.id]);

  const saveMatch = async (data, msg) => {
    await act('retas_admin_save_match', { p: data }, msg);
  };

  const newMatch = () =>
    saveMatch(
      { starts_at: nextSaturday930(), rsvp_closes_at: new Date(new Date(nextSaturday930()).getTime() - 7 * 3600e3).toISOString(), pay_deadline: beforeGame(2), venue: m?.venue || 'Azul Gol', cost: m?.cost || 1023, max_players: m?.max_players || 16, min_players: m?.min_players || 12, payment_info: m?.payment_info || '' },
      'Partido creado'
    );

  const savePlayer = async (p) => {
    try {
      await rpc('retas_admin_save_player', { p_token: token, p });
      setEdit(null);
      await loadPlayers();
      await act('retas_state', {}, 'Jugador guardado');
    } catch (e) { setToast('⚠️ ' + e.message); }
  };

  const linkFor = (p) => `${APP_URL}/?t=${p.token}`;
  const sendLink = (p) => {
    const text = inviteText(p.name, linkFor(p));
    const phone = (p.phone || '').replace(/\D/g, '');
    window.open(`https://wa.me/${phone ? (phone.length === 10 ? '52' + phone : phone) : ''}?text=${encodeURIComponent(text)}`, '_blank');
  };
  const copyLink = async (p) => {
    try { await navigator.clipboard.writeText(linkFor(p)); setToast('Link copiado'); setTimeout(() => setToast(''), 1500); } catch {}
  };

  return (
    <>
      {mf && (
        <section className="card form">
          <div className="eyebrow">Partido</div>
          <label>Fecha y hora<input type="datetime-local" value={mf.starts_local} onChange={(e) => setMf({ ...mf, starts_local: e.target.value })} /></label>
          <div className="two2">
            <label>Cierre de confirmaciones<input type="datetime-local" value={mf.closes_local} onChange={(e) => setMf({ ...mf, closes_local: e.target.value })} /></label>
            <label>Límite de pago<input type="datetime-local" value={mf.pay_local} onChange={(e) => setMf({ ...mf, pay_local: e.target.value })} /></label>
          </div>
          <label>Cancha<input value={mf.venue} onChange={(e) => setMf({ ...mf, venue: e.target.value })} /></label>
          <div className="two">
            <label>Costo cancha<input type="number" value={mf.cost} onChange={(e) => setMf({ ...mf, cost: e.target.value })} /></label>
            <label>Cupo máx.<input type="number" value={mf.max_players} onChange={(e) => setMf({ ...mf, max_players: e.target.value })} /></label>
            <label>Mínimo<input type="number" value={mf.min_players} onChange={(e) => setMf({ ...mf, min_players: e.target.value })} /></label>
          </div>
          <label>Datos para transferir<textarea rows={3} value={mf.payment_info} placeholder={'Banorte\nCLABE ...\nA nombre de ...'} onChange={(e) => setMf({ ...mf, payment_info: e.target.value })} /></label>
          <label>Aviso<input value={mf.notes} placeholder="Ej. Lleva casaca naranja" onChange={(e) => setMf({ ...mf, notes: e.target.value })} /></label>
          <button
            className="btn yes wide"
            onClick={() =>
              saveMatch(
                { id: mf.id, starts_at: new Date(mf.starts_local).toISOString(), rsvp_closes_at: mf.closes_local ? new Date(mf.closes_local).toISOString() : null, pay_deadline: mf.pay_local ? new Date(mf.pay_local).toISOString() : null, venue: mf.venue, cost: Number(mf.cost), max_players: Number(mf.max_players), min_players: Number(mf.min_players), payment_info: mf.payment_info, notes: mf.notes },
                'Partido guardado'
              )
            }
          >
            Guardar partido
          </button>
          <label className="switch">
            <input type="checkbox" checked={m.ratings_forced} onChange={(e) => saveMatch({ id: m.id, ratings_open: e.target.checked }, e.target.checked ? 'Calificaciones abiertas' : 'Calificaciones cerradas')} />
            Abrir calificaciones ya (se abren solas 1 h después de empezar)
          </label>
          <CardSettings m={m} act={act} />
        </section>
      )}
      <button className="btn ghost wide" onClick={newMatch}>+ Crear partido del próximo sábado</button>

      <h3>
        Jugadores ({players?.filter((p) => p.active).length ?? '…'})
        <button className="btn small" onClick={() => setEdit({ name: '', primary_pos: 'MED', secondary_pos: [], seed_rating: 3, is_admin: false, phone: '' })}>+ Agregar</button>
      </h3>
      <ul className="list">
        {players?.map((p) => (
          <li key={p.id} className={p.active ? '' : 'dim'}>
            <Avatar name={p.name} />
            <span className="grow" onClick={() => setEdit({ ...p })}>
              {p.name} {p.is_admin && <span className="pill">admin</span>}
              <small>
                {p.primary_pos}{p.secondary_pos?.length ? ' / ' + p.secondary_pos.join(', ') : ''} · ★ {Number(p.score).toFixed(1)} ({p.votes} votos){p.prepaid_weeks > 0 ? ` · ${p.prepaid_weeks} sáb. a favor` : ''}{p.onboarded ? ` · ✓ perfil · calificó a ${p.rated_others}` : ' · sin entrar'}
              </small>
            </span>
            <button className="icon" onClick={() => copyLink(p)} title="Copiar link">🔗</button>
            <button className="icon" onClick={() => sendLink(p)} title="Mandar por WhatsApp">💬</button>
          </li>
        ))}
      </ul>

      {edit && (
        <Sheet title={edit.id ? 'Editar jugador' : 'Nuevo jugador'} onClose={() => setEdit(null)}>
          <div className="form">
            <label>Nombre o apodo<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label>Celular (opcional, 10 dígitos)<input inputMode="tel" value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></label>
            <div className="lbl">Posición principal</div>
            <div className="chips">
              {POS.map((x) => (
                <button key={x} className={edit.primary_pos === x ? 'chip on' : 'chip'} onClick={() => setEdit({ ...edit, primary_pos: x, secondary_pos: edit.secondary_pos.filter((s) => s !== x) })}>
                  {POS_LABEL[x]}
                </button>
              ))}
            </div>
            <div className="lbl">Posiciones secundarias</div>
            <div className="chips">
              {POS.filter((x) => x !== edit.primary_pos).map((x) => (
                <button
                  key={x}
                  className={edit.secondary_pos.includes(x) ? 'chip on' : 'chip'}
                  onClick={() => setEdit({ ...edit, secondary_pos: edit.secondary_pos.includes(x) ? edit.secondary_pos.filter((s) => s !== x) : [...edit.secondary_pos, x] })}
                >
                  {POS_LABEL[x]}
                </button>
              ))}
            </div>
            <div className="lbl">Nivel inicial (mientras no haya calificaciones)</div>
            <Stars value={Number(edit.seed_rating)} onChange={(n) => setEdit({ ...edit, seed_rating: n })} />
            <label>Sábados pagados por adelantado<input type="number" min="0" value={edit.prepaid_weeks ?? 0} onChange={(e) => setEdit({ ...edit, prepaid_weeks: e.target.value })} /></label>
            <label className="switch"><input type="checkbox" checked={edit.is_admin} onChange={(e) => setEdit({ ...edit, is_admin: e.target.checked })} />Es admin</label>
            {edit.id && <label className="switch"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />Activo en el grupo</label>}
            {edit.id && (
              <button className="btn wide ghost" onClick={async () => { await act('retas_admin_reset_pin', { p_player: edit.id }, 'PIN borrado. Que entre con su link y cree uno nuevo'); }}>
                Borrar PIN / desbloquear
              </button>
            )}
            <button
              className="btn yes wide"
              disabled={!edit.name.trim()}
              onClick={() => savePlayer({ id: edit.id, name: edit.name.trim(), phone: edit.phone || '', primary_pos: edit.primary_pos, secondary_pos: edit.secondary_pos, seed_rating: edit.seed_rating, is_admin: edit.is_admin, active: edit.active ?? true, prepaid_weeks: Number(edit.prepaid_weeks ?? 0) })}
            >
              Guardar
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}

const FOOT = { der: 'Derecho', izq: 'Izquierdo', ambos: 'Ambos' };

function ProfileForm({ me, onSave, cta, required }) {
  const [f, setF] = useState({
    name: me.name || '', nickname: me.nickname || '', phone: me.phone || '', foot: me.foot || '',
    birthday: me.birthday || '', primary_pos: me.primary_pos, secondary_pos: me.secondary_pos || [],
  });
  const ok = f.name.trim().split(/\s+/).length >= 2;
  return (
    <div className="form">
      <label>Nombre completo<input value={f.name} placeholder="Nombre y apellidos" onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      {required && !ok && <p className="warn small">Escribe nombre y apellido, así te anotamos en la caseta.</p>}
      <label>¿Cómo te dicen? (opcional)<input value={f.nickname} placeholder="Apodo" onChange={(e) => setF({ ...f, nickname: e.target.value })} /></label>
      <label>Celular (WhatsApp)<input inputMode="tel" value={f.phone} placeholder="10 dígitos" onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
      <div className="lbl">Posición principal</div>
      <div className="chips">
        {POS.map((x) => (
          <button key={x} className={f.primary_pos === x ? 'chip on' : 'chip'} onClick={() => setF({ ...f, primary_pos: x, secondary_pos: f.secondary_pos.filter((s) => s !== x) })}>{POS_LABEL[x]}</button>
        ))}
      </div>
      <div className="lbl">También puedo jugar de</div>
      <div className="chips">
        {POS.filter((x) => x !== f.primary_pos).map((x) => (
          <button key={x} className={f.secondary_pos.includes(x) ? 'chip on' : 'chip'} onClick={() => setF({ ...f, secondary_pos: f.secondary_pos.includes(x) ? f.secondary_pos.filter((s) => s !== x) : [...f.secondary_pos, x] })}>{POS_LABEL[x]}</button>
        ))}
      </div>
      <div className="lbl">Pie hábil</div>
      <div className="chips">
        {Object.entries(FOOT).map(([k, v]) => (
          <button key={k} className={f.foot === k ? 'chip on' : 'chip'} onClick={() => setF({ ...f, foot: k })}>{v}</button>
        ))}
      </div>
      <label>Cumpleaños (opcional, para felicitarte)<input type="date" value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} /></label>
      <button className="btn yes wide" disabled={required && !ok} onClick={() => onSave({ ...f, onboarded: true })}>{cta}</button>
    </div>
  );
}

function Onboarding({ state, act, setTab }) {
  return (
    <div className="onboard">
      <div className="logo">⚽</div>
      <h1>¡Bienvenido a las retas!</h1>
      <p className="muted">Antes de empezar, completa tu perfil. Con tus posiciones armamos equipos parejos.</p>
      <section className="card">
        <ProfileForm me={state.me} required cta="Listo, entrar" onSave={async (p) => { await act('retas_update_profile', { p }, '¡Listo! Ahora califica a tus compañeros'); setTab('calificar'); }} />
      </section>
    </div>
  );
}

const SAMPLE_BADGES = [
  ['⚽', 'Goleador del mes', 'Más goles en el mes'],
  ['🎯', 'Asistidor', '5 asistencias'],
  ['🧤', 'Muralla', 'Portería en cero'],
  ['🔥', 'Racha', '4 sábados seguidos'],
  ['💸', 'Pagador puntual', 'Pagó antes del miércoles'],
  ['⭐', 'MVP', 'El más votado del partido'],
];

function Perfil({ state, act, token, setToast }) {
  const me = state.me;
  const [prof, setProf] = useState(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => { rpc('retas_profile', { p_token: token }).then(setProf).catch(() => {}); }, [token]);

  return (
    <>
      <section className="card profile-head">
        <Avatar name={me.name} />
        <div className="grow">
          <h2>{me.name}</h2>
          <div className="muted small">
            {me.nickname ? `"${me.nickname}" · ` : ''}{POS_LABEL[me.primary_pos]}
            {me.secondary_pos?.length ? ' · también ' + me.secondary_pos.map((x) => POS_LABEL[x].toLowerCase()).join(', ') : ''}
            {me.foot ? ' · pie ' + FOOT[me.foot].toLowerCase() : ''}
          </div>
        </div>
        <button className="btn small" onClick={() => setEditing(true)}>Editar</button>
      </section>
      <div className="stats">
        <div className="card"><b>{prof?.played ?? '–'}</b><span>partidos</span></div>
        <div className="card"><b>{me.prepaid_weeks}</b><span>sáb. a favor</span></div>
        <div className="card"><b>{prof?.ratings_given ?? '–'}</b><span>calificaciones dadas</span></div>
      </div>

      <div className="stats">
        <div className="card"><b>{prof?.goals ?? '–'}</b><span>goles</span></div>
        <div className="card"><b>{prof?.assists ?? '–'}</b><span>asistencias</span></div>
        <div className="card"><b>{prof?.mvps ?? '–'}</b><span>veces MVP</span></div>
      </div>

      <h3>Próximamente <span className="pill">ejemplo</span></h3>
      <section className="card preview">
        <div className="stats">
          <div><b>🔥 5</b><span>sábados seguidos</span></div>
          <div><b>4.3★</b><span>calificación</span></div>
          <div><b>#3</b><span>en la tabla</span></div>
        </div>
        <div className="lbl">Insignias que podrás ganar</div>
        <div className="badges">
          {SAMPLE_BADGES.map(([icon, title, sub]) => (
            <div key={title} className="badge"><span>{icon}</span><b>{title}</b><small>{sub}</small></div>
          ))}
        </div>
        <p className="muted small">Rachas, insignias y tabla general vienen pronto.</p>
      </section>

      {prof?.history?.length > 0 && (
        <>
          <h3>Mis sábados</h3>
          <ul className="list">
            {prof.history.map((h) => (
              <li key={h.starts_at}>
                <span className="grow">{fmtDate(h.starts_at)}<small>{h.status === 'in' ? (h.team ? (h.team === 'casaca' ? 'Con casaca' : 'Sin casaca') : 'Confirmado') : 'No fue'}</small></span>
                {(h.goals > 0 || h.assists > 0) && <span className="statline">{h.goals > 0 && `⚽ ${h.goals}`} {h.assists > 0 && `👟 ${h.assists}`}</span>}
                {h.status === 'in' && (h.paid ? <span className="pill ok">{METHOD[h.paid_method]}</span> : <span className="pill bad">Sin pagar</span>)}
              </li>
            ))}
          </ul>
        </>
      )}
      <PinCard token={token} setToast={setToast} />
      <p className="hint">Entras con tu link personal o con tu nombre y PIN. No los compartas: quien los tenga puede confirmar por ti.</p>
      {editing && (
        <Sheet title="Editar perfil" onClose={() => setEditing(false)}>
          <ProfileForm me={me} cta="Guardar" onSave={(p) => { act('retas_update_profile', { p }, 'Perfil guardado'); setEditing(false); }} />
        </Sheet>
      )}
    </>
  );
}

function useInitialRatings(token) {
  const [mine, setMine] = useState(null);
  const reload = useCallback(() => rpc('retas_my_initial_ratings', { p_token: token }).then(setMine).catch(() => setMine({})), [token]);
  useEffect(() => { reload(); }, [reload]);
  return [mine, setMine];
}

function RateNudge({ token, total, go }) {
  const [mine] = useInitialRatings(token);
  if (!mine) return null;
  const n = Object.keys(mine).length;
  if (n >= total) return null;
  return (
    <button className="card nudge" onClick={go}>
      <span className="grow">
        <b>⭐ Califica a tus compañeros</b>
        <small>Llevas {n} de {total}. Con esto armamos equipos parejos.</small>
      </span>
      <span>›</span>
    </button>
  );
}

function InitialRatings({ state, token, setTab, setToast }) {
  const [mine, setMine] = useInitialRatings(token);
  const others = state.players.filter((p) => p.id !== state.me.id);
  const done = mine ? others.filter((p) => mine[p.id]).length : 0;
  const rate = async (p, n) => {
    const prev = mine?.[p.id];
    setMine((m) => ({ ...m, [p.id]: n }));
    try {
      await rpc('retas_rate_initial', { p_token: token, p_ratee: p.id, p_stars: n });
    } catch (e) {
      setMine((m) => ({ ...m, [p.id]: prev }));
      setToast('⚠️ No se guardó, revisa tu internet'); setTimeout(() => setToast(''), 3000);
    }
  };
  const finish = () => {
    setToast(`✅ Guardadas ${done} calificaciones. ¡Gracias!`); setTimeout(() => setToast(''), 2500);
    setTab('partido');
  };
  return (
    <>
      <section className="card">
        <div className="eyebrow">Calificación inicial</div>
        <p className="muted small">
          ¿Qué tan bueno es cada quien? 1 a 5 estrellas. Es anónimo y nadie ve tus votos; solo sirve para que los equipos salgan parejos.
          Si no conoces a alguien, déjalo en blanco.
        </p>
        <div className="meter"><div style={{ width: (others.length ? (done / others.length) * 100 : 0) + '%' }} /></div>
        <div className="meter-label">{done} de {others.length} calificados · <span className="ok-text">se guarda solo al tocar las estrellas</span></div>
      </section>
      <ul className="list">
        {others.map((p) => (
          <li key={p.id}>
            <Avatar name={p.name} />
            <span className="grow">{p.name}<small>{p.nickname ? `"${p.nickname}" · ` : ''}{POS_LABEL[p.primary_pos]}{mine?.[p.id] ? ' · ✓ guardado' : ''}</small></span>
            <Stars value={mine?.[p.id]} onChange={(n) => rate(p, n)} />
          </li>
        ))}
      </ul>
      <div className="sticky-cta">
        <button className="btn yes wide" onClick={finish}>
          {done ? `Listo, terminar (${done} de ${others.length})` : 'Terminar después'}
        </button>
      </div>
    </>
  );
}

function CardSettings({ m, act }) {
  const [pct, setPct] = useState(m.card_fee_pct ?? 3.49);
  const [fixed, setFixed] = useState(m.card_fee_fixed ?? 4);
  const save = (enabled) =>
    act('retas_admin_card_settings', { p_match: m.id, p_enabled: enabled, p_pct: Number(pct), p_fixed: Number(fixed) }, 'Pago con tarjeta actualizado');
  return (
    <>
      <label className="switch">
        <input type="checkbox" checked={!!m.card_enabled} onChange={(e) => save(e.target.checked)} />
        Aceptar pago con tarjeta (Mercado Pago)
      </label>
      {m.card_enabled && (
        <div className="two2">
          <label>Comisión %<input type="number" step="0.01" value={pct} onChange={(e) => setPct(e.target.value)} onBlur={() => save(true)} /></label>
          <label>Cargo fijo $<input type="number" step="0.5" value={fixed} onChange={(e) => setFixed(e.target.value)} onBlur={() => save(true)} /></label>
        </div>
      )}
      {m.card_enabled && <p className="hint">Se suma al que paga con tarjeta, con IVA incluido.</p>}
    </>
  );
}

function Stepper({ value, onChange, label }) {
  return (
    <div className="stepper">
      <span className="lbl">{label}</span>
      <button className="btn" onClick={() => onChange(Math.max(0, value - 1))} aria-label={'Menos ' + label}>−</button>
      <b>{value}</b>
      <button className="btn" onClick={() => onChange(Math.min(30, value + 1))} aria-label={'Más ' + label}>+</button>
    </div>
  );
}

// Después del partido: marcador, goles/asistencias (cada quien los suyos, admins corrigen) y voto de MVP.
function MatchStats({ state, token, setToast }) {
  const m = state.match;
  const d = useDerived(state);
  const isAdmin = state.me.is_admin;
  const [sum, setSum] = useState(null);
  const [mine, setMine] = useState(null);
  const [rounds, setRounds] = useState(null);
  const [edit, setEdit] = useState(null);
  const played = state.rsvps.filter((r) => r.status === 'in' && r.team && !r.no_show && d.byId[r.player_id]);
  const iPlayed = played.some((r) => r.player_id === state.me.id);

  const reload = useCallback(() => rpc('retas_match_summary', { p_token: token, p_match: m.id }).then(setSum).catch(() => {}), [token, m.id]);
  useEffect(() => { reload(); }, [reload, state]);
  useEffect(() => {
    if (!sum) return;
    if (!mine) { const s = sum.stats[state.me.id]; setMine({ goals: s?.goals ?? 0, assists: s?.assists ?? 0 }); }
    if (!rounds) setRounds(sum.rounds?.length ? sum.rounds : sum.score_casaca != null ? [{ c: sum.score_casaca, s: sum.score_sin, note: '' }] : [{ c: '', s: '', note: '' }]);
  }, [sum]); // eslint-disable-line

  const call = async (fn, args, msg) => {
    try {
      await rpc(fn, { p_token: token, p_match: m.id, ...args });
      setToast(msg); setTimeout(() => setToast(''), 2200);
      reload();
    } catch (e) { setToast('⚠️ ' + e.message); setTimeout(() => setToast(''), 3500); }
  };

  if (!sum || !mine) return <section className="card"><div className="spinner" /></section>;
  const myStat = sum.stats[state.me.id];
  const votes = sum.mvp_votes || {};
  const top = Math.max(0, ...Object.values(votes));
  const leaders = top ? Object.keys(votes).filter((k) => votes[k] === top) : [];
  const canTap = (id) => isAdmin || (iPlayed && id !== state.me.id && sum.stats[id]);
  const name = (id) => { const p = d.byId[id]; return p ? (p.nickname || p.name.split(' ')[0]) : '?'; };
  const team = (t) => played.filter((r) => r.team === t).map((r) => r.player_id);
  const saved = sum.rounds?.length ? sum.rounds : sum.score_casaca != null ? [{ c: sum.score_casaca, s: sum.score_sin, note: '' }] : [];
  const checks = sum.checks || {};
  const setRound = (i, k, v) => setRounds(rounds.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  return (
    <>
      <p className="lbl center-text">Partido del {fmtDate(m.starts_at)}</p>
      <section className="card">
        <div className="eyebrow">Marcador{saved.length > 1 ? 'es' : ' final'}</div>
        {saved.length === 0 && <p className="muted small center-text">Un admin anota el marcador al terminar.</p>}
        {saved.map((r, i) => (
          <div key={i}>
            {saved.length > 1 && <div className="lbl center-text">Partido {i + 1}{r.note ? ' · ' + r.note : ''}</div>}
            <div className="scoreline">
              <div><span>Con casaca</span><b>{r.c}</b></div>
              <i>–</i>
              <div><b>{r.s}</b><span>Sin casaca</span></div>
            </div>
          </div>
        ))}
        {isAdmin && (
          <details className="admin-rounds">
            <summary>✏️ Editar marcador{saved.length > 1 ? 'es' : ''}</summary>
            {rounds.map((r, i) => (
              <div key={i} className="round-edit">
                <div className="lbl">Partido {i + 1}</div>
                <div className="row-btns">
                  <input type="number" min="0" inputMode="numeric" className="grow" placeholder="Casaca" value={r.c} onChange={(e) => setRound(i, 'c', e.target.value)} />
                  <input type="number" min="0" inputMode="numeric" className="grow" placeholder="Sin" value={r.s} onChange={(e) => setRound(i, 's', e.target.value)} />
                  {rounds.length > 1 && <button className="btn ghost" onClick={() => setRounds(rounds.filter((_, j) => j !== i))} aria-label="Quitar">✕</button>}
                </div>
                <input placeholder="Nota (ej. cambiamos a Juan y Pepe de equipo)" value={r.note || ''} onChange={(e) => setRound(i, 'note', e.target.value)} />
              </div>
            ))}
            <div className="row-btns">
              <button className="btn" onClick={() => setRounds([...rounds, { c: '', s: '', note: '' }])}>➕ Otro marcador</button>
              <button className="btn yes grow" disabled={rounds.some((r) => r.c === '' || r.s === '')}
                onClick={() => call('retas_admin_set_rounds', { p_rounds: rounds.map((r) => ({ c: Number(r.c), s: Number(r.s), note: r.note || '' })) }, 'Marcador guardado')}>Guardar</button>
            </div>
            <p className="muted small">Si a media reta reacomodaron equipos, agrega otro marcador y anota el cambio en la nota.</p>
          </details>
        )}
        {leaders.length > 0 && <p className="mvp-line">⭐ MVP {leaders.length > 1 ? '(empate)' : ''}: <b>{leaders.map(name).join(', ')}</b> · {top} voto{top > 1 ? 's' : ''}</p>}
      </section>

      {iPlayed && (
        <section className="card">
          <div className="eyebrow">Mis números de hoy</div>
          {myStat?.admin ? (
            <p className="muted small">Un admin dejó tus números en {myStat.goals} gol{myStat.goals === 1 ? '' : 'es'} y {myStat.assists} asistencia{myStat.assists === 1 ? '' : 's'}. Si no es así, avísale.</p>
          ) : (
            <>
              <Stepper label="⚽ Goles" value={mine.goals} onChange={(goals) => setMine({ ...mine, goals })} />
              <Stepper label="👟 Asistencias" value={mine.assists} onChange={(assists) => setMine({ ...mine, assists })} />
              <button className="btn yes wide" onClick={() => call('retas_report_stats', { p_goals: mine.goals, p_assists: mine.assists }, '✓ Guardado')}>
                {myStat ? 'Actualizar' : 'Guardar'}
              </button>
              {myStat && <p className="muted small center-text">✓ guardado: {myStat.goals} goles, {myStat.assists} asistencias</p>}
            </>
          )}
        </section>
      )}

      {iPlayed && (
        <section className="card">
          <div className="eyebrow">Vota por el MVP</div>
          <p className="muted small">El mejor del partido, de cualquier equipo. No puedes votar por ti y puedes cambiar tu voto.</p>
          <div className="chips">
            {played.filter((r) => r.player_id !== state.me.id).map((r) => (
              <button key={r.player_id} className={'chip' + (sum.my_mvp === r.player_id ? ' on' : '')}
                onClick={() => call('retas_vote_mvp', { p_votee: r.player_id }, '⭐ Voto registrado')}>
                {name(r.player_id)}{votes[r.player_id] ? ` · ${votes[r.player_id]}` : ''}
              </button>
            ))}
          </div>
        </section>
      )}

      <h3>Goles y asistencias</h3>
      {['casaca', 'sin'].map((t) => (
        <section key={t} className="card">
          <div className="eyebrow">{t === 'casaca' ? 'Con casaca' : 'Sin casaca'}</div>
          <ul className="list flat">
            {team(t).sort((a, b) => (sum.stats[b]?.goals ?? 0) - (sum.stats[a]?.goals ?? 0)).map((id) => {
              const s = sum.stats[id];
              return (
                <li key={id} className={canTap(id) ? 'tap' : ''} onClick={canTap(id) ? () => setEdit({ id, goals: s?.goals ?? 0, assists: s?.assists ?? 0 }) : undefined}>
                  <span className="grow">{d.byId[id].name}
                    {!s ? <small>sin anotar</small> : (checks[id] || s.admin) && (
                      <small>{s.admin ? 'corregido por admin' : ''}{checks[id]?.ok ? ` ✓ ${checks[id].ok} de acuerdo` : ''}{checks[id]?.no ? ` · ✗ ${checks[id].no} dice${checks[id].no > 1 ? 'n' : ''} que no` : ''}</small>
                    )}
                  </span>
                  {s && <span className="statline">{s.goals > 0 && `⚽ ${s.goals}`} {s.assists > 0 && `👟 ${s.assists}`}{!s.goals && !s.assists && '—'}</span>}
                  {checks[id]?.no > 0 && <span className="pill bad">✗ {checks[id].no}</span>}
                  {votes[id] > 0 && <span className="pill warn">⭐ {votes[id]}</span>}
                  {sum.my_checks?.[id] != null && <span className="muted small">{sum.my_checks[id] ? '👍' : '👎'}</span>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {iPlayed && <p className="hint">¿Alguien se puso goles de más? Tócalo y di si sus números son correctos. Los admins ven las dudas y corrigen.</p>}
      {isAdmin && <p className="hint">Como admin, toca a cualquiera para corregir sus números. Tu corrección queda fija y el jugador ya no la puede cambiar.</p>}

      {edit && (
        <Sheet title={d.byId[edit.id].name} onClose={() => setEdit(null)}>
          {iPlayed && edit.id !== state.me.id && sum.stats[edit.id] && (
            <>
              <p>Anotó <b>{sum.stats[edit.id].goals} gol{sum.stats[edit.id].goals === 1 ? '' : 'es'}</b> y <b>{sum.stats[edit.id].assists} asistencia{sum.stats[edit.id].assists === 1 ? '' : 's'}</b>. ¿Es correcto?</p>
              <div className="row-btns">
                <button className={'btn grow yes' + (sum.my_checks?.[edit.id] === true ? ' on' : '')} onClick={() => { call('retas_check_stats', { p_player: edit.id, p_ok: true }, '👍 Gracias'); setEdit(null); }}>👍 Sí</button>
                <button className={'btn grow no' + (sum.my_checks?.[edit.id] === false ? ' on' : '')} onClick={() => { call('retas_check_stats', { p_player: edit.id, p_ok: false }, '👎 Anotado, un admin lo revisa'); setEdit(null); }}>👎 No, está mal</button>
              </div>
              {sum.my_checks?.[edit.id] != null && (
                <button className="btn wide ghost" onClick={() => { call('retas_check_stats', { p_player: edit.id, p_ok: null }, 'Quitado'); setEdit(null); }}>Quitar mi respuesta</button>
              )}
            </>
          )}
          {isAdmin && (
            <>
              {checks[edit.id] && <p className="muted small">✓ {checks[edit.id].ok} de acuerdo · ✗ {checks[edit.id].no} en desacuerdo. Al corregir se reinician.</p>}
              <div className="lbl">Corregir (admin)</div>
              <Stepper label="⚽ Goles" value={edit.goals} onChange={(goals) => setEdit({ ...edit, goals })} />
              <Stepper label="👟 Asistencias" value={edit.assists} onChange={(assists) => setEdit({ ...edit, assists })} />
              <button className="btn yes wide" onClick={() => { call('retas_admin_set_stats', { p_player: edit.id, p_goals: edit.goals, p_assists: edit.assists }, 'Corregido'); setEdit(null); }}>Guardar corrección</button>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}


const enterWith = (t) => {
  try { localStorage.setItem('retas_token', t); } catch {}
  window.location.replace(window.location.pathname + '?t=' + encodeURIComponent(t));
};
const norm = (x) => (x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function PinInput({ value, onChange, autoFocus }) {
  return (
    <input className="pin" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={4} placeholder="••••" autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} />
  );
}

// Entrada sin link personal: eliges tu nombre; la primera vez creas un PIN, después entras con él desde cualquier celular.
function Login() {
  const [who, setWho] = useState(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(null);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { rpc('retas_who', {}).then(setWho).catch((e) => setErr(e.message)); }, []);

  const go = async () => {
    setBusy(true); setErr('');
    try {
      if (pick.state === 'new') enterWith(await rpc('retas_claim', { p_player: pick.id, p_pin: pin }));
      else {
        const r = await rpc('retas_pin_login', { p_player: pick.id, p_pin: pin });
        if (r.token) enterWith(r.token); else { setErr(r.error); setPin(''); }
      }
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  if (!who) return <div className="center">{err ? <p className="muted">{err}</p> : <div className="spinner" />}</div>;
  if (pick)
    return (
      <div className="center login">
        <div className="logo">⚽</div>
        <h1>Hola, {pick.nickname || pick.name}</h1>
        {pick.state === 'link' ? (
          <>
            <p className="muted">Tú ya entraste antes con tu link personal. Ábrelo desde WhatsApp y en tu perfil crea un PIN; así podrás entrar desde aquí en cualquier celular.</p>
            <p className="muted small">¿No encuentras tu link? Pídeselo a un admin.</p>
          </>
        ) : pick.state === 'new' ? (
          <>
            <p className="muted">Es tu primera vez. Crea un PIN de 4 números: con tu nombre y ese PIN entras desde cualquier celular.</p>
            <label className="lbl">Tu PIN<PinInput value={pin} onChange={setPin} autoFocus /></label>
            <label className="lbl">Repítelo<PinInput value={pin2} onChange={setPin2} /></label>
            {pin2.length === 4 && pin !== pin2 && <p className="warn small">No coinciden</p>}
            <button className="btn yes big wide" disabled={busy || pin.length !== 4 || pin !== pin2} onClick={go}>Crear PIN y entrar</button>
          </>
        ) : (
          <>
            <p className="muted">Escribe tu PIN de 4 números.</p>
            <PinInput value={pin} onChange={setPin} autoFocus />
            <button className="btn yes big wide" disabled={busy || pin.length !== 4} onClick={go}>Entrar</button>
            <p className="muted small">¿Lo olvidaste? Pide a un admin que lo borre y crea uno nuevo desde tu link.</p>
          </>
        )}
        {err && <p className="warn">{err}</p>}
        <button className="btn ghost" onClick={() => { setPick(null); setPin(''); setPin2(''); setErr(''); }}>← No soy yo</button>
      </div>
    );
  const list = who.filter((p) => !q || norm(p.name + ' ' + (p.nickname || '')).includes(norm(q)));
  return (
    <div className="app login-list">
      <div className="center-text">
        <div className="logo">⚽</div>
        <h1>Retas del sábado</h1>
        <p className="muted">¿Quién eres? Toca tu nombre.</p>
      </div>
      <input placeholder="Buscar nombre o apodo" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="list">
        {list.map((p) => (
          <li key={p.id} className="tap" onClick={() => setPick(p)}>
            <Avatar name={p.name} />
            <span className="grow">{p.name}{p.nickname && <small>"{p.nickname}"</small>}</span>
            {p.state === 'new' && <span className="pill ok">Primera vez</span>}
            <span>›</span>
          </li>
        ))}
      </ul>
      <p className="hint">¿No apareces? Pide a un admin que te agregue.</p>
    </div>
  );
}

function usePin(token) {
  const [has, setHas] = useState(null);
  const reload = useCallback(() => rpc('retas_has_pin', { p_token: token }).then(setHas).catch(() => {}), [token]);
  useEffect(() => { reload(); }, [reload]);
  return [has, reload];
}

function PinNudge({ token, go }) {
  const [has] = usePin(token);
  if (has !== false) return null;
  return (
    <button className="card nudge" onClick={go}>
      <span className="grow">
        <b>🔑 Crea tu PIN</b>
        <small>Para entrar desde cualquier celular con tu nombre, sin buscar tu link.</small>
      </span>
      <span>›</span>
    </button>
  );
}

function PinCard({ token, setToast }) {
  const [has, reload] = usePin(token);
  const [pin, setPin] = useState('');
  const save = async () => {
    try {
      await rpc('retas_set_pin', { p_token: token, p_pin: pin });
      setPin(''); reload();
      setToast('🔑 PIN guardado'); setTimeout(() => setToast(''), 2200);
    } catch (e) { setToast('⚠️ ' + e.message); setTimeout(() => setToast(''), 3500); }
  };
  if (has == null) return null;
  return (
    <section className="card">
      <div className="eyebrow">🔑 {has ? 'Tu PIN' : 'Crea tu PIN'}</div>
      <p className="muted small">
        {has ? 'Ya tienes PIN: entras desde cualquier celular con tu nombre y tu PIN. Si quieres, cámbialo aquí.'
             : 'Con un PIN de 4 números entras desde cualquier celular eligiendo tu nombre, sin necesitar tu link.'}
      </p>
      <div className="row-btns">
        <PinInput value={pin} onChange={setPin} />
        <button className="btn yes" disabled={pin.length !== 4} onClick={save}>{has ? 'Cambiar' : 'Guardar'}</button>
      </div>
    </section>
  );
}
