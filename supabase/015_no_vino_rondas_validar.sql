-- "No vino", cambios de equipo de última hora, varios marcadores por día y validación de goles entre jugadores.
alter table public.retas_rsvps add column if not exists no_show boolean not null default false;
alter table public.retas_matches add column if not exists rounds jsonb not null default '[]'::jsonb;

create table if not exists public.retas_stat_checks (
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  player_id uuid not null references public.retas_players(id) on delete cascade,
  checker_id uuid not null references public.retas_players(id) on delete cascade,
  ok boolean,  -- null = quitó su respuesta
  created_at timestamptz not null default now(),
  primary key (match_id, player_id, checker_id),
  check (player_id <> checker_id)
);
alter table public.retas_stat_checks enable row level security;
revoke all on public.retas_stat_checks from anon, authenticated;

-- Jugó = estaba en un equipo y no se marcó como "no vino".
create or replace function public.retas_played(p_match uuid, p_player uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from retas_rsvps where match_id = p_match and player_id = p_player
                 and status = 'in' and team is not null and not no_show)
$$;

create or replace function public.retas_state(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches; res jsonb;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches
   where starts_at > now() - interval '2 days'
   order by starts_at asc limit 1;
  if m.id is null then
    select * into m from retas_matches order by starts_at desc limit 1;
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
        from retas_ratings where match_id = m.id and rater_id = me.id)
  );
  return res;
end $$;

-- Cambia de equipo, mete (confirma) o saca a alguien del equipo, en un solo paso.
create or replace function public.retas_admin_set_team(p_token text, p_match uuid, p_player uuid, p_team text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  if p_team is not null and p_team not in ('casaca', 'sin') then raise exception 'Equipo no válido'; end if;
  insert into retas_rsvps(match_id, player_id, status, team) values (p_match, p_player, 'in', p_team)
  on conflict (match_id, player_id) do update set team = excluded.team,
    status = case when excluded.team is not null then 'in' else retas_rsvps.status end,
    no_show = case when excluded.team is not null then false else retas_rsvps.no_show end,
    responded_at = case when retas_rsvps.status = 'in' then retas_rsvps.responded_at else now() end;
end $$;

-- Confirmó y no llegó: sigue contando como confirmado (y debe su pago), pero no cuenta como que jugó.
create or replace function public.retas_admin_no_show(p_token text, p_match uuid, p_player uuid, p_no_show boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  update retas_rsvps set no_show = p_no_show where match_id = p_match and player_id = p_player and status = 'in';
end $$;

-- Marcadores del día: [{"c":5,"s":4,"note":"..."}]. El primero también se guarda en score_casaca/score_sin.
create or replace function public.retas_admin_set_rounds(p_token text, p_match uuid, p_rounds jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
declare clean jsonb;
begin
  perform retas_auth_admin(p_token);
  select coalesce(jsonb_agg(jsonb_build_object('c', greatest(0, (x->>'c')::int), 's', greatest(0, (x->>'s')::int), 'note', left(coalesce(x->>'note', ''), 140)) order by i), '[]')
    into clean from jsonb_array_elements(coalesce(p_rounds, '[]')) with ordinality t(x, i)
   where x->>'c' is not null and x->>'s' is not null;
  update retas_matches set rounds = clean,
    score_casaca = (clean->0->>'c')::int, score_sin = (clean->0->>'s')::int
   where id = p_match;
end $$;

-- Los que jugaron confirman (ok) o disputan los números que anotó otro. null quita su respuesta.
create or replace function public.retas_check_stats(p_token text, p_match uuid, p_player uuid, p_ok boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if not retas_ratings_open(m) then raise exception 'Se valida al terminar el partido'; end if;
  if me.id = p_player then raise exception 'No puedes validar tus propios números'; end if;
  if not retas_played(p_match, me.id) then raise exception 'Solo validan los que jugaron'; end if;
  insert into retas_stat_checks(match_id, player_id, checker_id, ok) values (p_match, p_player, me.id, p_ok)
  on conflict (match_id, player_id, checker_id) do update set ok = excluded.ok, created_at = now();
end $$;

-- Al cambiar los números de alguien, sus validaciones anteriores ya no aplican (solo cuentan las posteriores a updated_at).
create or replace function public.retas_report_stats(p_token text, p_match uuid, p_goals int, p_assists int) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if not retas_ratings_open(m) then raise exception 'Se anota al terminar el partido'; end if;
  if not retas_played(p_match, me.id) then raise exception 'Solo anotan los que jugaron'; end if;
  insert into retas_match_stats(match_id, player_id, goals, assists) values (p_match, me.id, greatest(0, p_goals), greatest(0, p_assists))
  on conflict (match_id, player_id) do update set goals = excluded.goals, assists = excluded.assists, updated_at = now()
    where not retas_match_stats.edited_by_admin
      and (retas_match_stats.goals, retas_match_stats.assists) is distinct from (excluded.goals, excluded.assists);
end $$;

create or replace function public.retas_admin_set_stats(p_token text, p_match uuid, p_player uuid, p_goals int, p_assists int) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  insert into retas_match_stats(match_id, player_id, goals, assists, edited_by_admin)
  values (p_match, p_player, greatest(0, p_goals), greatest(0, p_assists), true)
  on conflict (match_id, player_id) do update set goals = excluded.goals, assists = excluded.assists, edited_by_admin = true, updated_at = now();
end $$;

create or replace function public.retas_match_summary(p_token text, p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  return jsonb_build_object(
    'score_casaca', m.score_casaca, 'score_sin', m.score_sin, 'rounds', m.rounds,
    'stats', (select coalesce(jsonb_object_agg(player_id, jsonb_build_object('goals', goals, 'assists', assists, 'admin', edited_by_admin)), '{}')
              from retas_match_stats where match_id = p_match),
    'mvp_votes', (select coalesce(jsonb_object_agg(votee_id, n), '{}')
                  from (select votee_id, count(*) n from retas_mvp_votes where match_id = p_match group by votee_id) x),
    'my_mvp', (select votee_id from retas_mvp_votes where match_id = p_match and voter_id = me.id),
    'checks', (select coalesce(jsonb_object_agg(player_id, jsonb_build_object('ok', ok_n, 'no', no_n)), '{}')
               from (select c.player_id, count(*) filter (where c.ok) ok_n, count(*) filter (where not c.ok) no_n
                     from retas_stat_checks c join retas_match_stats s on s.match_id = c.match_id and s.player_id = c.player_id
                     where c.match_id = p_match and c.ok is not null and c.created_at >= s.updated_at group by c.player_id) x),
    'my_checks', (select coalesce(jsonb_object_agg(c.player_id, c.ok), '{}')
                  from retas_stat_checks c join retas_match_stats s on s.match_id = c.match_id and s.player_id = c.player_id
                  where c.match_id = p_match and c.checker_id = me.id and c.ok is not null and c.created_at >= s.updated_at)
  );
end $$;

grant execute on function public.retas_admin_set_team(text, uuid, uuid, text), public.retas_admin_no_show(text, uuid, uuid, boolean),
  public.retas_admin_set_rounds(text, uuid, jsonb), public.retas_check_stats(text, uuid, uuid, boolean) to anon, authenticated;
