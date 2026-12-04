import { toBase64 } from '@/lib/crypto/bytes'
import { KDF_DEFAULTS, recoveryVaultKeyAad, vaultKeyAad } from '@/lib/crypto/constants'
import { decryptItem, encryptItem, toNextRow } from '@/lib/crypto/items'
import {
  deriveMasterKek,
  deriveRecoveryKek,
  generateVaultKey,
  newKdfSalt,
  unwrapVaultKey,
  verifyWrappedKey,
  wrapVaultKey,
} from '@/lib/crypto/keys'
import { generateRecoveryKey } from '@/lib/crypto/recovery-key'
import type { SupabaseBrowserClient } from '@/lib/supabase/client'
import {
  clearNextItemRows,
  commitVaultRotation,
  fetchAllItemRows,
  fetchKeyset,
  insertNextItemRows,
  type NextItemInsert,
} from '@/lib/vault/api'
import { resealIdentity } from '@/lib/vault/emergency'
import { unwrapWithMasterPassword } from '@/lib/vault/master-password'
import type { ItemPayload, KeysetRow } from '@/lib/vault/types'

/**
 * Rotate the vault key: a brand-new key, every item re-encrypted under it.
 *
 * Changing the master password only re-wraps the same vault key, so anyone
 * who ever held a copy of the encrypted rows together with an old master
 * password (or the old Recovery Key) could still open them. Rotation makes
 * every such copy useless.
 *
 * The order is what makes it safe:
 *  1. Prove the master password (it shares the unlock throttle).
 *  2. Read every row from the server and decrypt it with the current key. If
 *     even one can't be read, stop: rotating would lose it for good.
 *  3. Make the new key, wrap it under the master password (new salt) and
 *     under a NEW Recovery Key, and round-trip both wraps (invariant 4).
 *  4. Re-encrypt every item under the new key; encryptItem decrypts each one
 *     again and compares before it is accepted.
 *  5. Upload the re-encrypted items to the staging table, in batches.
 *  6. commit_vault_rotation() swaps them and the keyset in, in ONE
 *     transaction, and only if nothing changed meanwhile. Until that moment
 *     the live vault is untouched; if anything fails, the staging rows are
 *     cleared and the old key keeps working. The emergency-access private
 *     key, sealed with the vault key, is re-sealed and swapped in with them,
 *     and every emergency contact this person confirmed has to be confirmed
 *     again (their copy holds the old key).
 *
 * The extractable copy of the new key exists only inside this function and is
 * never returned: the caller gets a non-extractable session key.
 */

const BATCH = 50
const UPLOAD_BATCH = 100

export type RotationPhase = 'checking' | 'reading' | 'encrypting' | 'uploading' | 'saving'

export interface RotationProgress {
  phase: RotationPhase
  done: number
  total: number
}

export interface RotationResult {
  keyset: KeysetRow
  /** Non-extractable, for the session from now on. */
  sessionKey: CryptoKey
  /** Shown once: the old Recovery Key no longer works. */
  recoveryKeyText: string
}

/** Some items couldn't be read with the current key, so rotating would lose them. */
export class RotationBlockedError extends Error {
  constructor(count: number) {
    super(
      count === 1
        ? '1 item can’t be read on this device, and rotating would make it unreadable for good. Nothing was changed.'
        : `${count} items can’t be read on this device, and rotating would make them unreadable for good. Nothing was changed.`,
    )
    this.name = 'RotationBlockedError'
  }
}

