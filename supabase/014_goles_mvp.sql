-- Goles, asistencias (cada quien anota los suyos, admins corrigen), voto de MVP y marcador final.
alter table public.retas_matches
  add column if not exists score_casaca int,
  add column if not exists score_sin int;

create table if not exists public.retas_match_stats (
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  player_id uuid not null references public.retas_players(id) on delete cascade,
  goals int not null default 0 check (goals between 0 and 30),
  assists int not null default 0 check (assists between 0 and 30),
  edited_by_admin boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (match_id, player_id)
);
create table if not exists public.retas_mvp_votes (
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  voter_id uuid not null references public.retas_players(id) on delete cascade,
  votee_id uuid not null references public.retas_players(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (match_id, voter_id),
  check (voter_id <> votee_id)
);
create index if not exists retas_match_stats_player_idx on public.retas_match_stats(player_id);
create index if not exists retas_mvp_votes_votee_idx on public.retas_mvp_votes(votee_id);
alter table public.retas_match_stats enable row level security;
alter table public.retas_mvp_votes enable row level security;
revoke all on public.retas_match_stats, public.retas_mvp_votes from anon, authenticated;

create or replace function public.retas_played(p_match uuid, p_player uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from retas_rsvps where match_id = p_match and player_id = p_player and status = 'in' and team is not null)
$$;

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
    where not retas_match_stats.edited_by_admin;
end $$;

create or replace function public.retas_vote_mvp(p_token text, p_match uuid, p_votee uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if not retas_ratings_open(m) then raise exception 'El MVP se vota al terminar el partido'; end if;
  if me.id = p_votee then raise exception 'No puedes votar por ti'; end if;
  if not retas_played(p_match, me.id) then raise exception 'Solo votan los que jugaron'; end if;
  if not retas_played(p_match, p_votee) then raise exception 'Ese jugador no jugó'; end if;
  insert into retas_mvp_votes(match_id, voter_id, votee_id) values (p_match, me.id, p_votee)
  on conflict (match_id, voter_id) do update set votee_id = excluded.votee_id, created_at = now();
end $$;

-- Resumen visible para todos: marcador, goles/asistencias por jugador, votos de MVP (conteo, no quién votó).
create or replace function public.retas_match_summary(p_token text, p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  return jsonb_build_object(
    'score_casaca', m.score_casaca, 'score_sin', m.score_sin,
    'stats', (select coalesce(jsonb_object_agg(player_id, jsonb_build_object('goals', goals, 'assists', assists, 'admin', edited_by_admin)), '{}')
              from retas_match_stats where match_id = p_match),
    'mvp_votes', (select coalesce(jsonb_object_agg(votee_id, n), '{}')
                  from (select votee_id, count(*) n from retas_mvp_votes where match_id = p_match group by votee_id) x),
    'my_mvp', (select votee_id from retas_mvp_votes where match_id = p_match and voter_id = me.id)
  );
end $$;

create or replace function public.retas_admin_set_stats(p_token text, p_match uuid, p_player uuid, p_goals int, p_assists int) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  insert into retas_match_stats(match_id, player_id, goals, assists, edited_by_admin)
  values (p_match, p_player, greatest(0, p_goals), greatest(0, p_assists), true)
  on conflict (match_id, player_id) do update set goals = excluded.goals, assists = excluded.assists, edited_by_admin = true, updated_at = now();
end $$;

create or replace function public.retas_admin_set_score(p_token text, p_match uuid, p_casaca int, p_sin int) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  update retas_matches set score_casaca = p_casaca, score_sin = p_sin where id = p_match;
end $$;

-- Perfil con números reales. MVP = el más votado de cada partido (empates cuentan para todos).
create or replace function public.retas_profile(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  return jsonb_build_object(
    'played', (select count(*) from retas_rsvps r join retas_matches m on m.id = r.match_id
                where r.player_id = me.id and r.team is not null and m.starts_at < now()),
    'ratings_given', (select count(*) from retas_ratings where rater_id = me.id),
    'votes_received', (select count(*) from retas_ratings where ratee_id = me.id),
    'goals', (select coalesce(sum(goals), 0) from retas_match_stats where player_id = me.id),
    'assists', (select coalesce(sum(assists), 0) from retas_match_stats where player_id = me.id),
    'mvps', (select count(*) from (
               select match_id, votee_id, count(*) n, max(count(*)) over (partition by match_id) top
               from retas_mvp_votes group by match_id, votee_id) x
             where x.votee_id = me.id and x.n = x.top),
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
        'starts_at', m.starts_at, 'status', r.status, 'paid', r.paid, 'paid_method', r.paid_method, 'team', r.team,
        'goals', s.goals, 'assists', s.assists
      ) order by m.starts_at desc), '[]')
      from retas_rsvps r join retas_matches m on m.id = r.match_id
      left join retas_match_stats s on s.match_id = r.match_id and s.player_id = r.player_id
      where r.player_id = me.id)
  );
end $$;

revoke all on function public.retas_played(uuid, uuid) from public, anon, authenticated;
grant execute on function public.retas_report_stats(text, uuid, int, int), public.retas_vote_mvp(text, uuid, uuid),
  public.retas_match_summary(text, uuid), public.retas_admin_set_stats(text, uuid, uuid, int, int),
  public.retas_admin_set_score(text, uuid, int, int) to anon, authenticated;
