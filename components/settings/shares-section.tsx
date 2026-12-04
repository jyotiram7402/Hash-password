'use client'

import { useCallback, useEffect, useState } from 'react'
import { Link as LinkIcon, Trash2 } from 'lucide-react'
import { formatRelative } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { deleteAllShares, deleteShare, fetchMyShares } from '@/lib/vault/api'
import { useVault } from '@/lib/vault/use-vault'
import type { ShareRow } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { SettingsSection } from '@/components/settings/section'

/**
 * Every share link of this account that can still be opened, and a way to
 * revoke them. The links themselves are not shown: their key was never
 * stored anywhere, so all that is known here is which item, how many opens
 * are left and when it expires.
 */

type Load = { state: 'loading' } | { state: 'ready'; rows: ShareRow[] } | { state: 'error'; message: string }

export function SharesSection() {
  const { toast } = useToast()
  const { userId, items } = useVault()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!userId) return
    try {
      setLoad({ state: 'ready', rows: await fetchMyShares(createClient(), userId) })
    } catch (cause) {
      setLoad({
        state: 'error',
        message: cause instanceof Error ? cause.message : 'Couldn’t load your share links.',
      })
    }
  }, [userId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const titleOf = (row: ShareRow) =>
    items.find((item) => item.id === row.item_id)?.data.title ?? 'A deleted item'

  const revoke = async (row: ShareRow) => {
    if (!userId) return
    setBusy(row.id)
    try {
      await deleteShare(createClient(), userId, row.id)
      toast({ message: 'Link revoked', tone: 'success' })
      await refresh()
    } catch (cause) {
      toast({ message: cause instanceof Error ? cause.message : 'Couldn’t revoke that link.', tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  const revokeAll = async () => {
    if (!userId) return
    setBusy('all')
    try {
      await deleteAllShares(createClient(), userId)
      toast({ message: 'All links revoked', tone: 'success' })
      await refresh()
    } catch (cause) {
      toast({ message: cause instanceof Error ? cause.message : 'Couldn’t revoke your links.', tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <SettingsSection
      id="shares"
      title="Shared links"
      description="Links you made with “Share by link” that can still be opened."
    >
      {load.state === 'loading' ? (
        <p className="text-sm text-ink-muted" aria-live="polite">
          Loading your links…
        </p>
      ) : load.state === 'error' ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="text-sm text-danger">
            {load.message}
          </p>
          <Button className="self-start" size="sm" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      ) : load.rows.length === 0 ? (
        <p className="text-sm text-ink-muted">
          None open. To share a login or note, open it and choose ⋯ → Share by link.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
            {load.rows.map((row) => {
              const left = row.max_views - row.views
              return (
                <li key={row.id} className="flex items-start gap-3 px-4 py-3">
                  <LinkIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{titleOf(row)}</p>
                    <p className="text-sm text-ink-muted">
                      {left === 1 ? '1 open left' : `${left} opens left`} · expires{' '}
                      {formatRelative(row.expires_at)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="quiet"
                    loading={busy === row.id}
                    disabled={busy === 'all'}
                    onClick={() => void revoke(row)}
                    aria-label={`Revoke the link for ${titleOf(row)}`}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                    Revoke
                  </Button>
                </li>
              )
            })}
          </ul>
          <Button
            className="self-start"
            onClick={() => void revokeAll()}
            loading={busy === 'all'}
            disabled={busy !== null && busy !== 'all'}
          >
            Revoke all links
          </Button>
        </div>
      )}
    </SettingsSection>
  )
}
