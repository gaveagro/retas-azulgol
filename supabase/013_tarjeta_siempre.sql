-- Tarjeta activa por default en todos los partidos, pago de varios sábados y teléfono para la lista de la caseta.
alter table public.retas_matches alter column card_enabled set default true;
update public.retas_matches set card_enabled = true where not card_enabled;
alter table public.retas_matches add column if not exists gate_phone text not null default '';

-- Cada pago de Mercado Pago se procesa una sola vez.
create table if not exists public.retas_card_payments (
  payment_id text primary key,
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  player_id uuid not null references public.retas_players(id) on delete cascade,
  weeks int not null,
  amount numeric not null,
  created_at timestamptz not null default now()
);
alter table public.retas_card_payments enable row level security;
revoke all on public.retas_card_payments from anon, authenticated;

create or replace function public.retas_card_checkout(p_token text, p_match uuid, p_weeks int default 1) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches; r retas_rsvps; base numeric; w int := greatest(1, least(coalesce(p_weeks, 1), 4));
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if m.id is null or not m.card_enabled then raise exception 'El pago con tarjeta no está activo'; end if;
  select * into r from retas_rsvps where match_id = p_match and player_id = me.id;
  base := retas_per_person(m);
  return jsonb_build_object('player_id', me.id, 'name', me.name, 'match_id', m.id, 'starts_at', m.starts_at,
                            'weeks', w, 'already_paid', coalesce(r.paid, false),
                            'base', base, 'total', retas_card_total(m, base * w));
end $$;

create or replace function public.retas_card_mark_paid(p_match uuid, p_player uuid, p_amount numeric, p_payment_id text, p_weeks int default 1) returns void
language plpgsql volatile security definer set search_path = public as $$
declare r retas_rsvps; credit int;
begin
  insert into retas_card_payments(payment_id, match_id, player_id, weeks, amount)
  values (p_payment_id, p_match, p_player, greatest(1, p_weeks), p_amount)
  on conflict (payment_id) do nothing;
  if not found then return; end if;  -- ya procesado

  select * into r from retas_rsvps where match_id = p_match and player_id = p_player;
  if coalesce(r.paid, false) then
    credit := greatest(1, p_weeks);  -- ya tenía pagado este sábado: todo queda a favor
  else
    insert into retas_rsvps(match_id, player_id, status) values (p_match, p_player, 'in')
    on conflict (match_id, player_id) do nothing;
    update retas_rsvps set paid = true, paid_method = 'card', paid_amount = p_amount, paid_at = now(),
           mp_payment_id = p_payment_id, status = 'in', responded_at = case when status = 'in' then responded_at else now() end
     where match_id = p_match and player_id = p_player;
    credit := greatest(1, p_weeks) - 1;
  end if;
  if credit > 0 then update retas_players set prepaid_weeks = prepaid_weeks + credit where id = p_player; end if;
end $$;

create or replace function public.retas_card_quote(p_token text, p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m retas_matches; base numeric;
begin
  perform retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  base := retas_per_person(m);
  return jsonb_build_object('enabled', m.card_enabled, 'base', base,
    'total', retas_card_total(m, base), 'total2', retas_card_total(m, base * 2));
end $$;

revoke all on function public.retas_card_checkout(text, uuid, int), public.retas_card_mark_paid(uuid, uuid, numeric, text, int) from public, anon, authenticated;
grant execute on function public.retas_card_checkout(text, uuid, int), public.retas_card_mark_paid(uuid, uuid, numeric, text, int) to service_role;
