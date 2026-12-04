import {
  createIdentity,
  createReleaseToken,
  keyFingerprint,
  loadIdentityPrivateKey,
  openReleaseToken,
  resealIdentityPrivateKey,
  unwrapAsGrantee,
  verifiedIdentityFingerprint,
  wrapForGrantee,
} from '@/lib/crypto/emergency'
import { decryptItem } from '@/lib/crypto/items'
import type { SupabaseBrowserClient } from '@/lib/supabase/client'
import {
  VaultRequestError,
  acceptGrant,
  confirmGrant,
  fetchGrantItems,
  fetchGranteeKey,
  fetchIdentity,
  fetchReleaseToken,
  insertIdentity,
  respondToGrant,
  takeGrant,
  type RotationIdentity,
} from '@/lib/vault/api'
import { assertKeysetCurrent } from '@/lib/vault/items'
import { unwrapWithMasterPassword } from '@/lib/vault/master-password'
import { requireReprompt } from '@/lib/vault/reprompt'
import { getVaultKey } from '@/lib/vault/store'
import type { ItemPayload, KeysetRow } from '@/lib/vault/types'

/**
 * Emergency access, between the crypto layer and the database calls: the
 * same bridge role lib/vault/items.ts plays for items, so neither side
 * imports the other.
 *
 * Who holds what:
 *  - every contact has a key pair; the private half is sealed with their own
 *    vault key and only opens while their vault is unlocked;
 *  - confirming a contact wraps the grantor's vault key for that contact's
 *    public key, after the grantor has compared fingerprints with them;
 *  - the server keeps the wrapped key and decides when to hand it over (after
 *    the waiting period, unless refused), but has no key that opens it.
 */

// ------------------------------------------------- change notifications ----

// The Settings section and the banner in the app shell each load the list;
// either one changing something tells the other to load it again.
const listeners = new Set<() => void>()

