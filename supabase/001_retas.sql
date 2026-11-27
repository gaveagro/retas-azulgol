-- Retas del sábado: tablas aisladas con prefijo retas_.
-- Nadie accede a las tablas directamente (RLS sin políticas); todo pasa por funciones
-- SECURITY DEFINER que reciben el token personal del jugador.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.retas_players (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token text not null unique default encode(extensions.gen_random_bytes(9), 'hex'),
  is_admin boolean not null default false,
  primary_pos text not null default 'MED' check (primary_pos in ('POR','DEF','MED','DEL')),
  secondary_pos text[] not null default '{}',
  seed_rating numeric not null default 3 check (seed_rating between 1 and 5),
  phone text,
  prepaid_weeks int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.retas_matches (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  venue text not null default 'Azul Gol',
  cost numeric not null default 1023,
  max_players int not null default 16,
  min_players int not null default 12,
  payment_info text not null default '',
  rsvp_closes_at timestamptz,
  pay_deadline timestamptz,
  teams_published boolean not null default false,
  ratings_open boolean not null default false,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.retas_rsvps (
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  player_id uuid not null references public.retas_players(id) on delete cascade,
  status text not null check (status in ('in','out')),
  responded_at timestamptz not null default now(),
  claimed_paid boolean not null default false,
  paid boolean not null default false,
  paid_method text check (paid_method in ('transfer','cash','prepaid')),
  paid_amount numeric,
  paid_at timestamptz,
  team text check (team in ('casaca','sin')),
  primary key (match_id, player_id)
);

create table if not exists public.retas_ratings (
  match_id uuid not null references public.retas_matches(id) on delete cascade,
  rater_id uuid not null references public.retas_players(id) on delete cascade,
  ratee_id uuid not null references public.retas_players(id) on delete cascade,
  stars int not null check (stars between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (match_id, rater_id, ratee_id),
  check (rater_id <> ratee_id)
);

alter table public.retas_players enable row level security;
alter table public.retas_matches enable row level security;
alter table public.retas_rsvps enable row level security;
alter table public.retas_ratings enable row level security;
revoke all on public.retas_players, public.retas_matches, public.retas_rsvps, public.retas_ratings from anon, authenticated;

-- Calificación combinada: nivel inicial pesa como 3 votos.
create or replace function public.retas_score(p uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select round(((select seed_rating from retas_players where id = p) * 3
          + coalesce((select sum(stars) from retas_ratings where ratee_id = p), 0))
         / (3 + coalesce((select count(*) from retas_ratings where ratee_id = p), 0)), 2)
$$;

create or replace function public.retas_auth(p_token text) returns public.retas_players
language plpgsql stable security definer set search_path = public as $$
declare me retas_players;
begin
  select * into me from retas_players where token = p_token and active;
  if me.id is null then raise exception 'Link no válido'; end if;
  return me;
end $$;

create or replace function public.retas_auth_admin(p_token text) returns public.retas_players
language plpgsql stable security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  if not me.is_admin then raise exception 'Solo admins'; end if;
  return me;
end $$;

-- Estado completo para la pantalla principal.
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
                             'phone', me.phone, 'prepaid_weeks', me.prepaid_weeks),
    'match', case when m.id is null then null else to_jsonb(m) end,
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'primary_pos', p.primary_pos, 'secondary_pos', p.secondary_pos,
        'score', case when me.is_admin then retas_score(p.id) end
      ) order by p.name), '[]') from retas_players p where p.active),
    'rsvps', (select coalesce(jsonb_agg(jsonb_build_object(
        'player_id', r.player_id, 'status', r.status, 'responded_at', r.responded_at,
        'claimed_paid', r.claimed_paid, 'paid', r.paid, 'paid_method', r.paid_method, 'paid_at', r.paid_at,
        'team', case when m.teams_published or me.is_admin then r.team end
      ) order by r.responded_at), '[]') from retas_rsvps r where r.match_id = m.id),
    'my_ratings', (select coalesce(jsonb_object_agg(ratee_id, stars), '{}')
        from retas_ratings where match_id = m.id and rater_id = me.id)
  );
  return res;
end $$;

