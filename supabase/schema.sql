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
-- (id, user_id) is unique as well as id alone, so the rotation staging table
-- can point at an item AND its owner together (see vault_items_next).
create table if not exists public.vault_items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  ciphertext  text not null check (char_length(ciphertext) between 24 and 400000),
  iv          text not null check (char_length(iv) = 16),
  enc_version smallint not null default 1 check (enc_version >= 1),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint vault_items_id_user_id_key unique (id, user_id)
);
alter table public.vault_items enable row level security;
revoke all on table public.vault_items from anon, authenticated;
create index if not exists vault_items_user_updated_idx
  on public.vault_items (user_id, updated_at desc);
-- Projects created before the pair was unique. Added only when missing: the
-- staging table's foreign key depends on it, so it can't be dropped and made
-- again on every run.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.vault_items'::regclass
       and conname = 'vault_items_id_user_id_key'
  ) then
    alter table public.vault_items add constraint vault_items_id_user_id_key unique (id, user_id);
  end if;
end
$$;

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
--
-- attempt_id is a random id for one run of the rotation, which seals all its
-- rows under one new key. The commit takes only its own attempt's rows, so two
-- rotations running at once (two tabs, or a phone and a laptop) can never mix
-- items sealed under two different keys: each can only fail.
--
-- The key and the foreign key both include user_id. With the item id alone,
-- another account that knew your item ids (a former emergency contact, say)
-- could stage rows under them and block your rotation for good: foreign keys
-- are checked without Row Level Security, and your clean-up can't see their
-- rows. Now a staged row must match an item of the same owner.
--
-- Nothing updates a staged row (there is no update privilege), and created_at
-- is always the server's clock: rows over an hour old are deleted
-- (private.expire_vault_next), so the table never becomes a second store.
create table if not exists public.vault_items_next (
  id                uuid not null,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  attempt_id        uuid not null,
  ciphertext        text not null check (char_length(ciphertext) between 24 and 400000),
  iv                text not null check (char_length(iv) = 16),
  enc_version       smallint not null default 1 check (enc_version >= 1),
  source_updated_at timestamptz not null,
  created_at        timestamptz not null default now(),
  constraint vault_items_next_pkey primary key (user_id, id),
  constraint vault_items_next_item_fkey foreign key (id, user_id)
    references public.vault_items (id, user_id) on delete cascade
);
alter table public.vault_items_next enable row level security;
revoke all on table public.vault_items_next from anon, authenticated;
-- Projects created before attempt ids. Staged rows only matter for the
-- minutes a rotation takes, and rows without an attempt could never be
-- committed now, so they go; then the keys are rebuilt around user_id.
alter table public.vault_items_next add column if not exists attempt_id uuid;
delete from public.vault_items_next where attempt_id is null;
alter table public.vault_items_next alter column attempt_id set not null;
alter table public.vault_items_next drop constraint if exists vault_items_next_id_fkey;
alter table public.vault_items_next drop constraint if exists vault_items_next_item_fkey;
alter table public.vault_items_next drop constraint if exists vault_items_next_pkey;
alter table public.vault_items_next add constraint vault_items_next_pkey primary key (user_id, id);
alter table public.vault_items_next add constraint vault_items_next_item_fkey
  foreign key (id, user_id) references public.vault_items (id, user_id) on delete cascade;
create index if not exists vault_items_next_created_idx
  on public.vault_items_next (created_at);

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

-- Emergency access, part 1: each person's ECDH P-256 key pair. The public
-- half as it is; the private half sealed with the owner's own vault key.
create table if not exists public.vault_identities (
  user_id        uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  public_key     text not null check (char_length(public_key) between 80 and 400),
  private_key    text not null check (char_length(private_key) between 40 and 2000),
  private_key_iv text not null check (char_length(private_key_iv) = 16),
  created_at     timestamptz not null default now()
);
alter table public.vault_identities enable row level security;
revoke all on table public.vault_identities from anon, authenticated;