export async function rotateVaultKey(options: {
  supabase: SupabaseBrowserClient
  userId: string
  keyset: KeysetRow
  masterPassword: string
  onProgress?: (progress: RotationProgress) => void
}): Promise<RotationResult> {
  const { supabase, userId, keyset, masterPassword } = options
  const report = (phase: RotationPhase, done = 0, total = 0) =>
    options.onProgress?.({ phase, done, total })

  // 1. The master password, checked the same way as everywhere else.
  report('checking')
  const currentKey = await unwrapWithMasterPassword(keyset, userId, masterPassword)

  // 2. Every row, fresh from the server, decrypted with the current key.
  report('reading')
  const rows = await fetchAllItemRows(supabase, userId)
  const payloads: ItemPayload[] = []
  let unreadable = 0
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH)
    const opened = await Promise.all(
      batch.map((row) =>
        decryptItem(currentKey, userId, row.id, {
          ciphertext: row.ciphertext,
          iv: row.iv,
          encVersion: row.enc_version,
        }).catch(() => null),
      ),
    )
    for (const payload of opened) {
      if (payload) payloads.push(payload)
      else unreadable += 1
    }
    report('reading', Math.min(start + BATCH, rows.length), rows.length)
  }
  if (unreadable > 0) throw new RotationBlockedError(unreadable)

  // 3. The new key and both of its wraps, each proved to open again.
  const newKey = await generateVaultKey()
  const salt = newKdfSalt()
  const masterKek = await deriveMasterKek(masterPassword, salt, KDF_DEFAULTS)
  const masterAad = vaultKeyAad(userId)
  const wrapped = await wrapVaultKey(newKey, masterKek, masterAad)
  await verifyWrappedKey(wrapped, masterKek, masterAad)

  const recovery = generateRecoveryKey()
  const recoveryKek = await deriveRecoveryKek(recovery.bytes)
  const recoveryAad = recoveryVaultKeyAad(userId)
  const recoveryWrapped = await wrapVaultKey(newKey, recoveryKek, recoveryAad)
  await verifyWrappedKey(recoveryWrapped, recoveryKek, recoveryAad)

  // The copy used from here on can't be exported.
  const sessionKey = await unwrapVaultKey(wrapped.wrapped, wrapped.iv, masterKek, masterAad, false)

  // The emergency-access private key moves to the new key with everything else.
  const identity = await resealIdentity(supabase, userId, currentKey, sessionKey)

  // 4. Every item under the new key. Same ids, so the same AAD.
  const staged: NextItemInsert[] = []
  for (let start = 0; start < rows.length; start += BATCH) {
    const batchRows = rows.slice(start, start + BATCH)
    const sealed = await Promise.all(
      batchRows.map((row, index) => {
        const payload = payloads[start + index]
        if (!payload) throw new RotationBlockedError(1)
        return encryptItem(sessionKey, userId, row.id, payload).then((encrypted) =>
          toNextRow(row.id, userId, encrypted, row.updated_at),
        )
      }),
    )
    staged.push(...sealed)
    report('encrypting', Math.min(start + BATCH, rows.length), rows.length)
  }

  const newKeyset = {
    kdf_salt: toBase64(salt),
    kdf_memory_kib: KDF_DEFAULTS.memoryKiB,
    kdf_iterations: KDF_DEFAULTS.iterations,
    kdf_parallelism: KDF_DEFAULTS.parallelism,
    wrapped_key: wrapped.wrapped,
    wrapped_key_iv: wrapped.iv,
    recovery_wrapped_key: recoveryWrapped.wrapped,
    recovery_wrapped_key_iv: recoveryWrapped.iv,
  }

  let nextVersion: number
  try {
    // 5. Upload to staging, starting from empty.
    report('uploading', 0, staged.length)
    await clearNextItemRows(supabase, userId)
    for (let start = 0; start < staged.length; start += UPLOAD_BATCH) {
      await insertNextItemRows(supabase, staged.slice(start, start + UPLOAD_BATCH))
      report('uploading', Math.min(start + UPLOAD_BATCH, staged.length), staged.length)
    }

    // 6. All of it, or none of it.
    report('saving')
    nextVersion = await commitVaultRotation(supabase, keyset.key_version, newKeyset, identity)
  } catch (cause) {
    // Nothing live changed. Tidy the staging rows; failing to is harmless,
    // the next attempt starts by clearing them anyway.
    await clearNextItemRows(supabase, userId).catch(() => undefined)
    throw cause
  }

  // From here the new key is live, so nothing may throw: the new Recovery
  // Key has to reach the person, or they would be left without one. If the
  // keyset can't be read back, the one just written is rebuilt locally.
  let updated: KeysetRow | null = null
  try {
    updated = await fetchKeyset(supabase, userId)
  } catch {
    updated = null
  }
  const keysetAfter: KeysetRow =
    updated && updated.key_version === nextVersion
      ? updated
      : { ...keyset, ...newKeyset, key_version: nextVersion }

  return { keyset: keysetAfter, sessionKey, recoveryKeyText: recovery.text }
}
