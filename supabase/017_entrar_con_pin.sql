-- Entrar desde el link general: quien nunca ha entrado elige su nombre y crea un PIN de 4 dígitos;
-- después cualquiera entra desde otro celular con su nombre + PIN. 5 intentos fallidos bloquean (un admin desbloquea).
alter table public.retas_players
  add column if not exists pin_hash text,
  add column if not exists pin_fails int not null default 0;

-- Lista pública mínima (nombre corto) para elegir quién eres.
create or replace function public.retas_who(p_dummy int default 0) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', id,
      'name', split_part(name, ' ', 1) || coalesce(' ' || left(nullif(split_part(name, ' ', 2), ''), 1) || '.', ''),
      'nickname', nullif(nickname, ''),
      'state', case when pin_hash is not null then 'pin' when not onboarded then 'new' else 'link' end
    ) order by name), '[]')
  from retas_players where active
$$;

create or replace function public.retas_claim(p_player uuid, p_pin text) returns text
language plpgsql volatile security definer set search_path = public as $$
declare p retas_players;
begin
  if p_pin !~ '^\d{4}$' then raise exception 'El PIN son 4 números'; end if;
  select * into p from retas_players where id = p_player and active for update;
  if p.id is null then raise exception 'Jugador no encontrado'; end if;
  if p.pin_hash is not null or p.onboarded then raise exception 'Este jugador ya entró antes. Usa su PIN o pide su link a un admin'; end if;
  update retas_players set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')), pin_fails = 0 where id = p.id;
  return p.token;
end $$;

-- Regresa {token} o {error}: no lanza excepción para que el conteo de intentos fallidos sí se guarde.
create or replace function public.retas_pin_login(p_player uuid, p_pin text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare p retas_players;
begin
  select * into p from retas_players where id = p_player and active for update;
  if p.id is null or p.pin_hash is null then return jsonb_build_object('error', 'Este jugador no tiene PIN'); end if;
  if p.pin_fails >= 5 then return jsonb_build_object('error', 'PIN bloqueado por intentos fallidos. Pide a un admin que lo desbloquee'); end if;
  if p.pin_hash <> extensions.crypt(coalesce(p_pin, ''), p.pin_hash) then
    update retas_players set pin_fails = pin_fails + 1 where id = p.id;
    return jsonb_build_object('error', case when p.pin_fails >= 4 then 'PIN incorrecto. Se bloqueó: pide a un admin que lo desbloquee'
                                            else format('PIN incorrecto (te quedan %s intentos)', 4 - p.pin_fails) end);
  end if;
  update retas_players set pin_fails = 0 where id = p.id;
  return jsonb_build_object('token', p.token);
end $$;

-- El jugador (ya dentro con su link) crea o cambia su PIN.
create or replace function public.retas_set_pin(p_token text, p_pin text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  if p_pin !~ '^\d{4}$' then raise exception 'El PIN son 4 números'; end if;
  update retas_players set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')), pin_fails = 0 where id = me.id;
end $$;

create or replace function public.retas_has_pin(p_token text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me retas_players;
begin
  me := retas_auth(p_token);
  return me.pin_hash is not null;
end $$;

-- Admin: borra el PIN (el jugador vuelve a crearlo desde su link) y quita el bloqueo.
create or replace function public.retas_admin_reset_pin(p_token text, p_player uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform retas_auth_admin(p_token);
  update retas_players set pin_hash = null, pin_fails = 0 where id = p_player;
end $$;

grant execute on function public.retas_who(int), public.retas_claim(uuid, text), public.retas_pin_login(uuid, text),
  public.retas_set_pin(text, text), public.retas_has_pin(text), public.retas_admin_reset_pin(text, uuid) to anon, authenticated;
