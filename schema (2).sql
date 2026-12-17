-- Verve · schema Supabase
-- Esegui questo file nel SQL Editor del progetto, una sola volta.
-- Include: tabelle, RLS, slug casuale, limite 2 serie, pagina pubblica, avatar.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (char_length(username) between 2 and 32),
  slug text not null unique check (slug ~ '^[a-z]{3,12}-[0-9]{2,3}$'),
  avatar_url text check (avatar_url is null or avatar_url ~ '^https://'),
  xp_total int not null default 0 check (xp_total between 0 and 5),
  xp_day date,
  xp_today int not null default 0 check (xp_today between 0 and 3),
  duel jsonb not null default '{}'::jsonb,
  week jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- library
create table if not exists public.library_items (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  item_id text not null check (char_length(item_id) between 1 and 80),
  title text not null check (char_length(title) between 1 and 160),
  cat text not null check (cat in ('movie', 'series', 'game')),
  status text not null check (status in ('watching', 'seen', 'torecover')),
  added_at timestamptz not null default now(),
  primary key (user_id, item_id),
  constraint watching_only_series check (status <> 'watching' or cat = 'series')
);
create index if not exists library_items_user_idx on public.library_items (user_id, added_at desc);

-- ---------------------------------------------------------------- slug
create or replace function public.make_slug()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  words text[] := array['alto','amico','bravo','calmo','dolce','forte','giusto','libero','luminoso','magnifico','nuovo','pronto','rapido','sereno','solare','tranquillo','veloce','vivace','zen'];
  candidate text;
  i int := 0;
begin
  loop
    candidate := words[1 + floor(random() * array_length(words, 1))::int]
      || '-' || (10 + floor(random() * 90))::int;
    exit when not exists (select 1 from public.profiles p where p.slug = candidate);
    i := i + 1;
    if i > 60 then
      candidate := 'verve-' || lpad((100 + floor(random() * 900))::int::text, 3, '0');
      exit;
    end if;
  end loop;
  return candidate;
end;
$$;

-- ---------------------------------------------------------------- new user
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uname text;
begin
  uname := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'username'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'utente'
  );
  uname := left(btrim(regexp_replace(uname, '\s+', ' ', 'g')), 32);
  if char_length(uname) < 2 then
    uname := 'utente-' || substr(new.id::text, 1, 4);
  end if;
  insert into public.profiles (id, username, slug)
  values (new.id, uname, public.make_slug())
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- 2 series max
create or replace function public.enforce_two_watching()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if new.cat = 'series' and new.status = 'watching' then
    select count(*) into n
    from public.library_items
    where user_id = new.user_id
      and cat = 'series'
      and status = 'watching'
      and item_id <> new.item_id;
    if n >= 2 then
      raise exception 'max_two_watching' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists enforce_two_watching_trg on public.library_items;
create trigger enforce_two_watching_trg
  before insert or update on public.library_items
  for each row execute function public.enforce_two_watching();

-- ---------------------------------------------------------------- protect slug
-- Il client puo' aggiornare solo username, avatar, xp, duel, week.
-- Slug e id si cambiano solo con revoke_share().
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('verve.slug_change', true), '') <> 'on' then
    new.slug := old.slug;
  end if;
  new.id := old.id;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists protect_profile_fields_trg on public.profiles;
create trigger protect_profile_fields_trg
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- ---------------------------------------------------------------- revoke share
create or replace function public.revoke_share()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  ns text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = 'P0001';
  end if;
  perform set_config('verve.slug_change', 'on', true);
  update public.profiles
    set slug = public.make_slug()
    where id = auth.uid()
    returning slug into ns;
  return ns;
end;
$$;
revoke all on function public.revoke_share() from public;
grant execute on function public.revoke_share() to authenticated;

-- ---------------------------------------------------------------- public page
-- Restituisce SOLO username, titoli, categorie, stati.
-- Mai email, id utente, slug di altri, xp o note.
create or replace function public.public_library(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  pid uuid;
  uname text;
  payload jsonb;
begin
  if p_slug is null or p_slug !~ '^[a-z]{3,12}-[0-9]{2,3}$' then
    return null;
  end if;
  select id, username into pid, uname from public.profiles where slug = p_slug;
  if pid is null then
    return null;
  end if;
  select coalesce(
    jsonb_agg(
      jsonb_build_object('title', title, 'cat', cat, 'status', status)
      order by added_at desc
    ), '[]'::jsonb
  ) into payload
  from (
    select title, cat, status, added_at
    from public.library_items
    where user_id = pid
    order by added_at desc
    limit 500
  ) t;
  return jsonb_build_object('username', uname, 'items', payload);
end;
$$;
revoke all on function public.public_library(text) from public;
grant execute on function public.public_library(text) to anon, authenticated;

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.library_items enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists lib_select_own on public.library_items;
create policy lib_select_own on public.library_items
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists lib_insert_own on public.library_items;
create policy lib_insert_own on public.library_items
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists lib_update_own on public.library_items;
create policy lib_update_own on public.library_items
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists lib_delete_own on public.library_items;
create policy lib_delete_own on public.library_items
  for delete to authenticated using (auth.uid() = user_id);

-- Nessun insert/delete diretto sui profili: nasce dal trigger, si cancella con l'account.
revoke insert, delete on public.profiles from anon, authenticated;
revoke all on public.library_items from anon;

-- ---------------------------------------------------------------- login lockout
-- Solo la Edge Function (service_role) legge e scrive qui. RLS senza policy = nessun accesso client.
create table if not exists public.login_attempts (
  key text primary key,
  fails int not null default 0,
  first_at timestamptz not null default now(),
  blocked_until timestamptz
);
alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from anon, authenticated;

-- ---------------------------------------------------------------- catalog
-- Catalogo aggiornato ogni giorno da GitHub Actions (update-catalog.mjs).
-- Lettura pubblica dal sito; scrittura solo con service_role (GitHub Secret).
create table if not exists public.catalog_items (
  id text primary key,
  c text not null check (c in ('IT', 'FR', 'ES', 'EN', 'GL')),
  cat text not null check (cat in ('movie', 'series', 'game')),
  title text not null,
  plat text not null default '',
  time text not null default '',
  score numeric not null default 0,
  game_type text not null default '',
  release_date date,
  status text not null default '',
  source text not null default '',
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists catalog_items_cat_idx on public.catalog_items (c, cat, score desc);
alter table public.catalog_items enable row level security;
drop policy if exists catalog_items_read on public.catalog_items;
create policy catalog_items_read on public.catalog_items
  for select to anon, authenticated using (true);
revoke all on public.catalog_items from anon, authenticated;
grant select on public.catalog_items to anon, authenticated;

-- ---------------------------------------------------------------- avatar bucket
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

drop policy if exists avatars_read on storage.objects;
create policy avatars_read on storage.objects
  for select using (bucket_id = 'avatars');

drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
