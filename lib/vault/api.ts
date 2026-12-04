import type { SupabaseBrowserClient } from '@/lib/supabase/client'
import type {
  EncryptedItemRow,
  GrantItemRow,
  GrantKeyRow,
  GrantRow,
  IdentityRow,
  KeysetRow,
  OpenedShareRow,
  PasskeyRow,
  SessionRow,
  ShareRow,
  ShareStatus,
} from '@/lib/vault/types'

/**
 * Everything that talks to Supabase about vault data.
 *
 * All of it runs in the browser with the user's own session. There are no API
 * routes for vault data, so no server of ours ever sees a row — Row Level
 * Security is what keeps each account to its own rows.
 *
 * Without generated database types the client is untyped, so query results are
 * cast to the row interfaces exactly here, at the boundary, and nowhere else.
 */

const ITEM_COLUMNS = 'id, ciphertext, iv, enc_version, created_at, updated_at'
const PASSKEY_COLUMNS =
  'id, user_id, credential_id, prf_salt, wrapped_key, wrapped_key_iv, label, created_at, last_used_at'
const PAGE_SIZE = 1000

export class VaultRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VaultRequestError'
  }
}

/** Another device changed the keyset first. Never overwrite it. */
export class VaultConflictError extends Error {
  constructor() {
    super('Your vault changed on another device. Reload and try again.')
    this.name = 'VaultConflictError'
  }
}

export class SessionExpiredError extends Error {
  constructor() {
    super('Your session expired. Sign in again.')
    this.name = 'SessionExpiredError'
  }
}

interface SupabaseErrorLike {
  message?: string
  code?: string
}

const NETWORK_MESSAGE =
  'Can’t reach the vault server. Check your connection and try again. If you run this app, your free Supabase project may be paused: restore it from the Supabase dashboard.'

/** Turn a Postgrest error into something a person can act on, then throw. */
export function throwVaultError(error: SupabaseErrorLike | null, fallback: string): never {
  const code = error?.code ?? ''
  const message = (error?.message ?? '').toLowerCase()

  if (code === 'PGRST301' || message.includes('jwt') || message.includes('not authenticated')) {
    throw new SessionExpiredError()
  }
  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('load failed')
  ) {
    throw new VaultRequestError(NETWORK_MESSAGE)
  }
  // commit_vault_rotation() refusals: in every case nothing was changed.
  if (message.includes('vault changed on another device')) {
    throw new VaultConflictError()
  }
  if (message.includes('vault changed during rotation')) {
    throw new VaultRequestError(
      'Something in your vault changed on another device while it was being re-encrypted. Nothing was changed. Try again.',
    )
  }
  if (message.includes('rotation incomplete')) {
    throw new VaultRequestError(
      'Not every item was re-encrypted in time, so nothing was changed. Try again.',
    )
  }
  // Emergency access refusals, in the app's own words.
  const emergency: [string, string][] = [
    ['emergency access needs a confirmed email', 'Emergency access needs a confirmed email address on your account.'],
    ['emergency contact email is not valid', 'That doesn’t look like a valid email address.'],
    ['emergency contact cannot be yourself', 'You can’t add yourself as an emergency contact.'],
    ['emergency waiting period must be', 'Choose a waiting period of 1 to 30 days.'],
    ['emergency contact limit reached', 'You can have up to 5 emergency contacts. Remove one first.'],
    ['emergency contact already added', 'That person is already one of your emergency contacts.'],
    ['emergency key missing', 'Your emergency key isn’t set up yet. Reload Settings and try again.'],
    ['emergency invitation is no longer open', 'That invitation is no longer open. Ask them to send a new one.'],
    ['emergency contact is not waiting for confirmation', 'That contact isn’t waiting for confirmation any more. Reload Settings.'],
    ['emergency access cannot be requested yet', 'You can’t request access yet: they haven’t confirmed you, or a request is already open.'],
    ['emergency request is no longer open', 'That request is no longer open. Reload Settings.'],
    ['emergency release key does not match', 'Your vault key couldn’t confirm that, so nothing changed. Lock your vault, unlock it again, then try once more.'],
    ['emergency release key missing', 'This page is out of date. Reload it, then confirm the contact again.'],
  ]
  for (const [match, friendly] of emergency) {
    if (message.includes(match)) throw new VaultRequestError(friendly)
  }
  if (message.includes('share link limit reached')) {
    throw new VaultRequestError(
      'You have 50 share links open. Revoke some in Settings → Shared links, then try again.',
    )
  }
  if (message.includes('item limit reached')) {
    throw new VaultRequestError('This vault has reached its limit of 5000 items.')
  }
  if (message.includes('storage limit reached')) {
    throw new VaultRequestError(
      'This vault has reached its storage limit of 100 MB. Delete some items, or shorten long notes.',
    )
  }
  // A database function, table or column this version of the app uses doesn't
  // exist yet: the project was set up from an older schema.sql.
  if (
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    message.includes('could not find the function') ||
    message.includes('could not find the table')
  ) {
    throw new VaultRequestError(
      'This needs the latest database setup. In Supabase, run supabase/schema.sql again, then reload.',
    )
  }
  if (code === '42501' || message.includes('row-level security')) {
    throw new VaultRequestError(
      'The server refused that change. If two-factor sign-in is on, verify your code and try again.',
    )
  }
  throw new VaultRequestError(fallback)
}