-- Emergency access, part 2: one row per trusted contact. Two people use each
-- row, so it has no table privileges and no policies at all: every read and
-- write goes through the ea_* functions below, which check who is asking.
-- wrapped_key is the grantor's vault key wrapped for the contact; the server
-- holds it but has no key that opens it. release_token is a random key the
-- grantor's browser sealed with their own vault key when confirming, and
-- release_hash its SHA-256: allowing a request early has to present the key
-- itself (ea_respond), so a signed-in session alone can't, only an unlocked
-- vault.
create table if not exists public.emergency_grants (
  id                   uuid primary key default gen_random_uuid(),
  grantor_id           uuid not null references auth.users (id) on delete cascade,
  grantor_email        text not null,
  grantee_email        text not null check (char_length(grantee_email) between 3 and 320),
  grantee_id           uuid references auth.users (id) on delete cascade,
  wait_days            integer not null check (wait_days between 1 and 30),
  status               text not null default 'invited'
                         check (status in ('invited', 'accepted', 'confirmed', 'requested', 'released')),
  wrapped_key          text check (wrapped_key is null or char_length(wrapped_key) between 40 and 200),
  wrapped_key_iv       text check (wrapped_key_iv is null or char_length(wrapped_key_iv) = 16),
  ephemeral_public_key text check (ephemeral_public_key is null or char_length(ephemeral_public_key) between 80 and 400),
  key_fingerprint      text check (key_fingerprint is null or char_length(key_fingerprint) <= 40),
  release_hash         text check (release_hash is null or release_hash ~ '^[0-9a-f]{64}$'),
  release_token        text check (release_token is null or char_length(release_token) between 40 and 200),
  release_token_iv     text check (release_token_iv is null or char_length(release_token_iv) = 16),
  requested_at         timestamptz,
  created_at           timestamptz not null default now(),
  unique (grantor_id, grantee_email)
);
alter table public.emergency_grants enable row level security;
revoke all on table public.emergency_grants from anon, authenticated;
alter table public.emergency_grants
  add column if not exists release_hash text check (release_hash is null or release_hash ~ '^[0-9a-f]{64}$');
alter table public.emergency_grants
  add column if not exists release_token text check (release_token is null or char_length(release_token) between 40 and 200);
alter table public.emergency_grants
  add column if not exists release_token_iv text check (release_token_iv is null or char_length(release_token_iv) = 16);
-- Contacts confirmed before "Allow now" needed the release key have none, and
-- nothing but the grantor's unlocked vault could make one, so they go back to
-- "accepted", to be confirmed again, as after a key rotation. From then on
-- the constraint below keeps every grant past "accepted" with its wrapped key
-- and its release key, so this finds nothing when the file runs again.
update public.emergency_grants
   set status = 'accepted',
       wrapped_key = null,
       wrapped_key_iv = null,
       ephemeral_public_key = null,
       key_fingerprint = null,
       release_hash = null,
       release_token = null,
       release_token_iv = null,
       requested_at = null
 where status in ('confirmed', 'requested', 'released')
   and (wrapped_key is null or release_hash is null or release_token is null or release_token_iv is null);
