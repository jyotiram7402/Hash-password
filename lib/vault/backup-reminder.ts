import { STORAGE_PREFIX } from '@/lib/config'

/**
 * When this device last downloaded an encrypted backup, and the reminder
 * that follows from it.
 *
 * Why it exists: the vault lives on a free Supabase project, and a free
 * project that sits paused for long enough can be removed. An encrypted
 * backup file is the only copy that survives that, so the app asks for one
 * every 30 days.
 *
 * Kept in localStorage, per device, on purpose: a timestamp is not secret, and
 * keeping it off the server means no new metadata about the account. The
 * copy says "on this device" so nobody is told they never backed up when they
 * did it from their laptop.
 */

const LAST_KEY = `${STORAGE_PREFIX}-last-backup`
const SNOOZE_KEY = `${STORAGE_PREFIX}-backup-snooze`

export const BACKUP_INTERVAL_DAYS = 30
const SNOOZE_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

function readTime(key: string): number | null {
  if (typeof window === 'undefined') return null
  try {
    const value = Number(window.localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function writeTime(key: string, value: number | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(value))
  } catch {
    // Storage blocked: the reminder simply comes back next time.
  }
}

/** Milliseconds since the epoch of the last encrypted backup on this device. */
export function lastBackupAt(): number | null {
  return readTime(LAST_KEY)
}

/** Call after an encrypted backup has been downloaded. */
export function recordBackup(): void {
  writeTime(LAST_KEY, Date.now())
  writeTime(SNOOZE_KEY, null)
  emit()
}

/** "Not now": ask again in a week. */
export function snoozeBackupReminder(): void {
  writeTime(SNOOZE_KEY, Date.now() + SNOOZE_DAYS * DAY_MS)
  emit()
}

/** True when it's time to ask. An empty vault has nothing to back up. */
export function backupReminderDue(itemCount: number): boolean {
  if (itemCount === 0) return false
  const snoozedUntil = readTime(SNOOZE_KEY)
  if (snoozedUntil !== null && Date.now() < snoozedUntil) return false
  const last = lastBackupAt()
  return last === null || Date.now() - last > BACKUP_INTERVAL_DAYS * DAY_MS
}

/** For useSyncExternalStore: a counter that changes whenever any of this does. */
export function subscribeBackup(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getBackupVersion(): number {
  return version
}

export function getServerBackupVersion(): number {
  return 0
}