/** Tightly scoped cast: the untyped client returns `any` for row data. */
function asRows<T>(data: unknown): T[] {
  return Array.isArray(data) ? (data as T[]) : []
}

/** Tightly scoped cast, as above, for a single row. */
function asRow<T>(data: unknown): T | null {
  return data ? (data as T) : null
}

// ---------------------------------------------------------------- keyset ----

/**
 * Just the keyset's version, for the check before every item write: a write
 * encrypted with a key that has since been rotated would be unreadable.
 * Null when there is no keyset row.
 */
export async function fetchKeyVersion(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<number | null> {
  const { data, error } = await supabase
    .from('vault_keys')
    .select('key_version')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) throwVaultError(error, 'Couldn’t check your vault settings.')
  const row = asRow<{ key_version: number }>(data)
  return row ? row.key_version : null
}

/**
 * The user's keyset, or null when they have none yet.
 *
 * A row hidden by Row Level Security comes back as empty data, NOT as an
 * error. Callers must already have confirmed the sign-in assurance level
 * before treating null as "this user has no vault".
 */
export async function fetchKeyset(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<KeysetRow | null> {
  const { data, error } = await supabase
    .from('vault_keys')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) throwVaultError(error, 'Couldn’t load your vault settings.')
  return asRow<KeysetRow>(data)
}

/**
 * The keyset as it is on the server now, for the lock screen and recovery.
 *
 * The copy those screens were handed can be out of date: a tab that was
 * already locked when another tab or device rotated the vault key, changed
 * the master password or made a new Recovery Key never read it again. The
 * old copy would open the old key, under which nothing reads any more, and
 * refuse the new Recovery Key as a typo. If the server can't be reached, the
 * copy is used as before; loading the items fails next anyway.
 */
export async function latestKeyset(
  supabase: SupabaseBrowserClient,
  userId: string,
  known: KeysetRow,
): Promise<KeysetRow> {
  let row: KeysetRow | null
  try {
    row = await fetchKeyset(supabase, userId)
  } catch {
    return known
  }
  if (!row) {
    throw new VaultRequestError(
      'Your vault’s keys are no longer on the server. It may have been reset on another device: reload the page.',
    )
  }
  return row
}

export interface NewKeyset {
  kdf_salt: string
  kdf_memory_kib: number
  kdf_iterations: number
  kdf_parallelism: number
  wrapped_key: string
  wrapped_key_iv: string
  recovery_wrapped_key: string
  recovery_wrapped_key_iv: string
}