export function subscribeGrants(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function grantsChanged(): void {
  listeners.forEach((listener) => listener())
}

// ------------------------------------------------------------- identity ----

const IDENTITY_UNREADABLE =
  'Your emergency key can’t be opened with the key this vault is using. Lock the vault and unlock it again, then try once more.'

async function fingerprintOf(userId: string, identity: {
  public_key: string
  private_key: string
  private_key_iv: string
}): Promise<string> {
  try {
    return await verifiedIdentityFingerprint(getVaultKey(), userId, {
      publicKey: identity.public_key,
      privateKey: identity.private_key,
      privateKeyIv: identity.private_key_iv,
    })
  } catch (cause) {
    // A wrong key shows up as an AES-GCM failure, a DOMException.
    if (cause instanceof DOMException) throw new VaultRequestError(IDENTITY_UNREADABLE)
    throw cause
  }
}

/** This person's fingerprint, checked against their own private key. Null before they have a key pair. */
export async function myFingerprint(
  supabase: SupabaseBrowserClient,
  userId: string,
): Promise<string | null> {
  const identity = await fetchIdentity(supabase, userId)
  return identity ? fingerprintOf(userId, identity) : null
}

/**
 * Make the key pair on first use, or prove the existing one still opens.
 * Accepting with a key pair that can't be opened would let the grantor
 * confirm a contact who could never use it.
 */
async function ensureIdentity(supabase: SupabaseBrowserClient, userId: string): Promise<string> {
  const existing = await fetchIdentity(supabase, userId)
  if (existing) return fingerprintOf(userId, existing)

  // Sealed with the vault key, so never with one that was rotated elsewhere.
  await assertKeysetCurrent(supabase, userId)
  const created = await createIdentity(getVaultKey(), userId)
  try {
    await insertIdentity(supabase, {
      user_id: userId,
      public_key: created.publicKey,
      private_key: created.privateKey,
      private_key_iv: created.privateKeyIv,
    })
  } catch (cause) {
    // Another tab may have made one a moment ago; use that instead.
    const again = await fetchIdentity(supabase, userId)
    if (!again) throw cause
    return fingerprintOf(userId, again)
  }
  return keyFingerprint(created.publicKey)
}

/** Contact: accept an invitation, creating the key pair first if needed. */
export async function acceptInvitation(
  supabase: SupabaseBrowserClient,
  userId: string,
  grantId: string,
): Promise<void> {
  await ensureIdentity(supabase, userId)
  await acceptGrant(supabase, grantId)
  grantsChanged()
}

/**
 * Part of "Rotate vault key": the private key, re-sealed with the new vault
 * key. Null when there is none, or it can't be opened any more; the commit
 * then deletes it, since nothing could ever open it again.
 */
export async function resealIdentity(
  supabase: SupabaseBrowserClient,
  userId: string,
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
): Promise<RotationIdentity | null> {
  const identity = await fetchIdentity(supabase, userId)
  if (!identity) return null
  try {
    const sealed = await resealIdentityPrivateKey(
      oldVaultKey,
      newVaultKey,
      userId,
      identity.private_key,
      identity.private_key_iv,
    )
    return { private_key: sealed.ciphertext, private_key_iv: sealed.iv }
  } catch {
    return null
  }
}

// -------------------------------------------------------------- grantor ----

export interface ContactKey {
  publicKey: string
  granteeId: string
  fingerprint: string
}

/** Grantor: the contact's public key and its fingerprint, to compare before confirming. */
export async function loadContactKey(
  supabase: SupabaseBrowserClient,
  grantId: string,
): Promise<ContactKey> {
  const row = await fetchGranteeKey(supabase, grantId)
  if (!row) {
    throw new VaultRequestError('That contact isn’t waiting for confirmation any more. Reload Settings.')
  }
  return {
    publicKey: row.public_key,
    granteeId: row.grantee_id,
    fingerprint: await keyFingerprint(row.public_key),
  }
}

/**
 * Grantor: wrap the vault key for exactly the public key whose fingerprint
 * was just compared, and seal the grant's release key with it (see
 * answerRequest). A re-wrap flow, so it asks for the master password and
 * holds an extractable copy of the vault key only for the length of this
 * call. The server refuses if the vault key was rotated in the meantime.
 */
export async function confirmContact(options: {
  supabase: SupabaseBrowserClient
  userId: string
  keyset: KeysetRow
  masterPassword: string
  grantId: string
  contact: ContactKey
}): Promise<void> {
  const { supabase, userId, keyset, masterPassword, grantId, contact } = options
  const vaultKey = await unwrapWithMasterPassword(keyset, userId, masterPassword, true)
  const wrapped = await wrapForGrantee(vaultKey, contact.publicKey, {
    grantId,
    grantorId: userId,
    granteeId: contact.granteeId,
  })
  const release = await createReleaseToken(vaultKey, { grantId, grantorId: userId })
  await confirmGrant(
    supabase,
    grantId,
    { ...wrapped, fingerprint: contact.fingerprint },
    release,
    keyset.key_version,
  )
  grantsChanged()
}

const RELEASE_UNREADABLE =
  'Your vault key in this tab can’t open the key for allowing access, so nothing changed. Lock your vault, unlock it again, then try once more.'

/**
 * Grantor: answer a request. Refusing (or taking access back) is always
 * free. Letting someone in before the waiting period ends is a loosening, so
 * it asks for the master password like every other one, and the server only
 * accepts it with the grant's release key, which the vault key sealed at
 * confirmation: the prompt alone lives in this browser, and a call made
 * straight to the server with a locked browser's session would skip it.
 * Resolves false when that prompt was cancelled and nothing was sent.
 */
export async function answerRequest(
  supabase: SupabaseBrowserClient,
  userId: string,
  grantId: string,
  approve: boolean,
): Promise<boolean> {
  if (!approve) {
    await respondToGrant(supabase, grantId, { approve: false })
    grantsChanged()
    return true
  }

  if (!(await requireReprompt())) return false
  const sealed = await fetchReleaseToken(supabase, grantId)
  if (!sealed) {
    throw new VaultRequestError('That request is no longer open. Reload Settings.')
  }
  let token: string
  try {
    token = await openReleaseToken(
      getVaultKey(),
      { grantId, grantorId: userId },
      sealed.sealed,
      sealed.sealed_iv,
    )
  } catch {
    throw new VaultRequestError(RELEASE_UNREADABLE)
  }
  await respondToGrant(supabase, grantId, { approve: true, token })
  grantsChanged()
  return true
}

// -------------------------------------------------------------- contact ----

export interface OpenedVault {
  email: string
  /** Decrypted and validated, sorted by title. */
  items: { id: string; data: ItemPayload }[]
  /** Rows that wouldn't decrypt. Counted, never shown. */
  failed: number
}

const DECRYPT_BATCH = 50

/**
 * Contact, once access is released: their key, unwrapped in this browser
 * with this person's private key, then every item decrypted with it. The
 * key is used here and dropped; only the decrypted items are returned.
 */
export async function openGrantorVault(
  supabase: SupabaseBrowserClient,
  userId: string,
  grantId: string,
): Promise<OpenedVault> {
  const grant = await takeGrant(supabase, grantId)
  if (!grant) {
    throw new VaultRequestError('Their vault isn’t open to you yet, or access was taken back. Reload Settings.')
  }

  const identity = await fetchIdentity(supabase, userId)
  if (!identity) {
    throw new VaultRequestError('Your emergency key is missing. Ask them to remove you and invite you again.')
  }

  let privateKey: CryptoKey
  try {
    privateKey = await loadIdentityPrivateKey(
      getVaultKey(),
      userId,
      identity.private_key,
      identity.private_key_iv,
    )
  } catch {
    throw new VaultRequestError(IDENTITY_UNREADABLE)
  }

  const ids = { grantId, grantorId: grant.grantor_id, granteeId: userId }
  let grantorKey: CryptoKey
  try {
    grantorKey = await unwrapAsGrantee(
      privateKey,
      grant.ephemeral_public_key,
      grant.wrapped_key,
      grant.wrapped_key_iv,
      ids,
    )
  } catch {
    throw new VaultRequestError(
      'The key they left for you can’t be opened with yours. Ask them to confirm you again.',
    )
  }

  const rows = await fetchGrantItems(supabase, grantId)
  const items: OpenedVault['items'] = []
  let failed = 0
  for (let start = 0; start < rows.length; start += DECRYPT_BATCH) {
    const batch = rows.slice(start, start + DECRYPT_BATCH)
    const opened = await Promise.all(
      batch.map((row) =>
        decryptItem(grantorKey, grant.grantor_id, row.id, {
          ciphertext: row.ciphertext,
          iv: row.iv,
          encVersion: row.enc_version,
        }).then(
          (data) => ({ id: row.id, data }),
          () => null,
        ),
      ),
    )
    for (const entry of opened) {
      if (entry) items.push(entry)
      else failed += 1
    }
  }

  items.sort((a, b) => a.data.title.localeCompare(b.data.title, undefined, { sensitivity: 'base' }))
  grantsChanged()
  return { email: grant.grantor_email, items, failed }
}
