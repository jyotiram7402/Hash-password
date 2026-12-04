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

-- ---------- Privileges ----------

revoke all on table public.vault_keys, public.vault_items, public.vault_passkeys from anon, authenticated;
grant select, insert, update, delete on table public.vault_keys, public.vault_items, public.vault_passkeys to authenticated;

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
  foreach t in array array['vault_keys', 'vault_items', 'vault_passkeys'] loop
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
