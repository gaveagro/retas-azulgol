-- El partido actual cambia al próximo 6 h después de empezar; el anterior queda disponible para votar/stats.
-- Partidos cancelados (p. ej. duplicados) se ocultan sin borrarlos.
alter table public.retas_matches add column if not exists cancelled boolean not null default false;

create or replace function public.retas_state(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches; pm retas_matches; res jsonb;
begin
  me := retas_auth(p_token);
  -- Partido actual: el que está por jugarse o se está jugando (hasta 6 h después de empezar).
  select * into m from retas_matches
   where not cancelled and starts_at > now() - interval '6 hours'
   order by starts_at asc, created_at asc limit 1;
  if m.id is null then
    select * into m from retas_matches where not cancelled order by starts_at desc, created_at asc limit 1;
  end if;
  -- Partido anterior (últimos 5 días): solo para votar MVP, anotar goles y calificar.
  if m.starts_at > now() then
    select * into pm from retas_matches
     where not cancelled and starts_at <= now() and starts_at > now() - interval '5 days'
     order by starts_at desc limit 1;
  end if;

  res := jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'name', me.name, 'is_admin', me.is_admin,
                             'primary_pos', me.primary_pos, 'secondary_pos', me.secondary_pos,
                             'phone', me.phone, 'prepaid_weeks', me.prepaid_weeks,
                             'nickname', me.nickname, 'foot', me.foot, 'birthday', me.birthday, 'onboarded', me.onboarded),
    'match', case when m.id is null then null
                  else to_jsonb(m) || jsonb_build_object('ratings_open', retas_ratings_open(m), 'ratings_forced', m.ratings_open) end,
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'nickname', p.nickname, 'primary_pos', p.primary_pos, 'secondary_pos', p.secondary_pos,
        'score', case when me.is_admin then retas_score(p.id) end
      ) order by p.name), '[]') from retas_players p where p.active),
    'rsvps', (select coalesce(jsonb_agg(jsonb_build_object(
        'player_id', r.player_id, 'status', r.status, 'responded_at', r.responded_at,
        'claimed_paid', r.claimed_paid, 'paid', r.paid, 'paid_method', r.paid_method, 'paid_at', r.paid_at,
        'no_show', r.no_show,
        'team', case when m.teams_published or me.is_admin then r.team end
      ) order by r.responded_at), '[]') from retas_rsvps r where r.match_id = m.id),
    'my_ratings', (select coalesce(jsonb_object_agg(ratee_id, stars), '{}')
        from retas_ratings where match_id = m.id and rater_id = me.id),
    'prev', case when pm.id is null then null else jsonb_build_object(
      'match', to_jsonb(pm) - 'payment_info' - 'gate_phone' || jsonb_build_object('ratings_open', retas_ratings_open(pm)),
      'rsvps', (select coalesce(jsonb_agg(jsonb_build_object(
          'player_id', r.player_id, 'status', r.status, 'no_show', r.no_show,
          'team', case when pm.teams_published or me.is_admin then r.team end)), '[]')
          from retas_rsvps r where r.match_id = pm.id),
      'my_ratings', (select coalesce(jsonb_object_agg(ratee_id, stars), '{}')
          from retas_ratings where match_id = pm.id and rater_id = me.id)) end
  );
  return res;
end $$;

create or replace function public.retas_admin_save_match(p_token text, p jsonb) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare mid uuid;
begin
  perform retas_auth_admin(p_token);
  if p ? 'id' and p->>'id' is not null then
    update retas_matches set
      starts_at = coalesce((p->>'starts_at')::timestamptz, starts_at),
      venue = coalesce(p->>'venue', venue),
      cost = coalesce((p->>'cost')::numeric, cost),
      max_players = coalesce((p->>'max_players')::int, max_players),
      min_players = coalesce((p->>'min_players')::int, min_players),
      payment_info = coalesce(p->>'payment_info', payment_info),
      rsvp_closes_at = case when p ? 'rsvp_closes_at' then (p->>'rsvp_closes_at')::timestamptz else rsvp_closes_at end,
      pay_deadline = case when p ? 'pay_deadline' then (p->>'pay_deadline')::timestamptz else pay_deadline end,
      teams_published = coalesce((p->>'teams_published')::boolean, teams_published),
      ratings_open = coalesce((p->>'ratings_open')::boolean, ratings_open),
      notes = coalesce(p->>'notes', notes)
    where id = (p->>'id')::uuid returning id into mid;
  else
    -- Si ya hay un partido a esa hora, no se duplica: se regresa el existente.
    select id into mid from retas_matches where not cancelled and starts_at = (p->>'starts_at')::timestamptz order by created_at limit 1;
    if mid is not null then return mid; end if;
    insert into retas_matches(starts_at, rsvp_closes_at, pay_deadline, venue, cost, max_players, min_players, payment_info, notes)
    values ((p->>'starts_at')::timestamptz, (p->>'rsvp_closes_at')::timestamptz, (p->>'pay_deadline')::timestamptz, coalesce(p->>'venue','Azul Gol'), coalesce((p->>'cost')::numeric,1023),
            coalesce((p->>'max_players')::int,16), coalesce((p->>'min_players')::int,12),
            coalesce(p->>'payment_info',''), coalesce(p->>'notes',''))
    returning id into mid;
  end if;
  return mid;
end $$;
