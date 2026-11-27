-- Perfil completo al entrar, y calificaciones que se abren solas 1 h después del partido.
alter table public.retas_players
  add column if not exists nickname text,
  add column if not exists foot text check (foot in ('der','izq','ambos')),
  add column if not exists birthday date,
  add column if not exists onboarded boolean not null default false;

create or replace function public.retas_ratings_open(m public.retas_matches) returns boolean
language sql stable as $$ select coalesce(m.ratings_open, false) or now() >= m.starts_at + interval '60 minutes' $$;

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
        'team', case when m.teams_published or me.is_admin then r.team end
      ) order by r.responded_at), '[]') from retas_rsvps r where r.match_id = m.id),
    'my_ratings', (select coalesce(jsonb_object_agg(ratee_id, stars), '{}')
        from retas_ratings where match_id = m.id and rater_id = me.id)
  );
  return res;
end $$;

create or replace function public.retas_rate(p_token text, p_match uuid, p_ratee uuid, p_stars int) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players; m retas_matches;
begin
  me := retas_auth(p_token);
  select * into m from retas_matches where id = p_match;
  if not retas_ratings_open(m) then raise exception 'Las calificaciones se abren al terminar el partido'; end if;
  if me.id = p_ratee then raise exception 'No puedes calificarte a ti mismo'; end if;
  if not exists (select 1 from retas_rsvps where match_id = p_match and player_id = me.id and status = 'in' and team is not null) then
    raise exception 'Solo califican los que jugaron'; end if;
  if not exists (select 1 from retas_rsvps where match_id = p_match and player_id = p_ratee and status = 'in' and team is not null) then
    raise exception 'Ese jugador no jugó'; end if;
  insert into retas_ratings(match_id, rater_id, ratee_id, stars) values (p_match, me.id, p_ratee, p_stars)
  on conflict (match_id, rater_id, ratee_id) do update set stars = excluded.stars, created_at = now();
end $$;

create or replace function public.retas_update_profile(p_token text, p jsonb) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  update retas_players set
    name = coalesce(nullif(trim(p->>'name'), ''), name),
    nickname = case when p ? 'nickname' then nullif(trim(p->>'nickname'), '') else nickname end,
    foot = case when p ? 'foot' then nullif(p->>'foot', '') else foot end,
    birthday = case when p ? 'birthday' then nullif(p->>'birthday', '')::date else birthday end,
    primary_pos = coalesce(p->>'primary_pos', primary_pos),
    secondary_pos = case when p ? 'secondary_pos' then array(select jsonb_array_elements_text(p->'secondary_pos')) else secondary_pos end,
    phone = case when p ? 'phone' then nullif(trim(p->>'phone'), '') else phone end,
    onboarded = onboarded or coalesce((p->>'onboarded')::boolean, false)
  where id = me.id;
end $$;

revoke all on function public.retas_ratings_open(public.retas_matches) from public, anon, authenticated;