alter table public.emergency_grants drop constraint if exists emergency_grants_release_key_check;
alter table public.emergency_grants add constraint emergency_grants_release_key_check
  check (
    status in ('invited', 'accepted')
    or (wrapped_key is not null and release_hash is not null
        and release_token is not null and release_token_iv is not null)
  );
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
--
-- Sizes are octet_length, which reads a stored value's length without
-- unpacking it (char_length has to decompress every large value it measures);
-- ciphertext is base64, so the two are the same number.
--
-- The rotation swap rewrites every item in one statement, and measuring the
-- whole vault again for each row made it grow with the square of the vault:
-- a few thousand items ran past the statement timeout. commit_vault_rotation()
-- therefore checks the budget once and sets a flag for the swap statement
-- alone, local to its transaction. A client can't set it: set_config isn't
-- callable through the API, and the commit turns the flag off again straight
-- after the swap. (The flag is tijori.*, the app's first name, because an
-- extension can reserve a prefix, and Supabase ships one called Vault.)
create or replace function private.enforce_vault_item_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  used bigint;
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('tijori.rotation_swap', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if (select count(*) from public.vault_items where user_id = new.user_id) >= 5000 then
      raise exception 'Vault item limit reached (5000 items)';
    end if;
  end if;

  select coalesce(sum(octet_length(ciphertext)), 0) into used
    from public.vault_items
   where user_id = new.user_id and id <> new.id;
  if used + octet_length(new.ciphertext) > 100000000 then
    raise exception 'Vault storage limit reached (100 MB)';
  end if;

  return new;
end;
$$;

-- The same budget for the rotation staging table, which can briefly hold a
-- second copy of every item. Rows are only ever inserted, and each one gets
-- the server's clock as created_at, whatever the browser sent, so nobody can
-- date a row into the future to dodge the expiry below.
create or replace function private.enforce_vault_next_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  used bigint;
begin
  new.created_at := now();

  if (select count(*) from public.vault_items_next where user_id = new.user_id) >= 5000 then
    raise exception 'Vault item limit reached (5000 items)';
  end if;

  select coalesce(sum(octet_length(ciphertext)), 0) into used
    from public.vault_items_next
   where user_id = new.user_id;
  if used + octet_length(new.ciphertext) > 100000000 then
    raise exception 'Vault storage limit reached (100 MB)';
  end if;

  return new;
end;
$$;

-- Staged rows matter only for the minutes a rotation takes. Anything over an
-- hour old belongs to an attempt that was abandoned (a closed tab, a lost
-- connection), so every upload deletes those, for every account: otherwise
-- one account could keep a second 100 MB here for good. Definer rights,
-- because Row Level Security hides other accounts' rows; it takes no input
-- and deletes by age alone. A rotation that really took over an hour loses
-- its oldest rows, and its commit then refuses: nothing live changes.
create or replace function private.expire_vault_next()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.vault_items_next where created_at < now() - interval '1 hour';
  return null;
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
  before insert on public.vault_items_next
  for each row execute function private.enforce_vault_next_limit();

drop trigger if exists vault_items_next_expire on public.vault_items_next;
create trigger vault_items_next_expire
  after insert on public.vault_items_next
  for each statement execute function private.expire_vault_next();

drop trigger if exists vault_shares_rules on public.vault_shares;
create trigger vault_shares_rules
  before insert on public.vault_shares
  for each row execute function private.enforce_share_rules();

-- ---------- Privileges ----------

revoke all on table public.vault_keys, public.vault_items, public.vault_passkeys, public.vault_items_next, public.vault_shares from anon, authenticated;
grant select, insert, update, delete on table public.vault_keys, public.vault_items, public.vault_passkeys to authenticated;
-- No update on staged rows: the app only inserts and clears them, and with no
-- update nobody can rewrite one after the commit has counted it, or move its
-- created_at to dodge the hourly expiry.
grant select, insert, delete on table public.vault_items_next to authenticated;
-- No update on share links: views and expiry change only through open_share().
grant select, insert, delete on table public.vault_shares to authenticated;
revoke all on table public.vault_identities, public.emergency_grants from anon, authenticated;
grant select, insert, update, delete on table public.vault_identities to authenticated;
-- emergency_grants: deliberately nothing. See the ea_* functions.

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
  foreach t in array array['vault_keys', 'vault_items', 'vault_passkeys', 'vault_items_next', 'vault_shares', 'vault_identities'] loop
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
--   * every live item has exactly one staged copy from THIS attempt
--     (rotation_attempt) and nothing extra: rows another tab or device staged
--     under a different new key are never mixed in;
--   * no live item changed since it was read for re-encryption;
--   * the staged copies fit the 100 MB budget, checked once here instead of
--     row by row during the swap (see enforce_vault_item_limit);
--   * the swap rewrote every live item exactly once, and no item appeared
--     meanwhile: one left out would stay under the old key.
-- Quick-unlock wrappers hold the old key, so they are removed; the staging
-- rows are cleared, every attempt's. The emergency-access private key (sealed
-- with the vault key) is re-sealed with the new one when the browser sends it; when it
-- doesn't (an older tab, or a key that could no longer be opened), the key
-- pair is deleted, because nothing could ever open it again. Every trusted
-- contact this person had confirmed goes back to "accepted": their wrapped
-- copy holds the old key, so they need confirming again.
-- Returns the new key_version.