create or replace function public.retas_rsvp(p_token text, p_match uuid, p_status text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches; cur retas_rsvps;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if m.rsvp_closes_at is not null and now() > m.rsvp_closes_at and not me.is_admin then
    raise exception 'Las confirmaciones ya cerraron. Habla con un admin.'; end if;
  select * into cur from retas_rsvps where match_id = p_match and player_id = me.id;
  insert into retas_rsvps(match_id, player_id, status) values (p_match, me.id, p_status)
  on conflict (match_id, player_id) do update
    set status = excluded.status,
        responded_at = case when retas_rsvps.status = excluded.status then retas_rsvps.responded_at else now() end;
  -- Usa un sábado pagado por adelantado
  if p_status = 'in' and coalesce(cur.paid, false) = false and me.prepaid_weeks > 0 then
    update retas_rsvps set paid = true, paid_method = 'prepaid', paid_at = now()
     where match_id = p_match and player_id = me.id;
    update retas_players set prepaid_weeks = prepaid_weeks - 1 where id = me.id;
  end if;
end $$;

-- Perfil: editar mis posiciones / celular y ver mi historial
create or replace function public.retas_update_profile(p_token text, p jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  update retas_players set
    primary_pos = coalesce(p->>'primary_pos', primary_pos),
    secondary_pos = case when p ? 'secondary_pos' then array(select jsonb_array_elements_text(p->'secondary_pos')) else secondary_pos end,
    phone = coalesce(p->>'phone', phone)
  where id = me.id;
end $$;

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
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
        'starts_at', m.starts_at, 'status', r.status, 'paid', r.paid, 'paid_method', r.paid_method, 'team', r.team
      ) order by m.starts_at desc), '[]')
      from retas_rsvps r join retas_matches m on m.id = r.match_id where r.player_id = me.id)
  );
end $$;

create or replace function public.retas_claim_paid(p_token text, p_match uuid, p_claim boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  update retas_rsvps set claimed_paid = p_claim where match_id = p_match and player_id = me.id;
end $$;

create or replace function public.retas_rate(p_token text, p_match uuid, p_ratee uuid, p_stars int) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if not m.ratings_open then raise exception 'Las calificaciones no están abiertas'; end if;
  if me.id = p_ratee then raise exception 'No puedes calificarte a ti mismo'; end if;
  if not exists (select 1 from retas_rsvps where match_id = p_match and player_id = me.id and status = 'in' and team is not null) then
    raise exception 'Solo califican los que jugaron'; end if;
  if not exists (select 1 from retas_rsvps where match_id = p_match and player_id = p_ratee and status = 'in' and team is not null) then
    raise exception 'Ese jugador no jugó'; end if;
  insert into retas_ratings(match_id, rater_id, ratee_id, stars) values (p_match, me.id, p_ratee, p_stars)
  on conflict (match_id, rater_id, ratee_id) do update set stars = excluded.stars, created_at = now();
end $$;

-- ===== Admin =====
create or replace function public.retas_admin_players(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'token', p.token, 'is_admin', p.is_admin, 'primary_pos', p.primary_pos,
      'secondary_pos', p.secondary_pos, 'seed_rating', p.seed_rating, 'phone', p.phone, 'active', p.active,
      'prepaid_weeks', p.prepaid_weeks,
      'score', retas_score(p.id),
      'votes', (select count(*) from retas_ratings where ratee_id = p.id)
    ) order by p.active desc, p.name), '[]') from retas_players p);
end $$;

