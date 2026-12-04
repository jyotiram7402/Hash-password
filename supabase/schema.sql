-- =============================================================
-- Vault database schema (Supabase / Postgres)
-- Paste into Supabase → SQL Editor → New query → Run.
-- Safe to run again: uses IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- The server only ever stores ciphertext. Never add plaintext columns.
-- =============================================================

-- Helper schema for functions that must not be exposed through the Data API.
create schema if not exists private;
grant usage on schema private to authenticated;

-- ---------- Tables ----------

-- One row per user: KDF parameters + two wrapped copies of the vault key.
create table if not exists public.vault_keys (
  user_id                 uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  kdf_algorithm           text    not null default 'argon2id' check (kdf_algorithm = 'argon2id'),
  kdf_salt                text    not null check (char_length(kdf_salt) between 22 and 64),
  kdf_memory_kib          integer not null check (kdf_memory_kib between 19456 and 1048576),
  kdf_iterations          integer not null check (kdf_iterations between 2 and 50),
  kdf_parallelism         integer not null check (kdf_parallelism between 1 and 16),
  wrapped_key             text    not null check (char_length(wrapped_key) between 40 and 200),
  wrapped_key_iv          text    not null check (char_length(wrapped_key_iv) = 16),
  recovery_wrapped_key    text    not null check (char_length(recovery_wrapped_key) between 40 and 200),
  recovery_wrapped_key_iv text    not null check (char_length(recovery_wrapped_key_iv) = 16),
  key_version             integer not null default 1 check (key_version >= 1),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
-- Closed from the moment it exists. Supabase grants anon and authenticated on
-- every new table in public by default, with Row Level Security off; the full
-- policies come further down, and this just means a script that stops halfway
-- never leaves a table readable by anyone holding the publishable key.
alter table public.vault_keys enable row level security;
revoke all on table public.vault_keys from anon, authenticated;

-- One row per encrypted item. Everything readable lives inside ciphertext.
create table if not exists public.vault_items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  ciphertext  text not null check (char_length(ciphertext) between 24 and 400000),
  iv          text not null check (char_length(iv) = 16),
  enc_version smallint not null default 1 check (enc_version >= 1),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.vault_items enable row level security;
revoke all on table public.vault_items from anon, authenticated;
create index if not exists vault_items_user_updated_idx
  on public.vault_items (user_id, updated_at desc);

-- Optional passkey quick-unlock wrappers (one per enrolled device).
create table if not exists public.vault_passkeys (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  credential_id  text not null check (char_length(credential_id) between 16 and 1400),
  prf_salt       text not null check (char_length(prf_salt) between 40 and 64),
  wrapped_key    text not null check (char_length(wrapped_key) between 40 and 200),
  wrapped_key_iv text not null check (char_length(wrapped_key_iv) = 16),
  label          text not null default 'This device' check (char_length(label) between 1 and 60),
  created_at     timestamptz not null default now(),
  last_used_at   timestamptz,
  unique (user_id, credential_id)
);
alter table public.vault_passkeys enable row level security;
revoke all on table public.vault_passkeys from anon, authenticated;

-- Staging for "Rotate vault key": every item re-encrypted under the new key is
-- written here first, in batches, and only commit_vault_rotation() swaps them
-- into vault_items, in one transaction. If the browser closes halfway, the
-- live vault is untouched and these rows are simply cleared next time.
-- source_updated_at is the live row's updated_at when it was read, so the
-- commit can refuse if anything changed on another device in the meantime.
create table if not exists public.vault_items_next (
  id                uuid primary key references public.vault_items (id) on delete cascade,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  ciphertext        text not null check (char_length(ciphertext) between 24 and 400000),
  iv                text not null check (char_length(iv) = 16),
  enc_version       smallint not null default 1 check (enc_version >= 1),
  source_updated_at timestamptz not null,
  created_at        timestamptz not null default now()
);
alter table public.vault_items_next enable row level security;
revoke all on table public.vault_items_next from anon, authenticated;

-- Share links: one item's chosen fields, sealed under a key that exists only in
-- the link's fragment (never sent to any server). The owner creates, lists
-- and revokes their own; whoever holds the link opens it through
-- open_share(), which counts the view and deletes the row when it runs out.
-- item_id only lets the owner see which item a link was for; deleting the
-- item deletes its links.
create table if not exists public.vault_shares (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  item_id     uuid references public.vault_items (id) on delete cascade,
  ciphertext  text not null check (char_length(ciphertext) between 24 and 120000),
  iv          text not null check (char_length(iv) = 16),
  max_views   integer not null check (max_views between 1 and 10),
  views       integer not null default 0 check (views >= 0),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
alter table public.vault_shares enable row level security;
revoke all on table public.vault_shares from anon, authenticated;
-- WebAuthn allows credential ids of up to 1023 bytes, which is 1364 characters
-- in base64url; the original cap of 1024 characters was below that. CREATE
-- TABLE IF NOT EXISTS never changes an existing table, so the cap is re-applied
-- here for projects that already have one.
alter table public.vault_passkeys drop constraint if exists vault_passkeys_credential_id_check;
alter table public.vault_passkeys add constraint vault_passkeys_credential_id_check
  check (char_length(credential_id) between 16 and 1400);

-- ---------- Helper functions ----------

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Keeps one account from filling the free database: at most 5000 items and
-- 100 MB of ciphertext per user. The row count alone was not enough — 5000
-- rows of the 400,000-character maximum is 1.9 GB against a 500 MB database —
-- and it was only checked on insert, so a small row could be updated into a
-- huge one. The byte budget is checked on insert and on every change to
-- ciphertext. The function runs as the caller, under Row Level Security, so
-- it only ever sees that user's own rows.
create or replace function private.enforce_vault_item_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  used bigint;
begin
  if tg_op = 'INSERT' then
    if (select count(*) from public.vault_items where user_id = new.user_id) >= 5000 then
      raise exception 'Vault item limit reached (5000 items)';
    end if;
  end if;

  select coalesce(sum(char_length(ciphertext)), 0) into used
    from public.vault_items
   where user_id = new.user_id and id <> new.id;
  if used + char_length(new.ciphertext) > 100000000 then
    raise exception 'Vault storage limit reached (100 MB)';
  end if;

  return new;
end;
$$;

-- The same budget for the rotation staging table, which can briefly hold a
-- second copy of every item.
create or replace function private.enforce_vault_next_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  used bigint;
begin
  if tg_op = 'INSERT' then
    if (select count(*) from public.vault_items_next where user_id = new.user_id) >= 5000 then
      raise exception 'Vault item limit reached (5000 items)';
    end if;
  end if;

  select coalesce(sum(char_length(ciphertext)), 0) into used
    from public.vault_items_next
   where user_id = new.user_id and id <> new.id;
  if used + char_length(new.ciphertext) > 100000000 then
    raise exception 'Vault storage limit reached (100 MB)';
  end if;

  return new;
end;
$$;

-- New share links: start unopened, expire between now and seven days out, and
-- one account holds at most 50 at a time (expired ones are cleared first).
create or replace function private.enforce_share_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.views := 0;
  new.created_at := now();
  if new.expires_at <= now() or new.expires_at > now() + interval '7 days 5 minutes' then
    raise exception 'Share links last between a few minutes and seven days';
  end if;
  delete from public.vault_shares where user_id = new.user_id and expires_at <= now();
  if (select count(*) from public.vault_shares where user_id = new.user_id) >= 50 then
    raise exception 'Share link limit reached (50 links)';
  end if;
  return new;
end;
$$;

-- True when the user has no verified MFA factor, or has one and this session is aal2.
create or replace function private.mfa_requirement_met()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from auth.mfa_factors f
      where f.user_id = auth.uid() and f.status = 'verified'
    )
    then coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    else true
  end;
$$;

revoke all on function private.mfa_requirement_met() from public;
grant execute on function private.mfa_requirement_met() to authenticated;

-- ---------- Triggers ----------

drop trigger if exists vault_keys_set_updated_at on public.vault_keys;
create trigger vault_keys_set_updated_at
  before update on public.vault_keys
  for each row execute function private.set_updated_at();

drop trigger if exists vault_items_set_updated_at on public.vault_items;
create trigger vault_items_set_updated_at
  before update on public.vault_items
  for each row execute function private.set_updated_at();

drop trigger if exists vault_items_enforce_limit on public.vault_items;
create trigger vault_items_enforce_limit
  before insert or update of ciphertext on public.vault_items
  for each row execute function private.enforce_vault_item_limit();

drop trigger if exists vault_items_next_enforce_limit on public.vault_items_next;
create trigger vault_items_next_enforce_limit
  before insert or update of ciphertext on public.vault_items_next
  for each row execute function private.enforce_vault_next_limit();

drop trigger if exists vault_shares_rules on public.vault_shares;
create trigger vault_shares_rules
  before insert on public.vault_shares
  for each row execute function private.enforce_share_rules();

-- ---------- Privileges ----------

revoke all on table public.vault_keys, public.vault_items, public.vault_passkeys, public.vault_items_next, public.vault_shares from anon, authenticated;
grant select, insert, update, delete on table public.vault_keys, public.vault_items, public.vault_passkeys, public.vault_items_next to authenticated;
-- No update on share links: views and expiry change only through open_share().
grant select, insert, delete on table public.vault_shares to authenticated;

-- Anything created in public later (the SQL editor runs as postgres) starts
-- closed to anon as well, instead of inheriting Supabase's open default. The
-- app gives anon nothing, so no existing behaviour depends on it.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public revoke execute on functions from anon;

-- ---------- Row Level Security ----------
-- Owner-only access, plus two restrictive policies: users who enabled
-- two-factor sign-in must have an aal2 session before they can read or write
-- anything, and anonymous sign-ins (a dashboard toggle, off by default, which
-- also carry the authenticated role) are refused outright.

do $$
declare
  t text;
begin
  foreach t in array array['vault_keys', 'vault_items', 'vault_passkeys', 'vault_items_next', 'vault_shares'] loop
    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists owner_select on public.%I', t);
    execute format('create policy owner_select on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);

    execute format('drop policy if exists owner_insert on public.%I', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);

    execute format('drop policy if exists owner_update on public.%I', t);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);

    execute format('drop policy if exists owner_delete on public.%I', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);

    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using ((select private.mfa_requirement_met())) with check ((select private.mfa_requirement_met()))', t);

    execute format('drop policy if exists no_anonymous on public.%I', t);
    execute format('create policy no_anonymous on public.%I as restrictive for all to authenticated using (coalesce((auth.jwt() ->> ''is_anonymous'')::boolean, false) = false) with check (coalesce((auth.jwt() ->> ''is_anonymous'')::boolean, false) = false)', t);
  end loop;
end
$$;

-- ---------- Account deletion (called from Settings) ----------

create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  recent boolean;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  if not private.mfa_requirement_met() then
    raise exception 'Two-factor verification required';
  end if;

  -- A session alone is not enough to erase a sign-in: the token's amr claim
  -- must show an actual authentication (password, authenticator code, OAuth,
  -- email link or code) within the last fifteen minutes. The app checks the
  -- master password first, but that happens in the browser; this is the
  -- server's own guard against a stolen session or a script. The app shows
  -- this message and deletes nothing when it arrives.
  select exists (
    select 1
    from jsonb_array_elements(
      case when jsonb_typeof(claims -> 'amr') = 'array' then claims -> 'amr' else '[]'::jsonb end
    ) as entry
    where (entry ->> 'method') in ('password', 'totp', 'oauth', 'otp', 'magiclink', 'recovery', 'webauthn', 'sso/saml')
      and (entry ->> 'timestamp') ~ '^[0-9]+$'
      and to_timestamp((entry ->> 'timestamp')::bigint) > now() - interval '15 minutes'
  ) into recent;
  if not recent then
    raise exception 'Sign in again to delete your account';
  end if;

  -- Cascades to vault_keys, vault_items and vault_passkeys.
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ---------- Rotate vault key (Settings → Encryption key) ----------

-- Swaps every staged item into vault_items and installs the new keyset, all
-- in one transaction, or changes nothing. SECURITY INVOKER on purpose: every
-- statement runs as the caller, under the same Row Level Security as the app
-- (owner-only, two-factor, no anonymous), so this can only ever touch the
-- caller's own rows. It refuses unless:
--   * the keyset is still at the version the browser read (another device
--     can't have changed the master password or rotated meanwhile; the row is
--     locked for the rest of the transaction);
--   * every live item has exactly one staged copy and nothing extra;
--   * no live item changed since it was read for re-encryption.
-- Quick-unlock wrappers hold the old key, so they are removed; the staging
-- rows are cleared. Returns the new key_version.
create or replace function public.commit_vault_rotation(
  expected_key_version integer,
  new_kdf_salt text,
  new_kdf_memory_kib integer,
  new_kdf_iterations integer,
  new_kdf_parallelism integer,
  new_wrapped_key text,
  new_wrapped_key_iv text,
  new_recovery_wrapped_key text,
  new_recovery_wrapped_key_iv text
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  live_count integer;
  staged_count integer;
  matched_count integer;
  stale_count integer;
  next_version integer;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;

  perform 1
    from public.vault_keys
   where user_id = uid and key_version = expected_key_version
     for update;
  if not found then
    raise exception 'Vault changed on another device';
  end if;

  select count(*) into live_count from public.vault_items where user_id = uid;
  select count(*) into staged_count from public.vault_items_next where user_id = uid;
  select count(*), count(*) filter (where i.updated_at is distinct from n.source_updated_at)
    into matched_count, stale_count
    from public.vault_items i
    join public.vault_items_next n on n.id = i.id and n.user_id = i.user_id
   where i.user_id = uid;

  if live_count <> staged_count or staged_count <> matched_count then
    raise exception 'Rotation incomplete: % items, % re-encrypted', live_count, matched_count;
  end if;
  if stale_count > 0 then
    raise exception 'Vault changed during rotation';
  end if;

  update public.vault_items i
     set ciphertext = n.ciphertext,
         iv = n.iv,
         enc_version = n.enc_version
    from public.vault_items_next n
   where n.id = i.id and n.user_id = uid and i.user_id = uid;

  update public.vault_keys
     set kdf_salt = new_kdf_salt,
         kdf_memory_kib = new_kdf_memory_kib,
         kdf_iterations = new_kdf_iterations,
         kdf_parallelism = new_kdf_parallelism,
         wrapped_key = new_wrapped_key,
         wrapped_key_iv = new_wrapped_key_iv,
         recovery_wrapped_key = new_recovery_wrapped_key,
         recovery_wrapped_key_iv = new_recovery_wrapped_key_iv,
         key_version = expected_key_version + 1
   where user_id = uid and key_version = expected_key_version
  returning key_version into next_version;

  delete from public.vault_items_next where user_id = uid;
  delete from public.vault_passkeys where user_id = uid;

  return next_version;
end;
$$;

revoke all on function public.commit_vault_rotation(integer, text, integer, integer, integer, text, text, text, text) from public, anon;
grant execute on function public.commit_vault_rotation(integer, text, integer, integer, integer, text, text, text, text) to authenticated;

-- ---------- Share links (opened by anyone holding the link) ----------

-- These two are the only things the anon role may do in this database. Both
-- are SECURITY DEFINER and take one share id, which is a random UUID that
-- only exists in the link, so nobody can find a link by searching. Neither
-- returns who shared it or which item it came from.

-- Is the link still good, and how many views does it have left? Opens nothing.
create or replace function public.peek_share(share_id uuid)
returns table (views_left integer, expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
    select s.max_views - s.views, s.expires_at
      from public.vault_shares s
     where s.id = share_id and s.expires_at > now() and s.views < s.max_views;
end;
$$;

-- Count one view and hand over the ciphertext; the link's key (in its
-- fragment) is what opens it, in the browser. The row is deleted on its last
-- view, or as soon as anyone finds it expired.
create or replace function public.open_share(share_id uuid)
returns table (ciphertext text, iv text, views_left integer, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  link public.vault_shares%rowtype;
begin
  select * into link from public.vault_shares s where s.id = share_id for update;
  if not found then
    return;
  end if;
  if link.expires_at <= now() or link.views >= link.max_views then
    delete from public.vault_shares s where s.id = share_id;
    return;
  end if;

  if link.views + 1 >= link.max_views then
    delete from public.vault_shares s where s.id = share_id;
  else
    update public.vault_shares s set views = s.views + 1 where s.id = share_id;
  end if;

  return query select link.ciphertext, link.iv, link.max_views - link.views - 1, link.expires_at;
end;
$$;

revoke all on function public.peek_share(uuid) from public;
revoke all on function public.open_share(uuid) from public;
grant execute on function public.peek_share(uuid) to anon, authenticated;
grant execute on function public.open_share(uuid) to anon, authenticated;

-- ---------- Signed-in devices (Settings → Signed-in devices) ----------

-- The caller's own sign-in sessions, most recently active first. It reads
-- auth.sessions, so it runs as its owner, but it only ever returns rows for
-- auth.uid(), and nothing at all to a session that still owes its two-factor
-- code. plpgsql on purpose: its body is not checked against auth.sessions
-- until it runs, so a project whose auth tables differ still runs this whole
-- file; Settings then says it couldn't load the list.
create or replace function public.list_my_sessions()
returns table (
  id uuid,
  created_at timestamptz,
  last_active_at timestamptz,
  user_agent text,
  ip text,
  is_current boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if auth.uid() is null or not private.mfa_requirement_met() then
    return;
  end if;
  return query
    select s.id,
           s.created_at,
           greatest(s.created_at, s.updated_at, s.refreshed_at::timestamptz),
           s.user_agent,
           host(s.ip),
           s.id = current_session
      from auth.sessions s
     where s.user_id = auth.uid()
     order by 3 desc
     limit 50;
end;
$$;

revoke all on function public.list_my_sessions() from public, anon;
grant execute on function public.list_my_sessions() to authenticated;

-- Sign out one other device by ending its session, as Supabase's own sign-out
-- does; its refresh tokens go with it. Never the session making the call (use
-- Sign out for that), never another user's.
create or replace function public.revoke_my_session(target uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  removed integer;
begin
  if auth.uid() is null or not private.mfa_requirement_met() then
    raise exception 'Two-factor verification required';
  end if;
  if target is not distinct from current_session then
    raise exception 'Use Sign out to end this session';
  end if;
  delete from auth.sessions where id = target and user_id = auth.uid();
  get diagnostics removed = row_count;
  return removed > 0;
end;
$$;

revoke all on function public.revoke_my_session(uuid) from public, anon;
grant execute on function public.revoke_my_session(uuid) to authenticated;
