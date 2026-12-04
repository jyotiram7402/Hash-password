'use client'

import { useCallback, useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { formatDate, formatRelative } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { fetchGrants } from '@/lib/vault/api'
import { answerRequest, subscribeGrants } from '@/lib/vault/emergency'
import { useVault } from '@/lib/vault/use-vault'
import type { GrantRow } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'

/**
 * The one place a grantor is told that an emergency contact has asked for
 * their vault: nothing is emailed, so this shows every time the vault is
 * opened while a request is waiting, or while a contact has access. Refusing
 * is one click; allowing early asks for the master password and needs this
 * tab's vault key (answerRequest). A failure to load stays quiet here:
 * Settings → Emergency access shows it, and a project without the newest
 * schema.sql has nothing to show anyway.
 */
export function EmergencyBanner() {
  const { toast } = useToast()
  const { userId } = useVault()
  const [rows, setRows] = useState<GrantRow[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const all = await fetchGrants(createClient())
      setRows(
        all.filter(
          (row) => row.my_role === 'grantor' && (row.status === 'requested' || row.status === 'released'),
        ),
      )
    } catch {
      setRows([])
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => subscribeGrants(() => void refresh()), [refresh])

  const respond = async (row: GrantRow, approve: boolean, success: string) => {
    if (!userId) return
    setBusy(row.grant_id)
    try {
      if (await answerRequest(createClient(), userId, row.grant_id, approve)) {
        toast({ message: success, tone: 'success' })
      }
    } catch (cause) {
      toast({
        message: cause instanceof Error ? cause.message : 'Couldn’t answer that request.',
        tone: 'danger',
      })
    } finally {
      setBusy(null)
    }
  }

  if (rows.length === 0) return null
  const now = Date.now()

  return (
    <div role="alert" className="flex flex-col border-b border-danger/40 bg-surface-2">
      {rows.map((row) => {
        const open =
          row.status === 'released' || (row.release_at !== null && Date.parse(row.release_at) <= now)
        const rowBusy = busy === row.grant_id
        return (
          <div key={row.grant_id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
            <ShieldAlert aria-hidden="true" className="hidden size-5 shrink-0 text-danger sm:block" />
            <p className="min-w-0 flex-1 text-sm text-ink">
              {open ? (
                <>
                  <span className="font-medium break-all">{row.grantee_email}</span> can open your vault
                  through emergency access.{' '}
                  <span className="text-ink-muted">
                    If that isn’t what you want, take access back, then rotate your vault key in Settings
                    so a copy they kept stops opening.
                  </span>
                </>
              ) : (
                <>
                  <span className="font-medium break-all">{row.grantee_email}</span> asked{' '}
                  {formatRelative(row.requested_at)} for emergency access to your vault. They get it on{' '}
                  {formatDate(row.release_at)} unless you refuse.
                </>
              )}
            </p>
            <div className="flex shrink-0 gap-2">
              {open ? (
                <Button
                  size="sm"
                  variant="primary"
                  loading={rowBusy}
                  onClick={() => void respond(row, false, 'Access taken back')}
                >
                  Take access back
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={rowBusy}
                    onClick={() => void respond(row, false, 'Request refused')}
                  >
                    Refuse
                  </Button>
                  <Button
                    size="sm"
                    disabled={rowBusy}
                    onClick={() => void respond(row, true, 'Access allowed')}
                  >
                    Allow now
                  </Button>
                </>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
