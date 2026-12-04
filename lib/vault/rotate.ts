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
import { sleep } from '@/lib/utils'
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
import { noteUnsavedRecoveryKey } from '@/lib/vault/unsaved-recovery-key'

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
 *  5. Upload the re-encrypted items to the staging table, in batches, every
 *     row marked with this attempt's random id.
 *  6. commit_vault_rotation() swaps this attempt's rows and the keyset in, in
 *     ONE transaction, and only if nothing changed meanwhile. Rows another
 *     tab or device staged under a different new key are never mixed in: two
 *     rotations at once can each fail, never combine. Until that moment the
 *     live vault is untouched; if anything fails, this attempt's staging rows
 *     are cleared and the old key keeps working. The emergency-access private
 *     key, sealed with the vault key, is re-sealed and swapped in with them,
 *     and every emergency contact this person confirmed has to be confirmed
 *     again (their copy holds the old key).
 *
 * Nothing of the new key leaves this function, the extractable copy least of
 * all: the caller gets only the new Recovery Key's text, to show once. The
 * tab keeps the old key until it locks (the settings section locks it once
 * the Recovery Key has been saved), and every item write checks key_version
 * first, so the old key can't save anything meanwhile. Reopening the vault
 * with the new key in place was tried and dropped: items already in memory
 * keep the ciphertext of their day, and "undo delete" would put old-key
 * ciphertext back.
 *
 * The new Recovery Key must never be lost. Before the swap a note goes into
 * this device's storage (lib/vault/unsaved-recovery-key.ts), so if the key
 * never reaches the screen, the vault asks for a new one after the next
 * unlock. And an error from the swap doesn't prove it failed, because the
 * answer can be lost after the database committed: the keyset is read back,
 * and only a keyset still without the new key counts as "nothing changed".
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
  /** Shown once: the old Recovery Key no longer works. */
  recoveryKeyText: string
}

/**
 * The swap's answer was lost and the keyset couldn't be read back, so it
 * isn't known whether the new key is live. Both outcomes are safe once the
 * vault is locked and unlocked again: the master password opens whichever
 * key is live (the lock screen reads the keyset afresh), and if it is the new
 * one, the vault asks for a new Recovery Key. The caller locks.
 */
export class RotationUnclearError extends Error {
  constructor() {
    super(
      'The connection dropped at the last step, so it isn’t clear whether your vault key changed. Your vault was locked to be safe: unlock it again, and if it then asks you to create a new Recovery Key, do that straight away.',
    )
    this.name = 'RotationUnclearError'
  }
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

  // Marks every row this attempt stages, so the commit takes only rows sealed
  // under this new key, never a mix with another tab's or device's attempt.
  const attemptId = crypto.randomUUID()

  // 4. Every item under the new key. Same ids, so the same AAD.
  const staged: NextItemInsert[] = []
  for (let start = 0; start < rows.length; start += BATCH) {
    const batchRows = rows.slice(start, start + BATCH)
    const sealed = await Promise.all(
      batchRows.map((row, index) => {
        const payload = payloads[start + index]
        if (!payload) throw new RotationBlockedError(1)
        return encryptItem(sessionKey, userId, row.id, payload).then((encrypted) =>
          toNextRow(row.id, userId, encrypted, row.updated_at, attemptId),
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

  // 5. Upload to staging, starting from empty: whatever an interrupted
  // attempt left is cleared first (lib/vault/api.ts → clearNextItemRows).
  try {
    report('uploading', 0, staged.length)
    await clearNextItemRows(supabase, userId)
    for (let start = 0; start < staged.length; start += UPLOAD_BATCH) {
      await insertNextItemRows(supabase, staged.slice(start, start + UPLOAD_BATCH))
      report('uploading', Math.min(start + UPLOAD_BATCH, staged.length), staged.length)
    }
  } catch (cause) {
    // Nothing live changed. Tidy this attempt's rows only, so a newer attempt
    // in another tab keeps its own; failing to is harmless, they expire.
    await clearNextItemRows(supabase, userId, attemptId).catch(() => undefined)
    throw cause
  }

  // 6. All of it, or none of it. The note goes first: from the moment the
  // swap commits, the old Recovery Key is dead and the new one exists only
  // in this tab.
  report('saving')
  await noteUnsavedRecoveryKey(userId, newKeyset.recovery_wrapped_key)
  try {
    await commitVaultRotation(supabase, keyset.key_version, attemptId, newKeyset, identity)
  } catch (cause) {
    const landed = await rotationLanded(supabase, userId, newKeyset.recovery_wrapped_key)
    if (landed === null) throw new RotationUnclearError()
    if (!landed) {
      // Nothing live changed. The note can stay: it only holds the digest
      // of a key that never reached the server, so it can't match anything.
      await clearNextItemRows(supabase, userId, attemptId).catch(() => undefined)
      throw cause
    }
    // The swap went through and only its answer was lost: carry on, so the
    // new Recovery Key reaches the screen.
  }

  return { recoveryKeyText: recovery.text }
}

/**
 * Whether the swap went through, judged by the keyset now on the server:
 * true when it holds the new Recovery Key's wrap, null when it can't be read
 * (a few tries, a second apart, for a connection that is coming back).
 */
async function rotationLanded(
  supabase: SupabaseBrowserClient,
  userId: string,
  recoveryWrap: string,
): Promise<boolean | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(1000)
    try {
      const row = await fetchKeyset(supabase, userId)
      return row !== null && row.recovery_wrapped_key === recoveryWrap
    } catch {
      // Try again.
    }
  }
  return null
}
