'use client'

import { useCallback, useEffect, useState } from 'react'
import { LogOut, Monitor, Smartphone } from 'lucide-react'
import { formatDate, formatRelative } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { fetchMySessions, revokeMySession } from '@/lib/vault/api'
import type { SessionRow } from '@/lib/vault/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { SettingsSection } from '@/components/settings/section'

/**
 * Every place this account is signed in, and a way to end the ones you don't
 * want.
 *
 * Signing a device out ends its session on the server, so it can't renew its
 * sign-in. Its current access token stays valid until it expires (the README
 * suggests 15 minutes), and a vault already open on that screen keeps what it
 * has already shown until it locks — it just can't load or save anything once
 * the token runs out. The copy says so rather than promising an instant cut.
 */

type Load = { state: 'loading' } | { state: 'ready'; rows: SessionRow[] } | { state: 'error'; message: string }

/** "Chrome on Windows", from a user agent, without any library. */
function describeDevice(userAgent: string | null): { label: string; mobile: boolean } {
  const ua = userAgent ?? ''
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Macintosh|Mac OS X/.test(ua)
              ? 'Mac'
              : /Linux/.test(ua)
                ? 'Linux'
                : ''
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : ''
  const label = browser && os ? `${browser} on ${os}` : browser || os || 'Unknown device'
  return { label, mobile: /iPhone|Android|Mobile/.test(ua) }
}

export function SessionsSection() {
  const { toast } = useToast()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busyId, setBusyId] = useState<string | null>(null)
  const [busyAll, setBusyAll] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const rows = await fetchMySessions(createClient())
      setLoad({ state: 'ready', rows })
    } catch (cause) {
      setLoad({
        state: 'error',
        message: cause instanceof Error ? cause.message : 'Couldn’t load your signed-in devices.',
      })
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const signOutOne = async (row: SessionRow, label: string) => {
    setBusyId(row.id)
    try {
      await revokeMySession(createClient(), row.id)
      toast({ message: `${label} signed out`, tone: 'success' })
      await refresh()
    } catch (cause) {
      toast({
        message: cause instanceof Error ? cause.message : 'Couldn’t sign out that device.',
        tone: 'danger',
      })
    } finally {
      setBusyId(null)
    }
  }

  const signOutOthers = async () => {
    setBusyAll(true)
    try {
      const { error } = await createClient().auth.signOut({ scope: 'others' })
      if (error) throw error
      toast({ message: 'Other devices signed out', tone: 'success' })
      await refresh()
    } catch {
      toast({ message: 'Couldn’t sign out your other devices. Try again.', tone: 'danger' })
    } finally {
      setBusyAll(false)
    }
  }

  const rows = load.state === 'ready' ? load.rows : []
  const others = rows.filter((row) => !row.is_current)

  return (
    <SettingsSection
      id="sessions"
      title="Signed-in devices"
      description="Everywhere your account is signed in right now. If you don’t recognise one, sign it out and change your sign-in password."
    >
      {load.state === 'loading' ? (
        <p className="text-sm text-ink-muted" aria-live="polite">
          Loading your devices…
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
      ) : (
        <div className="flex flex-col gap-4">
          <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
            {rows.map((row) => {
              const device = describeDevice(row.user_agent)
              const Icon = device.mobile ? Smartphone : Monitor
              return (
                <li key={row.id} className="flex items-start gap-3 px-4 py-3">
                  <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                      {device.label}
                      {row.is_current ? <Badge tone="ok">This device</Badge> : null}
                    </p>
                    <p className="text-sm text-ink-muted">
                      Active {formatRelative(row.last_active_at ?? row.created_at)} · Signed in{' '}
                      {formatDate(row.created_at)}
                    </p>
                    {row.ip ? <p className="text-xs text-ink-muted">Address {row.ip}</p> : null}
                  </div>
                  {row.is_current ? null : (
                    <Button
                      size="sm"
                      variant="quiet"
                      loading={busyId === row.id}
                      disabled={busyAll}
                      onClick={() => void signOutOne(row, device.label)}
                      aria-label={`Sign out ${device.label}`}
                    >
                      <LogOut aria-hidden="true" className="size-4" />
                      Sign out
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>

          <p className="text-sm text-ink-muted">
            A device you sign out can’t renew its sign-in, so it is fully out within minutes. A vault
            open on its screen keeps what it already shows until it locks, but can’t load or save
            anything more.
          </p>

          <Button
            className="self-start"
            onClick={() => void signOutOthers()}
            loading={busyAll}
            disabled={others.length === 0 || busyId !== null}
          >
            <LogOut aria-hidden="true" className="size-4" />
            Sign out other devices
          </Button>
        </div>
      )}
    </SettingsSection>
  )
}