/** Insert only — an upsert could overwrite a working keyset and lose a vault. */
export async function insertKeyset(
  supabase: SupabaseBrowserClient,
  userId: string,
  keyset: NewKeyset,
): Promise<KeysetRow> {
  const { data, error } = await supabase
    .from('vault_keys')
    .insert({ ...keyset, user_id: userId, kdf_algorithm: 'argon2id' })
    .select()
    .single()

  if (error) throwVaultError(error, 'Couldn’t create your vault. Nothing was saved.')
  const row = asRow<KeysetRow>(data)
  if (!row) throw new VaultRequestError('Couldn’t create your vault. Nothing was saved.')
  return row
}

export type KeysetPatch = Partial<NewKeyset>

/**
 * Every keyset update is guarded by the version it was read at, so two devices
 * can never silently overwrite each other's key material.
 */
export async function updateKeyset(
  supabase: SupabaseBrowserClient,
  userId: string,
  currentVersion: number,
  patch: KeysetPatch,
): Promise<KeysetRow> {
  const { data, error } = await supabase
    .from('vault_keys')
    .update({ ...patch, key_version: currentVersion + 1 })
    .eq('user_id', userId)
    .eq('key_version', currentVersion)
    .select()

  if (error) throwVaultError(error, 'Couldn’t save your new key. Nothing was changed.')
  const rows = asRows<KeysetRow>(data)
  if (rows.length === 0) throw new VaultConflictError()
  return rows[0]
}

export async function deleteKeyset(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from('vault_keys').delete().eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t remove your vault key.')
}

// ----------------------------------------------------------------- items ----

/**
 * Supabase returns at most "Max rows" per request (1000 by default; the README
 * says to leave it there), so this pages. Each request also asks for the exact
 * total, and the loop runs until that many rows are in hand — not until a page
 * comes back short. Stopping at the first short page meant that a project with
 * a lowered Max rows silently opened the vault with part of its rows, Health
 * and export worked on that part, and a backup taken then was incomplete.
 * Paging advances by what actually arrived, so no row is skipped either way.
 */
