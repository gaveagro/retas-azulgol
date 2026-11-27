-- Calificación inicial: cada jugador califica a los demás (no a sí mismo) una vez, para el primer sorteo.
create table if not exists public.retas_initial_ratings (
  rater_id uuid not null references public.retas_players(id) on delete cascade,
  ratee_id uuid not null references public.retas_players(id) on delete cascade,
  stars int not null check (stars between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (rater_id, ratee_id),
  check (rater_id <> ratee_id)
);
create index if not exists retas_initial_ratings_ratee_idx on public.retas_initial_ratings(ratee_id);
alter table public.retas_initial_ratings enable row level security;
revoke all on public.retas_initial_ratings from anon, authenticated;

-- Nivel = nivel del admin (pesa como 3 votos) + calificaciones iniciales + calificaciones de partidos.
create or replace function public.retas_score(p uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select round(((select seed_rating from retas_players where id = p) * 3
          + coalesce((select sum(stars) from retas_ratings where ratee_id = p), 0)
          + coalesce((select sum(stars) from retas_initial_ratings where ratee_id = p), 0))
         / (3 + coalesce((select count(*) from retas_ratings where ratee_id = p), 0)
              + coalesce((select count(*) from retas_initial_ratings where ratee_id = p), 0)), 2)
$$;
revoke all on function public.retas_score(uuid) from public, anon, authenticated;

create or replace function public.retas_rate_initial(p_token text, p_ratee uuid, p_stars int) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  if me.id = p_ratee then raise exception 'No puedes calificarte a ti mismo'; end if;
  insert into retas_initial_ratings(rater_id, ratee_id, stars) values (me.id, p_ratee, p_stars)
  on conflict (rater_id, ratee_id) do update set stars = excluded.stars, created_at = now();
end $$;

create or replace function public.retas_my_initial_ratings(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  return (select coalesce(jsonb_object_agg(ratee_id, stars), '{}') from retas_initial_ratings where rater_id = me.id);
end $$;

create or replace function public.retas_admin_players(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'token', p.token, 'is_admin', p.is_admin, 'primary_pos', p.primary_pos,
      'secondary_pos', p.secondary_pos, 'seed_rating', p.seed_rating, 'phone', p.phone, 'active', p.active,
      'prepaid_weeks', p.prepaid_weeks, 'onboarded', p.onboarded, 'nickname', p.nickname,
      'score', retas_score(p.id),
      'votes', (select count(*) from retas_ratings where ratee_id = p.id) + (select count(*) from retas_initial_ratings where ratee_id = p.id),
      'rated_others', (select count(*) from retas_initial_ratings where rater_id = p.id)
    ) order by p.active desc, p.name), '[]') from retas_players p);
end $$;

grant execute on function public.retas_rate_initial(text, uuid, int), public.retas_my_initial_ratings(text) to anon, authenticated;
