import { STORAGE_PREFIX } from '@/lib/config'
import { toBase64, toBytes, utf8Encode } from '@/lib/crypto/bytes'
import type { SupabaseBrowserClient } from '@/lib/supabase/client'
import { fetchKeyset } from '@/lib/vault/api'

/**
 * "A new Recovery Key replaced the old one, and nobody confirmed saving it."
 *
 * A new Recovery Key is shown once, and the old one stops working the moment
 * the new one is saved on the server. If the vault locks, the tab closes or
 * the page goes away between those two moments, the person is left with no
 * working Recovery Key and no way of knowing it. This note is the fallback:
 * written on this device just before the new key is saved, cleared when the
 * person presses "I've saved it", and read each time the vault opens
 * (UnsavedRecoveryKeyBanner), which asks for another key while it is owed.
 *
 * Nothing secret is stored: only SHA-256 digests of the wrapped Recovery Key,
 * ciphertext the server holds anyway. The banner shows only while the key on
 * the server is one this device created and never saw confirmed, so a key
 * made on another device, or a save that never landed, never sets it off. A
 * digest that no longer matches is left alone rather than pruned: it can't
 * match again (every wrap is new ciphertext), and pruning would race with a
 * save still in flight in another tab.
 *
 * Per device and per account, in localStorage, like the backup reminder.
 */

const MAX_DIGESTS = 8

function noteKey(userId: string): string {
  return `${STORAGE_PREFIX}-unsaved-recovery-key-${userId}`
}

const listeners = new Set<(userId: string) => void>()

async function digestOf(recoveryWrap: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', utf8Encode(recoveryWrap))
  return toBase64(toBytes(hash))
}

function readDigests(userId: string): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(noteKey(userId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, MAX_DIGESTS)
  } catch {
    return []
  }
}

/**
 * Call just before saving a keyset with a new Recovery Key. Never throws: a
 * note that can't be written must not stop the save.
 */
export async function noteUnsavedRecoveryKey(userId: string, recoveryWrap: string): Promise<void> {
  try {
    const digest = await digestOf(recoveryWrap)
    const digests = [digest, ...readDigests(userId).filter((entry) => entry !== digest)]
    window.localStorage.setItem(noteKey(userId), JSON.stringify(digests.slice(0, MAX_DIGESTS)))
  } catch {
    // Storage blocked: the banner can't help on this device, nothing else changes.
  }
}

/** "I've saved it": nothing is owed any more. */
export function clearUnsavedRecoveryKey(userId: string): void {
  try {
    window.localStorage.removeItem(noteKey(userId))
  } catch {
    // Nothing to do.
  }
  listeners.forEach((listener) => listener(userId))
}

/**
 * True when the Recovery Key on the server was created on this device and
 * never confirmed as saved. Reads the keyset, so it can throw; callers treat
 * a failure as "not owed".
 */
export async function owesRecoveryKey(supabase: SupabaseBrowserClient, userId: string): Promise<boolean> {
  const digests = readDigests(userId)
  if (digests.length === 0) return false
  const keyset = await fetchKeyset(supabase, userId)
  if (!keyset) return false
  return digests.includes(await digestOf(keyset.recovery_wrapped_key))
}

/**
 * Tells the listener when the note is cleared, in this tab or another one.
 * Returns an unsubscribe function.
 */
export function subscribeUnsavedRecoveryKey(userId: string, listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined

  const inThisTab = (cleared: string) => {
    if (cleared === userId) listener()
  }
  // Another tab's removeItem arrives as a storage event with no new value;
  // clearing all site data arrives with no key at all.
  const inAnotherTab = (event: StorageEvent) => {
    if (event.key === null || (event.key === noteKey(userId) && event.newValue === null)) listener()
  }

  listeners.add(inThisTab)
  window.addEventListener('storage', inAnotherTab)
  return () => {
    listeners.delete(inThisTab)
    window.removeEventListener('storage', inAnotherTab)
  }
}