export async function fetchAllItemRows(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<EncryptedItemRow[]> {
  const all: EncryptedItemRow[] = []
  let from = 0

  for (;;) {
    const { data, error, count } = await supabase
      .from('vault_items')
      .select(ITEM_COLUMNS, { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)

    if (error) throwVaultError(error, 'Couldn’t load your items.')
    const page = asRows<EncryptedItemRow>(data)
    all.push(...page)

    const total = typeof count === 'number' ? count : null
    if (page.length === 0) break
    if (total !== null ? all.length >= total : page.length < PAGE_SIZE) break
    from += page.length
  }

  return all
}

/** A few raw rows exactly as stored, for "See what the server stores". */
export async function fetchRawSample(
  supabase: SupabaseBrowserClient,
  userId: string,
  limit = 5,
): Promise<EncryptedItemRow[]> {
  const { data, error } = await supabase
    .from('vault_items')
    .select(ITEM_COLUMNS)
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(limit)

  if (error) throwVaultError(error, 'Couldn’t read the stored rows.')
  return asRows<EncryptedItemRow>(data)
}

export async function insertItemRow(
  supabase: SupabaseBrowserClient,
  row: { id: string; user_id: string; ciphertext: string; iv: string; enc_version: number },
): Promise<EncryptedItemRow> {
  const { data, error } = await supabase.from('vault_items').insert(row).select(ITEM_COLUMNS).single()
  if (error) throwVaultError(error, 'Couldn’t save this item.')
  const saved = asRow<EncryptedItemRow>(data)
  if (!saved) throw new VaultRequestError('Couldn’t save this item.')
  return saved
}

/** Insert many at once, in batches, for import. */
export async function insertItemRows(
  supabase: SupabaseBrowserClient,
  rows: { id: string; user_id: string; ciphertext: string; iv: string; enc_version: number }[],
): Promise<void> {
  if (rows.length === 0) return
  const { error } = await supabase.from('vault_items').insert(rows)
  if (error) throwVaultError(error, 'Couldn’t save some of these items.')
}

/** `row` comes from `toUpdateRow`, the one function that picks these fields. */
export async function updateItemRow(
  supabase: SupabaseBrowserClient,
  userId: string,
  id: string,
  row: { ciphertext: string; iv: string; enc_version: number },
): Promise<EncryptedItemRow> {
  const { data, error } = await supabase
    .from('vault_items')
    .update(row)
    .eq('id', id)
    .eq('user_id', userId)
    .select(ITEM_COLUMNS)
    .single()

  if (error) throwVaultError(error, 'Couldn’t save your changes.')
  const saved = asRow<EncryptedItemRow>(data)
  if (!saved) throw new VaultRequestError('Couldn’t save your changes.')
  return saved
}

export async function deleteItemRow(
  supabase: SupabaseBrowserClient,
  userId: string,
  id: string,
): Promise<void> {
  const { error } = await supabase.from('vault_items').delete().eq('id', id).eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t delete this item.')
}

/** Deletes always carry a filter, so a mistake can never clear the table. */
export async function deleteAllItemRows(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from('vault_items').delete().eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t delete your items.')
}

// -------------------------------------------------------------- passkeys ----

export async function fetchPasskeys(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<PasskeyRow[]> {
  const { data, error } = await supabase
    .from('vault_passkeys')
    .select(PASSKEY_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: true })

  if (error) throwVaultError(error, 'Couldn’t load your quick-unlock devices.')
  return asRows<PasskeyRow>(data)
}

export async function insertPasskey(
  supabase: SupabaseBrowserClient,
  row: {
    user_id: string
    credential_id: string
    prf_salt: string
    wrapped_key: string
    wrapped_key_iv: string
    label: string
  },
): Promise<PasskeyRow> {
  const { data, error } = await supabase
    .from('vault_passkeys')
    .insert(row)
    .select(PASSKEY_COLUMNS)
    .single()

  if (error) throwVaultError(error, 'Couldn’t set up quick unlock on this device.')
  const saved = asRow<PasskeyRow>(data)
  if (!saved) throw new VaultRequestError('Couldn’t set up quick unlock on this device.')
  return saved
}

export async function touchPasskey(
  supabase: SupabaseBrowserClient,
  userId: string,
  id: string,
): Promise<void> {
  // Best effort: failing to record "last used" must never block an unlock.
  await supabase
    .from('vault_passkeys')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
}

export async function deletePasskey(
  supabase: SupabaseBrowserClient,
  userId: string,
  id: string,
): Promise<void> {
  const { error } = await supabase.from('vault_passkeys').delete().eq('id', id).eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t remove that device.')
}

export async function deleteAllPasskeys(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from('vault_passkeys').delete().eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t remove your quick-unlock devices.')
}

// -------------------------------------------------------------- rotation ----

/** A staged, re-encrypted item: built only by `toNextRow` in lib/crypto/items.ts. */
export interface NextItemInsert {
  id: string
  user_id: string
  attempt_id: string
  ciphertext: string
  iv: string
  enc_version: number
  source_updated_at: string
}

/**
 * Clear rotation staging rows. Without an attempt id, every row of this
 * account: how each new attempt starts, so nothing an interrupted one left
 * can get in its way (one still running elsewhere then fails at its commit,
 * which takes only its own rows). With one, only that attempt's rows: how a
 * failed attempt tidies up without touching a newer one.
 */
export async function clearNextItemRows(
  supabase: SupabaseBrowserClient,
  userId: string,
  attemptId?: string,
): Promise<void> {
  const mine = supabase.from('vault_items_next').delete().eq('user_id', userId)
  const { error } = await (attemptId ? mine.eq('attempt_id', attemptId) : mine)
  if (error) throwVaultError(error, 'Couldn’t prepare the re-encryption.')
}

export async function insertNextItemRows(
  supabase: SupabaseBrowserClient,
  rows: readonly NextItemInsert[],
): Promise<void> {
  if (rows.length === 0) return
  const { error } = await supabase.from('vault_items_next').insert([...rows])
  // A copy of the same item is already staged, or staging passed the item
  // limit, which one attempt alone never reaches (it stages one row per live
  // item, and starts from empty): another tab or device started rotating
  // meanwhile. Only one of them can finish.
  if (
    error?.code === '23505' ||
    (error?.message ?? '').toLowerCase().includes('item limit reached')
  ) {
    throw new VaultRequestError(
      'Your vault key is being rotated in another tab or on another device as well, so this one stopped. Nothing was changed. Let the other one finish, or try again in a few minutes.',
    )
  }
  if (error) throwVaultError(error, 'Couldn’t upload the re-encrypted items.')
}

export interface RotationKeyset {
  kdf_salt: string
  kdf_memory_kib: number
  kdf_iterations: number
  kdf_parallelism: number
  wrapped_key: string
  wrapped_key_iv: string
  recovery_wrapped_key: string
  recovery_wrapped_key_iv: string
}

/** The emergency-access private key, re-sealed under the new vault key. */
export interface RotationIdentity {
  private_key: string
  private_key_iv: string
}

/**
 * Swap this attempt's staged items and the new keyset in, in one transaction.
 * Returns the new key_version.
 */
export async function commitVaultRotation(
  supabase: SupabaseBrowserClient,
  expectedKeyVersion: number,
  attemptId: string,
  keyset: RotationKeyset,
  identity: RotationIdentity | null = null,
): Promise<number> {
  const { data, error } = await supabase.rpc('commit_vault_rotation', {
    expected_key_version: expectedKeyVersion,
    rotation_attempt: attemptId,
    new_kdf_salt: keyset.kdf_salt,
    new_kdf_memory_kib: keyset.kdf_memory_kib,
    new_kdf_iterations: keyset.kdf_iterations,
    new_kdf_parallelism: keyset.kdf_parallelism,
    new_wrapped_key: keyset.wrapped_key,
    new_wrapped_key_iv: keyset.wrapped_key_iv,
    new_recovery_wrapped_key: keyset.recovery_wrapped_key,
    new_recovery_wrapped_key_iv: keyset.recovery_wrapped_key_iv,
    new_identity_private_key: identity?.private_key ?? null,
    new_identity_private_key_iv: identity?.private_key_iv ?? null,
  })
  if (error) throwVaultError(error, 'Couldn’t save the new key. Nothing was changed.')
  if (typeof data !== 'number') {
    throw new VaultRequestError('The server didn’t confirm the new key. Reload before doing anything else.')
  }
  return data
}

// ------------------------------------------------------- emergency access ----

export async function fetchIdentity(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<IdentityRow | null> {
  const { data, error } = await supabase
    .from('vault_identities')
    .select('user_id, public_key, private_key, private_key_iv, created_at')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throwVaultError(error, 'Couldn’t load your emergency key.')
  return asRow<IdentityRow>(data)
}

export async function insertIdentity(
  supabase: SupabaseBrowserClient,
  row: { user_id: string; public_key: string; private_key: string; private_key_iv: string },
): Promise<void> {
  const { error } = await supabase.from('vault_identities').insert(row)
  if (error) throwVaultError(error, 'Couldn’t save your emergency key.')
}

export async function fetchGrants(supabase: SupabaseBrowserClient): Promise<GrantRow[]> {
  const { data, error } = await supabase.rpc('ea_list')
  if (error) throwVaultError(error, 'Couldn’t load emergency access.')
  return asRows<GrantRow>(data)
}

export async function inviteContact(
  supabase: SupabaseBrowserClient,
  email: string,
  days: number,
): Promise<void> {
  const { error } = await supabase.rpc('ea_invite', { contact_email: email, days })
  if (error) throwVaultError(error, 'Couldn’t add that contact.')
}

async function grantCall(
  supabase: SupabaseBrowserClient,
  fn: string,
  args: Record<string, unknown>,
  fallback: string,
): Promise<void> {
  const { error } = await supabase.rpc(fn, args)
  if (error) throwVaultError(error, fallback)
}

export const acceptGrant = (supabase: SupabaseBrowserClient, grantId: string) =>
  grantCall(supabase, 'ea_accept', { grant_id: grantId }, 'Couldn’t accept that invitation.')

export const removeGrant = (supabase: SupabaseBrowserClient, grantId: string) =>
  grantCall(supabase, 'ea_remove', { grant_id: grantId }, 'Couldn’t remove that.')

export const requestGrant = (supabase: SupabaseBrowserClient, grantId: string) =>
  grantCall(supabase, 'ea_request', { grant_id: grantId }, 'Couldn’t send the request.')

/** Refusing needs nothing more; allowing needs the release key, opened (`token`, hex). */
export const respondToGrant = (
  supabase: SupabaseBrowserClient,
  grantId: string,
  answer: { approve: false } | { approve: true; token: string },
) =>
  grantCall(
    supabase,
    'ea_respond',
    answer.approve
      ? { grant_id: grantId, approve: true, token: answer.token }
      : { grant_id: grantId, approve: false },
    'Couldn’t answer that request.',
  )

/** For the grantor, while a request waits: the release key, still sealed with their vault key. */
export async function fetchReleaseToken(
  supabase: SupabaseBrowserClient,
  grantId: string,
): Promise<{ sealed: string; sealed_iv: string } | null> {
  const { data, error } = await supabase.rpc('ea_release_token', { grant_id: grantId })
  if (error) throwVaultError(error, 'Couldn’t answer that request.')
  return asRows<{ sealed: string; sealed_iv: string }>(data)[0] ?? null
}

/** Refused when the vault key moved past `keyVersion`: the wrap would open nothing. */
export const confirmGrant = (
  supabase: SupabaseBrowserClient,
  grantId: string,
  wrapped: { wrapped: string; iv: string; ephemeralPublicKey: string; fingerprint: string },
  release: { hash: string; sealed: string; iv: string },
  keyVersion: number,
) =>
  grantCall(
    supabase,
    'ea_confirm',
    {
      grant_id: grantId,
      wrapped: wrapped.wrapped,
      wrapped_iv: wrapped.iv,
      ephemeral: wrapped.ephemeralPublicKey,
      fingerprint: wrapped.fingerprint,
      expected_key_version: keyVersion,
      token_hash: release.hash,
      sealed_token: release.sealed,
      sealed_token_iv: release.iv,
    },
    'Couldn’t confirm that contact.',
  )

/** For the grantor: the contact's public key, while they wait to be confirmed. */
export async function fetchGranteeKey(
  supabase: SupabaseBrowserClient,
  grantId: string,
): Promise<{ public_key: string; grantee_id: string } | null> {
  const { data, error } = await supabase.rpc('ea_grantee_key', { grant_id: grantId })
  if (error) throwVaultError(error, 'Couldn’t load that contact’s key.')
  return asRows<{ public_key: string; grantee_id: string }>(data)[0] ?? null
}

/** For the contact: the wrapped key, only once access is released. */
export async function takeGrant(
  supabase: SupabaseBrowserClient,
  grantId: string,
): Promise<GrantKeyRow | null> {
  const { data, error } = await supabase.rpc('ea_take', { grant_id: grantId })
  if (error) throwVaultError(error, 'Couldn’t open emergency access.')
  return asRows<GrantKeyRow>(data)[0] ?? null
}

/** For the contact, after release: the grantor's items, still ciphertext, in pages. */
export async function fetchGrantItems(
  supabase: SupabaseBrowserClient,
  grantId: string,
): Promise<GrantItemRow[]> {
  const all: GrantItemRow[] = []
  let from = 0
  for (;;) {
    const { data, error } = await supabase
      .rpc('ea_items', { grant_id: grantId })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throwVaultError(error, 'Couldn’t load their items.')
    const page = asRows<GrantItemRow>(data)
    if (page.length === 0) break
    all.push(...page)
    from += page.length
  }
  return all
}

/**
 * Part of Reset vault: the old key pair and every grant tied to the old key
 * go. A project still on an older schema.sql has no emergency access to
 * reset, so a missing function is not an error here.
 */
export async function resetMyEmergencyAccess(supabase: SupabaseBrowserClient): Promise<void> {
  const { error } = await supabase.rpc('ea_reset_mine')
  if (!error) return
  if (error.code === 'PGRST202' || (error.message ?? '').toLowerCase().includes('could not find the function')) {
    return
  }
  throwVaultError(error, 'Couldn’t reset emergency access.')
}

// ----------------------------------------------------------- share links ----

const SHARE_COLUMNS = 'id, item_id, max_views, views, expires_at, created_at'

export interface ShareInsert {
  id: string
  user_id: string
  item_id: string
  ciphertext: string
  iv: string
  max_views: number
  expires_at: string
}

export async function insertShare(supabase: SupabaseBrowserClient, row: ShareInsert): Promise<void> {
  const { error } = await supabase.from('vault_shares').insert(row)
  if (error) throwVaultError(error, 'Couldn’t create the link.')
}

/** The owner's links that can still be opened, newest first. */
export async function fetchMyShares(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<ShareRow[]> {
  const { data, error } = await supabase
    .from('vault_shares')
    .select(SHARE_COLUMNS)
    .eq('user_id', userId)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throwVaultError(error, 'Couldn’t load your share links.')
  return asRows<ShareRow>(data).filter((row) => row.views < row.max_views)
}

export async function deleteShare(
  supabase: SupabaseBrowserClient,
  userId: string,
  id: string,
): Promise<void> {
  const { error } = await supabase.from('vault_shares').delete().eq('id', id).eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t revoke that link.')
}

export async function deleteAllShares(supabase: SupabaseBrowserClient, userId: string): Promise<void> {
  const { error } = await supabase.from('vault_shares').delete().eq('user_id', userId)
  if (error) throwVaultError(error, 'Couldn’t revoke your links.')
}

/** For whoever holds a link, signed in or not: is it still good? Opens nothing. */
export async function peekShare(
  supabase: SupabaseBrowserClient,
  shareId: string,
): Promise<ShareStatus | null> {
  const { data, error } = await supabase.rpc('peek_share', { share_id: shareId })
  if (error) throwVaultError(error, 'Couldn’t check that link.')
  return asRows<ShareStatus>(data)[0] ?? null
}

/** Count one view and fetch the ciphertext. Null when the link has run out. */
export async function openShareRow(
  supabase: SupabaseBrowserClient,
  shareId: string,
): Promise<OpenedShareRow | null> {
  const { data, error } = await supabase.rpc('open_share', { share_id: shareId })
  if (error) throwVaultError(error, 'Couldn’t open that link.')
  return asRows<OpenedShareRow>(data)[0] ?? null
}

// -------------------------------------------------------------- sessions ----

/** Where this account is signed in, most recently active first. */
export async function fetchMySessions(supabase: SupabaseBrowserClient): Promise<SessionRow[]> {
  const { data, error } = await supabase.rpc('list_my_sessions')
  if (error) throwVaultError(error, 'Couldn’t load your signed-in devices.')
  return asRows<SessionRow>(data)
}

/** Sign out one other device. Resolves false when it had already gone. */
export async function revokeMySession(
  supabase: SupabaseBrowserClient,
  sessionId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc('revoke_my_session', { target: sessionId })
  if (error) throwVaultError(error, 'Couldn’t sign out that device.')
  return data === true
}
