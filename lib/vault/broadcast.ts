import { STORAGE_PREFIX } from '@/lib/config'
import { toHex } from '@/lib/crypto/bytes'
import { randomBytes } from '@/lib/crypto/random'

/**
 * Cross-tab session messages.
 *
 * Locking or signing out in one tab must do the same everywhere, or a second
 * tab left open on a shared computer undoes the lock entirely.
 *
 * Only the words "lock" and "signout" travel, with a random id for the tab
 * that sent them: never a key, an item or a user id. BroadcastChannel is
 * same-origin, but there is no reason to send more.
 *
 * A tab ignores its own messages. A BroadcastChannel delivers to every other
 * channel object with the same name, and that includes the listener in the
 * sending tab, because each message here goes out on a fresh object. Before
 * the id, the tab that finished "Rotate vault key" locked itself the moment
 * it told the others to, and the new Recovery Key never reached the screen.
 * Every sender acts on its own tab directly, so nothing relies on hearing
 * itself.
 */

const CHANNEL_NAME = `${STORAGE_PREFIX}-session`

export type SessionMessage = { type: 'lock' } | { type: 'signout' }

let tabId: string | null = null

/** Made on first use, in the browser. It only tells this tab's own messages apart. */
function thisTab(): string {
  if (tabId === null) tabId = toHex(randomBytes(12))
  return tabId
}

/** The message and the tab it came from (null from a tab on an older version). */
function readMessage(value: unknown): { message: SessionMessage; from: string | null } | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as { type?: unknown; from?: unknown }
  const from = typeof record.from === 'string' ? record.from : null
  if (record.type === 'lock') return { message: { type: 'lock' }, from }
  if (record.type === 'signout') return { message: { type: 'signout' }, from }
  return null
}

function openChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(CHANNEL_NAME)
  } catch {
    return null
  }
}

/** Tell the other tabs. This tab is not told: callers act on it themselves. */
export function postSessionMessage(message: SessionMessage): void {
  const channel = openChannel()
  if (!channel) return
  try {
    channel.postMessage({ type: message.type, from: thisTab() })
  } finally {
    channel.close()
  }
}

/** Listen for messages from other tabs. Returns an unsubscribe function. */
export function subscribeSession(handler: (message: SessionMessage) => void): () => void {
  const channel = openChannel()
  if (!channel) return () => undefined

  const onMessage = (event: MessageEvent) => {
    const received = readMessage(event.data)
    if (!received || received.from === thisTab()) return
    handler(received.message)
  }
  channel.addEventListener('message', onMessage)

  return () => {
    channel.removeEventListener('message', onMessage)
    channel.close()
  }
}
