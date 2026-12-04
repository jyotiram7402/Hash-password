'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ExternalLink, Eye } from 'lucide-react'
import { APP_NAME } from '@/lib/config'
import { isSupabaseConfigured } from '@/lib/env'
import { TAP_TARGET, cn, formatDate, formatRelative } from '@/lib/utils'
import { hostOf, safeExternalUrl } from '@/lib/security/url'
import { openShare, ShareOpenError, type SharePayload } from '@/lib/crypto/share'
import { createClient } from '@/lib/supabase/client'
import { openShareRow, peekShare } from '@/lib/vault/api'
import type { ShareStatus } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/vault/copy-button'
import { SecretText } from '@/components/vault/secret-text'

/**
 * Opening a share link, for anyone, signed in or not.
 *
 * The key is the part of the address after "#": browsers never send it to a
 * server. The page checks the link is still good without opening it, and
 * only counts a view when the person presses Reveal — a mail scanner that
 * merely fetches the address can't use it up. After it opens, the key is
 * taken out of the address bar so it isn't copied or shown again.
 */

type Phase = 'checking' | 'unconfigured' | 'incomplete' | 'gone' | 'ready' | 'opening' | 'open' | 'error'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-t border-line py-3 first:border-t-0">
      <span className="text-xs font-medium tracking-wide text-ink-muted">{label}</span>
      <div className="flex min-h-9 items-center gap-2">{children}</div>
    </div>
  )
}

export function ShareView({ shareId }: { shareId: string }) {
  const [phase, setPhase] = useState<Phase>('checking')
  const [status, setStatus] = useState<ShareStatus | null>(null)
  const [payload, setPayload] = useState<SharePayload | null>(null)
  const [viewsLeft, setViewsLeft] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const keyRef = useRef('')

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setPhase('unconfigured')
      return
    }
    keyRef.current = window.location.hash.slice(1)
    if (!UUID.test(shareId)) {
      setPhase('gone')
      return
    }
    if (!keyRef.current) {
      setPhase('incomplete')
      return
    }

    let active = true
    peekShare(createClient(), shareId)
      .then((found) => {
        if (!active) return
        setStatus(found)
        setPhase(found ? 'ready' : 'gone')
      })
      .catch(() => {
        if (!active) return
        setError('Couldn’t reach the server. Check your connection and reload the page.')
        setPhase('error')
      })
    return () => {
      active = false
    }
  }, [shareId])

  const reveal = async () => {
    setPhase('opening')
    setError(null)
    try {
      const row = await openShareRow(createClient(), shareId)
      if (!row) {
        setPhase('gone')
        return
      }
      const opened = await openShare(shareId, row.ciphertext, row.iv, keyRef.current)
      keyRef.current = ''
      window.history.replaceState(null, '', window.location.pathname)
      setPayload(opened)
      setViewsLeft(row.views_left)
      setPhase('open')
    } catch (cause) {
      setError(
        cause instanceof ShareOpenError
          ? cause.message
          : 'Couldn’t open the link. Check your connection and try again.',
      )
      setPhase('error')
    }
  }

  if (phase === 'checking') {
    return <p className="text-ink-muted">Checking the link…</p>
  }

  if (phase === 'unconfigured') {
    return <p className="text-ink">This site isn’t set up to open links yet.</p>
  }

  if (phase === 'incomplete') {
    return (
      <p className="text-ink">
        This link is incomplete. Ask for it again, and copy the whole thing, including everything
        after the # sign.
      </p>
    )
  }

  if (phase === 'gone') {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-ink">This link has expired, or it has already been opened as many times as allowed.</p>
        <p className="text-sm text-ink-muted">Ask the person who sent it for a new one.</p>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div className="flex flex-col gap-3">
        <p role="alert" className="text-ink">
          {error}
        </p>
        {status ? (
          <Button className="self-start" onClick={() => void reveal()}>
            Try again
          </Button>
        ) : null}
      </div>
    )
  }

  if (phase === 'open' && payload) {
    const link = safeExternalUrl(payload.url)
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-panel border border-line bg-bg px-4">
          <Field label="Name">
            <span className="min-w-0 flex-1 break-words text-ink">{payload.title}</span>
          </Field>
          {link ? (
            <Field label="Website">
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                className={cn('inline-flex items-center gap-1 text-safe underline underline-offset-2', TAP_TARGET)}
              >
                {hostOf(payload.url)}
                <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>
            </Field>
          ) : null}
          {payload.username ? (
            <Field label="Username">
              <span className="secret min-w-0 flex-1 break-words text-ink">{payload.username}</span>
              <CopyButton value={payload.username} label="Username" plain size="sm" />
            </Field>
          ) : null}
          {payload.password ? (
            <Field label="Password">
              <span className="min-w-0 flex-1">
                <SecretText value={payload.password} />
              </span>
              <CopyButton value={payload.password} label="Password" size="sm" />
            </Field>
          ) : null}
          {payload.notes ? (
            <Field label="Notes">
              <p className="secret min-w-0 flex-1 whitespace-pre-wrap break-words text-ink">{payload.notes}</p>
            </Field>
          ) : null}
        </div>

        <p className="text-sm text-ink-muted">
          {viewsLeft === 0
            ? 'That was the last time this link opens. Save what you need now: closing this page loses it.'
            : `This link can be opened ${viewsLeft === 1 ? 'once more' : `${viewsLeft} more times`}${status ? `, until ${formatDate(status.expires_at)}` : ''}.`}
        </p>

        <p className="text-sm text-ink-muted">
          Keep your own passwords this safe: {APP_NAME} is free.{' '}
          <Link href="/" className={cn('font-medium text-safe underline underline-offset-2', TAP_TARGET)}>
            Find out more
          </Link>
        </p>
      </div>
    )
  }

  // ready / opening
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ink">
        Opening it counts as one view.{' '}
        {status
          ? status.views_left === 1
            ? 'It can only be opened once, so have somewhere ready to save it.'
            : `It can be opened ${status.views_left} more times.`
          : null}
      </p>
      {status ? (
        <p className="text-sm text-ink-muted">Expires {formatRelative(status.expires_at)}.</p>
      ) : null}
      <Button variant="primary" onClick={() => void reveal()} loading={phase === 'opening'}>
        <Eye aria-hidden="true" className="size-4" />
        Reveal
      </Button>
    </div>
  )
}