-- emergency_grants has no table privileges, so the invoker-rights commit
-- reaches it through this one narrow definer function.
create or replace function private.ea_after_rotation(identity_kept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  -- The release key was sealed with the old vault key too, so it goes with
  -- the wrapped key; confirming again makes a new one.
  update public.emergency_grants e
     set status = 'accepted',
         wrapped_key = null,
         wrapped_key_iv = null,
         ephemeral_public_key = null,
         key_fingerprint = null,
         release_hash = null,
         release_token = null,
         release_token_iv = null,
         requested_at = null
   where e.grantor_id = auth.uid()
     and e.status in ('confirmed', 'requested', 'released');
  if not identity_kept then
    -- Wrapped for a key pair that is gone: they accept again with a new one.
    update public.emergency_grants e
       set grantee_id = null,
           status = 'invited',
           wrapped_key = null,
           wrapped_key_iv = null,
           ephemeral_public_key = null,
           key_fingerprint = null,
           release_hash = null,
           release_token = null,
           release_token_iv = null,
           requested_at = null
     where e.grantee_id = auth.uid();
  end if;
end;
$$;

revoke all on function private.ea_after_rotation(boolean) from public;
grant execute on function private.ea_after_rotation(boolean) to authenticated;

-- Earlier versions took nine and then eleven arguments. A second signature
-- would make calls ambiguous, and the eleven-argument one, with no attempt id,
-- could still commit a mix of two attempts' rows, so both go before the new
-- one is made.
drop function if exists public.commit_vault_rotation(integer, text, integer, integer, integer, text, text, text, text);
drop function if exists public.commit_vault_rotation(integer, text, integer, integer, integer, text, text, text, text, text, text);

create or replace function public.commit_vault_rotation(
  expected_key_version integer,
  rotation_attempt uuid,
  new_kdf_salt text,
  new_kdf_memory_kib integer,
  new_kdf_iterations integer,
  new_kdf_parallelism integer,
  new_wrapped_key text,
  new_wrapped_key_iv text,
  new_recovery_wrapped_key text,
  new_recovery_wrapped_key_iv text,
  new_identity_private_key text default null,
  new_identity_private_key_iv text default null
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
  staged_bytes bigint;
  matched_count integer;
  stale_count integer;
  swapped integer;
  next_version integer;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  if rotation_attempt is null then
    raise exception 'Rotation incomplete: no attempt id';
  end if;

  perform 1
    from public.vault_keys
   where user_id = uid and key_version = expected_key_version
     for update;
  if not found then
    raise exception 'Vault changed on another device';
  end if;

  select count(*) into live_count from public.vault_items where user_id = uid;
  select count(*), coalesce(sum(octet_length(ciphertext)), 0)
    into staged_count, staged_bytes
    from public.vault_items_next
   where user_id = uid and attempt_id = rotation_attempt;
  select count(*), count(*) filter (where i.updated_at is distinct from n.source_updated_at)
    into matched_count, stale_count
    from public.vault_items i
    join public.vault_items_next n
      on n.id = i.id and n.user_id = i.user_id and n.attempt_id = rotation_attempt
   where i.user_id = uid;

  if live_count <> staged_count or staged_count <> matched_count then
    raise exception 'Rotation incomplete: % items, % re-encrypted', live_count, matched_count;
  end if;
  if stale_count > 0 then
    raise exception 'Vault changed during rotation';
  end if;
  -- After the swap every item holds its staged copy, so this is the vault's
  -- size from then on.
  if staged_bytes > 100000000 then
    raise exception 'Vault storage limit reached (100 MB)';
  end if;

  perform set_config('tijori.rotation_swap', 'on', true);
  update public.vault_items i
     set ciphertext = n.ciphertext,
         iv = n.iv,
         enc_version = n.enc_version
    from public.vault_items_next n
   where n.id = i.id and n.user_id = uid and n.attempt_id = rotation_attempt and i.user_id = uid;
  get diagnostics swapped = row_count;
  perform set_config('tijori.rotation_swap', 'off', true);

  -- Each statement here sees what was committed when it began, so an item
  -- deleted, staged row cleared or item added between the checks above and
  -- the swap shows up only now. Any of them would leave an item under the
  -- old key once the keyset changes, so the whole transaction is undone.
  if swapped <> live_count
     or (select count(*) from public.vault_items where user_id = uid) <> swapped then
    raise exception 'Vault changed during rotation';
  end if;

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

  if new_identity_private_key is not null and new_identity_private_key_iv is not null then
    update public.vault_identities
       set private_key = new_identity_private_key,
           private_key_iv = new_identity_private_key_iv
     where user_id = uid;
    perform private.ea_after_rotation(true);
  else
    delete from public.vault_identities where user_id = uid;
    perform private.ea_after_rotation(false);
  end if;

  return next_version;
end;
$$;

revoke all on function public.commit_vault_rotation(integer, uuid, text, integer, integer, integer, text, text, text, text, text, text) from public, anon;
grant execute on function public.commit_vault_rotation(integer, uuid, text, integer, integer, integer, text, text, text, text, text, text) to authenticated;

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

-- ---------- Emergency access (Settings → Emergency access) ----------
--
-- The grantor invites a contact by email and sets a waiting period. The
-- contact accepts (from their own account, with that email). The grantor
-- confirms, which wraps their vault key for the contact's public key. Later
-- the contact can request access: the grantor sees the request the next time
-- they open their vault, and can refuse or allow it at once (allowing needs
-- the release key that only their unlocked vault can open). If they do
-- nothing, the contact gets the wrapped key when the waiting period ends, and
-- can then read the grantor's vault (read-only, in their own browser).
--
-- All of it goes through these functions, each of which checks who is asking
-- and that two-factor (if set up) was passed. The server enforces the
-- waiting period; it can't open anything, because it holds no private key.

-- Only ever called from the definer functions below, so nobody else needs
-- to execute these two.
create or replace function private.ea_caller()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null
     or not private.mfa_requirement_met()
     or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Two-factor verification required';
  end if;
  return auth.uid();
end;
$$;

-- The caller's email address, from auth.users rather than the token, and
-- only once it has been confirmed. An invitation belongs to whoever really
-- owns that mailbox: with email confirmation off, anyone could otherwise
-- sign up under the address and pick it up. '' when there is none.
create or replace function private.ea_my_email()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  found_email text;
begin
  select lower(u.email) into found_email
    from auth.users u
   where u.id = auth.uid() and u.email_confirmed_at is not null;
  return coalesce(found_email, '');
end;
$$;

revoke all on function private.ea_caller() from public;
revoke all on function private.ea_my_email() from public;

-- Grantor: invite someone. At most five contacts; never yourself.
create or replace function public.ea_invite(contact_email text, days integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
  me text := private.ea_my_email();
  target text := lower(trim(coalesce(contact_email, '')));
  new_id uuid;
begin
  if me = '' then
    raise exception 'Emergency access needs a confirmed email';
  end if;
  if target !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Emergency contact email is not valid';
  end if;
  if target = me then
    raise exception 'Emergency contact cannot be yourself';
  end if;
  if days is null or days < 1 or days > 30 then
    raise exception 'Emergency waiting period must be 1 to 30 days';
  end if;
  if (select count(*) from public.emergency_grants e where e.grantor_id = uid) >= 5 then
    raise exception 'Emergency contact limit reached (5)';
  end if;
  if exists (select 1 from public.emergency_grants e where e.grantor_id = uid and e.grantee_email = target) then
    raise exception 'Emergency contact already added';
  end if;
  insert into public.emergency_grants (grantor_id, grantor_email, grantee_email, wait_days)
  values (uid, me, target, days)
  returning id into new_id;
  return new_id;
end;
$$;

-- Both sides: every grant this person is part of, without any key material.
create or replace function public.ea_list()
returns table (
  grant_id uuid,
  my_role text,
  grantor_email text,
  grantee_email text,
  status text,
  wait_days integer,
  requested_at timestamptz,
  release_at timestamptz,
  key_fingerprint text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
  me text := private.ea_my_email();
begin
  return query
    select e.id,
           case when e.grantor_id = uid then 'grantor' else 'grantee' end,
           e.grantor_email,
           e.grantee_email,
           e.status,
           e.wait_days,
           e.requested_at,
           case when e.requested_at is null then null
                else e.requested_at + make_interval(days => e.wait_days) end,
           e.key_fingerprint,
           e.created_at
      from public.emergency_grants e
     where e.grantor_id = uid
        or e.grantee_id = uid
        or (e.grantee_id is null and e.grantee_email = me)
     order by e.created_at;
end;
$$;

-- Contact: accept an invitation sent to their email. Needs their key pair.
create or replace function public.ea_accept(grant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
  me text := private.ea_my_email();
begin
  if not exists (select 1 from public.vault_identities i where i.user_id = uid) then
    raise exception 'Emergency key missing';
  end if;
  update public.emergency_grants e
     set grantee_id = uid, status = 'accepted'
   where e.id = grant_id
     and e.status = 'invited'
     and e.grantee_id is null
     and e.grantee_email = me
     and e.grantor_id <> uid;
  if not found then
    raise exception 'Emergency invitation is no longer open';
  end if;
end;
$$;

-- Either side: remove the grant entirely. For a contact who had access, the
-- only way to make sure it's gone for good is Rotate vault key.
create or replace function public.ea_remove(grant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
  me text := private.ea_my_email();
begin
  delete from public.emergency_grants e
   where e.id = grant_id
     and (e.grantor_id = uid or e.grantee_id = uid or (e.grantee_id is null and e.grantee_email = me));
end;
$$;

-- Grantor: the contact's public key, to wrap the vault key for.
create or replace function public.ea_grantee_key(grant_id uuid)
returns table (public_key text, grantee_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  return query
    select i.public_key, e.grantee_id
      from public.emergency_grants e
      join public.vault_identities i on i.user_id = e.grantee_id
     where e.id = grant_id and e.grantor_id = uid and e.status = 'accepted';
end;
$$;

-- The first version took no release key. Left in place, it would let a
-- session alone confirm a grant that "Allow now" could never be asked for
-- (and two signatures make calls ambiguous), so it goes first.
drop function if exists public.ea_confirm(uuid, text, text, text, text, integer);

-- Grantor: store the vault key wrapped for the contact, with the release key
-- (sealed with the vault key) that allowing a request early will have to
-- present, and its SHA-256. The two are only ever written together: a
-- session without the vault key could at most replace both with its own, and
-- its own wrapped key would open nothing. Refused when the vault key has been
-- rotated since the browser unwrapped it: the contact would be handed a key
-- that opens nothing. The row stays locked, so a rotation can't slip in
-- before this commits (it resets the grant after).
create or replace function public.ea_confirm(
  grant_id uuid,
  wrapped text,
  wrapped_iv text,
  ephemeral text,
  fingerprint text,
  expected_key_version integer,
  token_hash text,
  sealed_token text,
  sealed_token_iv text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  if token_hash is null or token_hash !~ '^[0-9a-f]{64}$'
     or sealed_token is null or sealed_token_iv is null then
    raise exception 'Emergency release key missing';
  end if;
  perform 1
    from public.vault_keys k
   where k.user_id = uid and k.key_version = expected_key_version
     for share;
  if not found then
    raise exception 'Vault changed on another device';
  end if;
  update public.emergency_grants e
     set wrapped_key = wrapped,
         wrapped_key_iv = wrapped_iv,
         ephemeral_public_key = ephemeral,
         key_fingerprint = fingerprint,
         release_hash = token_hash,
         release_token = sealed_token,
         release_token_iv = sealed_token_iv,
         status = 'confirmed',
         requested_at = null
   where e.id = grant_id and e.grantor_id = uid and e.status = 'accepted';
  if not found then
    raise exception 'Emergency contact is not waiting for confirmation';
  end if;
end;
$$;

-- Contact: ask for access. The waiting period starts now.
create or replace function public.ea_request(grant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  update public.emergency_grants e
     set status = 'requested', requested_at = now()
   where e.id = grant_id and e.grantee_id = uid and e.status = 'confirmed';
  if not found then
    raise exception 'Emergency access cannot be requested yet';
  end if;
end;
$$;

-- The first version allowed a request on the session alone, so anyone at a
-- locked but signed-in computer could release the vault in seconds. It goes
-- before the new one, which a call without a token would otherwise reach.
drop function if exists public.ea_respond(uuid, boolean);

-- Grantor: allow a request at once, or refuse it (and take back access that
-- was already given, from now on). Refusing is always free. Allowing skips
-- the waiting period, the one control against a contact acting early, so it
-- has to present the grant's release key (token, hex): only the grantor's
-- unlocked vault can open the sealed copy (ea_release_token), and the server
-- keeps nothing but its SHA-256.
create or replace function public.ea_respond(grant_id uuid, approve boolean, token text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  if approve then
    if token is not null and token ~ '^[0-9a-f]{64}$' then
      update public.emergency_grants e
         set status = 'released'
       where e.id = grant_id and e.grantor_id = uid and e.status = 'requested'
         and e.release_hash = encode(sha256(decode(token, 'hex')), 'hex');
      if found then
        return;
      end if;
    end if;
    if exists (
      select 1 from public.emergency_grants e
       where e.id = grant_id and e.grantor_id = uid and e.status = 'requested'
    ) then
      raise exception 'Emergency release key does not match';
    end if;
    raise exception 'Emergency request is no longer open';
  end if;

  update public.emergency_grants e
     set status = 'confirmed', requested_at = null
   where e.id = grant_id and e.grantor_id = uid and e.status in ('requested', 'released');
  if not found then
    raise exception 'Emergency request is no longer open';
  end if;
end;
$$;

-- Grantor, about to allow a request early: the release key as it was sealed
-- with their vault key. Worthless to a session without the vault key, and
-- only there while a request is waiting.
create or replace function public.ea_release_token(grant_id uuid)
returns table (sealed text, sealed_iv text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  return query
    select e.release_token, e.release_token_iv
      from public.emergency_grants e
     where e.id = grant_id and e.grantor_id = uid and e.status = 'requested'
       and e.release_token is not null and e.release_token_iv is not null;
end;
$$;

-- Contact: once allowed, or once the waiting period has passed unrefused,
-- the wrapped key and who it belongs to. Nothing before that.
create or replace function public.ea_take(grant_id uuid)
returns table (
  grantor_id uuid,
  grantor_email text,
  wrapped_key text,
  wrapped_key_iv text,
  ephemeral_public_key text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
  grant_row public.emergency_grants%rowtype;
begin
  select * into grant_row
    from public.emergency_grants e
   where e.id = grant_id and e.grantee_id = uid
     for update;
  if not found then
    return;
  end if;

  if grant_row.status = 'requested'
     and now() >= grant_row.requested_at + make_interval(days => grant_row.wait_days) then
    update public.emergency_grants e set status = 'released' where e.id = grant_id;
    grant_row.status := 'released';
  end if;
  if grant_row.status <> 'released' or grant_row.wrapped_key is null then
    return;
  end if;

  return query
    select grant_row.grantor_id, grant_row.grantor_email, grant_row.wrapped_key,
           grant_row.wrapped_key_iv, grant_row.ephemeral_public_key;
end;
$$;

-- Contact, after release: the grantor's encrypted items, still ciphertext.
create or replace function public.ea_items(grant_id uuid)
returns table (id uuid, ciphertext text, iv text, enc_version smallint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  return query
    select i.id, i.ciphertext, i.iv, i.enc_version
      from public.emergency_grants e
      join public.vault_items i on i.user_id = e.grantor_id
     where e.id = grant_id and e.grantee_id = uid and e.status = 'released'
     order by i.created_at, i.id;
end;
$$;

-- After Reset vault: this person's old key is gone, so their grants as
-- grantor are deleted, their grants as contact go back to "invited" (their
-- old key pair can't open anything wrapped for it), and their key pair is
-- deleted. Runs with the rest of the reset.
create or replace function public.ea_reset_mine()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.ea_caller();
begin
  delete from public.emergency_grants e where e.grantor_id = uid;
  update public.emergency_grants e
     set grantee_id = null,
         status = 'invited',
         wrapped_key = null,
         wrapped_key_iv = null,
         ephemeral_public_key = null,
         key_fingerprint = null,
         release_hash = null,
         release_token = null,
         release_token_iv = null,
         requested_at = null
   where e.grantee_id = uid;
  delete from public.vault_identities i where i.user_id = uid;
end;
$$;

revoke all on function public.ea_invite(text, integer) from public, anon;
revoke all on function public.ea_list() from public, anon;
revoke all on function public.ea_accept(uuid) from public, anon;
revoke all on function public.ea_remove(uuid) from public, anon;
revoke all on function public.ea_grantee_key(uuid) from public, anon;
revoke all on function public.ea_confirm(uuid, text, text, text, text, integer, text, text, text) from public, anon;
revoke all on function public.ea_request(uuid) from public, anon;
revoke all on function public.ea_respond(uuid, boolean, text) from public, anon;
revoke all on function public.ea_release_token(uuid) from public, anon;
revoke all on function public.ea_take(uuid) from public, anon;
revoke all on function public.ea_items(uuid) from public, anon;
revoke all on function public.ea_reset_mine() from public, anon;
grant execute on function public.ea_invite(text, integer) to authenticated;
grant execute on function public.ea_list() to authenticated;
grant execute on function public.ea_accept(uuid) to authenticated;
grant execute on function public.ea_remove(uuid) to authenticated;
grant execute on function public.ea_grantee_key(uuid) to authenticated;
grant execute on function public.ea_confirm(uuid, text, text, text, text, integer, text, text, text) to authenticated;
grant execute on function public.ea_request(uuid) to authenticated;
grant execute on function public.ea_respond(uuid, boolean, text) to authenticated;
grant execute on function public.ea_release_token(uuid) to authenticated;
grant execute on function public.ea_take(uuid) to authenticated;
grant execute on function public.ea_items(uuid) to authenticated;
grant execute on function public.ea_reset_mine() to authenticated;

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
