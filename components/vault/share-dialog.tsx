'use client'

import { useEffect, useState } from 'react'
import { Link as LinkIcon } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import { sealShare, type SharePayload } from '@/lib/crypto/share'
import { createClient } from '@/lib/supabase/client'
import { insertShare } from '@/lib/vault/api'
import { requireReprompt } from '@/lib/vault/reprompt'
import { useVault } from '@/lib/vault/use-vault'
import type { VaultItem } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { CopyButton } from '@/components/vault/copy-button'

/**
 * "Share by link": seal chosen fields of one login or note under a fresh key
 * that lives only in the link, so the server stores ciphertext it can't open.
 *
 * Creating a link exposes a secret, so it asks for the master password first,
 * like revealing or copying does. The finished link is held only while this
 * dialog is open — it carries the key — and is dropped when it closes.
 */

type Expiry = '1h' | '1d' | '7d'
type Views = '1' | '3' | '10'

const EXPIRY_OPTIONS = [
  { value: '1h' as const, label: '1 hour' },
  { value: '1d' as const, label: '1 day' },
  { value: '7d' as const, label: '7 days' },
]
const EXPIRY_MS: Record<Expiry, number> = {
  '1h': 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
}
const VIEW_OPTIONS = [
  { value: '1' as const, label: 'Once' },
  { value: '3' as const, label: '3 times' },
  { value: '10' as const, label: '10 times' },
]

interface Fields {
  url: boolean
  username: boolean
  password: boolean
  notes: boolean
}

function defaultFields(item: VaultItem): Fields {
  if (item.data.type === 'note') return { url: false, username: false, password: false, notes: true }
  return { url: true, username: true, password: true, notes: false }
}

export function ShareDialog({
  open,
  item,
  onClose,
}: {
  open: boolean
  item: VaultItem
  onClose: () => void
}) {
  const { userId } = useVault()
  const [fields, setFields] = useState<Fields>(() => defaultFields(item))
  const [expiry, setExpiry] = useState<Expiry>('1d')
  const [views, setViews] = useState<Views>('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<{ url: string; expiresAt: string; views: number } | null>(null)

  // The link holds the key: never keep it once the dialog has closed.
  useEffect(() => {
    if (!open) {
      setLink(null)
      setError(null)
      setBusy(false)
      setFields(defaultFields(item))
    }
  }, [open, item])

  const data = item.data
  const available: Fields = {
    url: data.type === 'login' && Boolean(data.url),
    username: data.type === 'login' && Boolean(data.username),
    password: data.type === 'login' && Boolean(data.password),
    notes: Boolean(data.notes),
  }

  const create = async () => {
    if (!userId) return
    setError(null)

    const payload: SharePayload = { v: 1, title: data.title }
    if (data.type === 'login') {
      if (fields.url && data.url) payload.url = data.url
      if (fields.username && data.username) payload.username = data.username
      if (fields.password && data.password) payload.password = data.password
    }
    if (fields.notes && data.notes) payload.notes = data.notes
    if (!payload.url && !payload.username && !payload.password && !payload.notes) {
      setError('Choose at least one thing to share.')
      return
    }

    // A share link puts a secret in someone else's hands: same prompt as copying.
    if (!(await requireReprompt())) return

    setBusy(true)
    try {
      const id = crypto.randomUUID()
      const sealed = await sealShare(id, payload)
      const expiresAt = new Date(Date.now() + EXPIRY_MS[expiry]).toISOString()
      const maxViews = Number(views)
      await insertShare(createClient(), {
        id,
        user_id: userId,
        item_id: item.id,
        ciphertext: sealed.ciphertext,
        iv: sealed.iv,
        max_views: maxViews,
        expires_at: expiresAt,
      })
      setLink({ url: `${window.location.origin}/s/${id}#${sealed.keyText}`, expiresAt, views: maxViews })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t create the link.')
    } finally {
      setBusy(false)
    }
  }

  const toggle = (key: keyof Fields) => setFields((current) => ({ ...current, [key]: !current[key] }))

  const choices: { key: keyof Fields; label: string }[] = [
    { key: 'url', label: 'Website' },
    { key: 'username', label: 'Username' },
    { key: 'password', label: 'Password' },
    { key: 'notes', label: 'Notes' },
  ]

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={link ? 'Your link is ready' : `Share “${data.title}”`}
      description={
        link
          ? undefined
          : 'Makes a link that opens a copy of what you choose. The key is part of the link, so nobody else — including this app’s server — can read it.'
      }
      size="sm"
      footer={
        link ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void create()} loading={busy}>
              <LinkIcon aria-hidden="true" className="size-4" />
              Create link
            </Button>
          </>
        )
      }
    >
      {link ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link.url}
              aria-label="Share link"
              onFocus={(event) => event.currentTarget.select()}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              translate="no"
              className="mono secret h-11 min-w-0 flex-1 rounded-field border border-line-strong bg-bg px-3 text-sm text-ink"
            />
            <CopyButton value={link.url} label="Link" />
          </div>
          <p className="text-sm text-ink-muted">
            It opens {link.views === 1 ? 'once' : `${link.views} times`}, until{' '}
            {formatDate(link.expiresAt)}, then stops working. Revoke it any time in Settings → Shared
            links.
          </p>
          <p className="text-sm text-ink-muted">
            Anyone holding the link can open it, so send it privately — ideally through a different
            app from the one where you say what it’s for.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink">Include</legend>
            {choices
              .filter((choice) => available[choice.key])
              .map((choice) => (
                <label key={choice.key} className="flex min-h-9 items-center gap-3 pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    checked={fields[choice.key]}
                    onChange={() => toggle(choice.key)}
                    className="size-4 shrink-0 accent-[var(--primary)]"
                  />
                  <span className="text-sm text-ink">{choice.label}</span>
                </label>
              ))}
          </fieldset>

          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-ink">Stops working after</p>
            <Segmented label="Link lifetime" value={expiry} onChange={setExpiry} options={EXPIRY_OPTIONS} />
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-ink">Can be opened</p>
            <Segmented label="Number of opens" value={views} onChange={setViews} options={VIEW_OPTIONS} />
          </div>

          {error ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  )
}