create or replace function public.retas_admin_save_player(p_token text, p jsonb) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare pid uuid;
begin
  perform retas_auth_admin(p_token);
  if p ? 'id' and p->>'id' is not null then
    update retas_players set
      name = coalesce(p->>'name', name),
      is_admin = coalesce((p->>'is_admin')::boolean, is_admin),
      primary_pos = coalesce(p->>'primary_pos', primary_pos),
      secondary_pos = case when p ? 'secondary_pos' then array(select jsonb_array_elements_text(p->'secondary_pos')) else secondary_pos end,
      seed_rating = coalesce((p->>'seed_rating')::numeric, seed_rating),
      phone = coalesce(p->>'phone', phone),
      active = coalesce((p->>'active')::boolean, active),
      prepaid_weeks = coalesce((p->>'prepaid_weeks')::int, prepaid_weeks)
    where id = (p->>'id')::uuid returning id into pid;
  else
    insert into retas_players(name, is_admin, primary_pos, secondary_pos, seed_rating, phone)
    values (p->>'name', coalesce((p->>'is_admin')::boolean, false), coalesce(p->>'primary_pos','MED'),
            case when p ? 'secondary_pos' then array(select jsonb_array_elements_text(p->'secondary_pos')) else '{}' end,
            coalesce((p->>'seed_rating')::numeric, 3), p->>'phone')
    returning id into pid;
  end if;
  return pid;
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
    insert into retas_matches(starts_at, rsvp_closes_at, pay_deadline, venue, cost, max_players, min_players, payment_info, notes)
    values ((p->>'starts_at')::timestamptz, (p->>'rsvp_closes_at')::timestamptz, (p->>'pay_deadline')::timestamptz, coalesce(p->>'venue','Azul Gol'), coalesce((p->>'cost')::numeric,1023),
            coalesce((p->>'max_players')::int,16), coalesce((p->>'min_players')::int,12),
            coalesce(p->>'payment_info',''), coalesce(p->>'notes',''))
    returning id into mid;
  end if;
  return mid;
end $$;

create or replace function public.retas_admin_set_rsvp(p_token text, p_match uuid, p_player uuid, p_status text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  if p_status is null then
    delete from retas_rsvps where match_id = p_match and player_id = p_player;
  else
    insert into retas_rsvps(match_id, player_id, status) values (p_match, p_player, p_status)
    on conflict (match_id, player_id) do update set status = excluded.status;
  end if;
end $$;

create or replace function public.retas_admin_set_paid(p_token text, p_match uuid, p_player uuid, p_paid boolean, p_method text, p_weeks int default 1) returns void
language plpgsql volatile security definer set search_path = public as $$
declare cur retas_rsvps;
begin
  perform retas_auth_admin(p_token);
  select * into cur from retas_rsvps where match_id = p_match and player_id = p_player;
  if cur.player_id is null then
    insert into retas_rsvps(match_id, player_id, status) values (p_match, p_player, 'in');
  end if;
  -- si se desmarca un pago que usó crédito, se devuelve el crédito
  if not p_paid and cur.paid_method = 'prepaid' then
    update retas_players set prepaid_weeks = prepaid_weeks + 1 where id = p_player;
  end if;
  update retas_rsvps set paid = p_paid,
    paid_method = case when p_paid then p_method end,
    paid_at = case when p_paid then coalesce(case when cur.paid then cur.paid_at end, now()) end,
    status = case when p_paid then 'in' else status end
  where match_id = p_match and player_id = p_player;
  if p_paid and coalesce(p_weeks, 1) > 1 then
    update retas_players set prepaid_weeks = prepaid_weeks + (p_weeks - 1) where id = p_player;
  end if;
end $$;

-- p_teams: {"<player_id>": "casaca" | "sin" | null, ...}
create or replace function public.retas_admin_set_teams(p_token text, p_match uuid, p_teams jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  update retas_rsvps set team = null where match_id = p_match;
  update retas_rsvps r set team = t.value
    from jsonb_each_text(p_teams) t
   where r.match_id = p_match and r.player_id = t.key::uuid and t.value in ('casaca','sin');
end $$;

revoke all on function public.retas_score(uuid), public.retas_auth(text), public.retas_auth_admin(text) from public, anon, authenticated;
grant execute on function
  public.retas_state(text), public.retas_rsvp(text, uuid, text), public.retas_claim_paid(text, uuid, boolean),
  public.retas_rate(text, uuid, uuid, int), public.retas_admin_players(text), public.retas_admin_save_player(text, jsonb),
  public.retas_admin_save_match(text, jsonb), public.retas_admin_set_rsvp(text, uuid, uuid, text),
  public.retas_admin_set_paid(text, uuid, uuid, boolean, text, int), public.retas_admin_set_teams(text, uuid, jsonb),
  public.retas_update_profile(text, jsonb), public.retas_profile(text)
to anon, authenticated;
