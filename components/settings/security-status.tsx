'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { CircleAlert, CircleCheck, ShieldCheck } from 'lucide-react'
import { TAP_TARGET, cn, formatRelative } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { fetchPasskeys } from '@/lib/vault/api'
import {
  BACKUP_INTERVAL_DAYS,
  getBackupVersion,
  getServerBackupVersion,
  lastBackupAt,
  subscribeBackup,
} from '@/lib/vault/backup-reminder'
import {
  autoLockLabel,
  clipboardLabel,
  getServerSettings,
  readSettings,
  subscribeSettings,
} from '@/lib/vault/settings'
import { useVault } from '@/lib/vault/use-vault'
import { SettingsSection } from '@/components/settings/section'

/**
 * One glance at every protection and whether it is on.
 *
 * Deliberately a checklist, not a score. A number invites gaming and hides
 * which thing is actually off; a list with the off items marked tells you
 * exactly what to go and fix, and links to where you fix it.
 */

interface Check {
  label: string
  /** True when the protection is active. Ignored for optional rows. */
  ok: boolean
  value: string
  /** Where to turn it on. */
  href: string
  /** Optional protections are shown but never counted against you. */
  optional?: boolean
}

type Async<T> = { state: 'loading' } | { state: 'ready'; value: T }

export function SecurityStatus() {
  const settings = useSyncExternalStore(subscribeSettings, readSettings, getServerSettings)
  useSyncExternalStore(subscribeBackup, getBackupVersion, getServerBackupVersion)
  const lastBackup = lastBackupAt()
  const backupFresh =
    lastBackup !== null && Date.now() - lastBackup <= BACKUP_INTERVAL_DAYS * 24 * 60 * 60 * 1000
  const { userId } = useVault()
  // How many verified authenticators: 0 is off, 1 is on with no backup.
  const [twoFactor, setTwoFactor] = useState<Async<number>>({ state: 'loading' })
  const [passkeys, setPasskeys] = useState<Async<number>>({ state: 'loading' })

  useEffect(() => {
    let active = true
    const supabase = createClient()

    supabase.auth.mfa
      .listFactors()
      .then(({ data }) => {
        if (!active) return
        const count = (data?.totp ?? []).filter((factor) => factor.status === 'verified').length
        setTwoFactor({ state: 'ready', value: count })
      })
      .catch(() => {
        if (active) setTwoFactor({ state: 'ready', value: 0 })
      })

    if (userId) {
      fetchPasskeys(supabase, userId)
        .then((rows) => {
          if (active) setPasskeys({ state: 'ready', value: rows.length })
        })
        .catch(() => {
          if (active) setPasskeys({ state: 'ready', value: 0 })
        })
    }

    return () => {
      active = false
    }
  }, [userId])

  const checks: Check[] = [
    {
      label: 'Two-factor sign-in',
      ok: twoFactor.state === 'ready' && twoFactor.value > 0,
      value:
        twoFactor.state === 'loading'
          ? 'Checking…'
          : twoFactor.value > 0
            ? 'On'
            : 'Off — a stolen sign-in password would be enough to reach your encrypted data',
      href: '#two-factor',
    },
    {
      label: 'Backup authenticator',
      ok: twoFactor.state === 'ready' && twoFactor.value > 1,
      value:
        twoFactor.state === 'loading'
          ? 'Checking…'
          : twoFactor.value > 1
            ? `${twoFactor.value} authenticators`
            : twoFactor.value === 1
              ? 'None — losing your phone would lock you out of signing in (optional)'
              : 'Turn on two-factor first (optional)',
      href: '#two-factor',
      optional: true,
    },
    {
      label: 'Lock when switching away',
      ok: settings.lockOnHide,
      value: settings.lockOnHide ? 'On' : 'Off — the vault stays open in a hidden tab',
      href: '#security',
    },
    {
      label: 'Lock after inactivity',
      ok: settings.autoLockMinutes <= 15,
      value:
        settings.autoLockMinutes <= 15
          ? autoLockLabel(settings.autoLockMinutes)
          : `${autoLockLabel(settings.autoLockMinutes)} — a long window on a shared device`,
      href: '#security',
    },
    {
      label: 'Master password before reveal or copy',
      ok: settings.requireMasterToReveal,
      value: settings.requireMasterToReveal
        ? 'On'
        : 'Off — anyone at your unlocked screen can copy a password',
      href: '#security',
    },
    {
      label: 'Privacy screen',
      ok: settings.privacyScreen,
      value: settings.privacyScreen ? 'On' : 'Off — secrets stay readable when the window loses focus',
      href: '#security',
    },
    {
      label: 'Clipboard clearing',
      ok: settings.clipboardSeconds > 0,
      value:
        settings.clipboardSeconds > 0
          ? clipboardLabel(settings.clipboardSeconds)
          : 'Never — a copied password stays on the clipboard',
      href: '#security',
    },
    {
      label: 'Encrypted backup',
      ok: backupFresh,
      value:
        lastBackup === null
          ? 'Never on this device — a free database can be removed if it stays paused too long (optional)'
          : backupFresh
            ? `Last on this device ${formatRelative(lastBackup)}`
            : `Last on this device ${formatRelative(lastBackup)} — time for a fresh one (optional)`,
      href: '#data',
      optional: true,
    },
    {
      label: 'Quick unlock devices',
      ok: passkeys.state === 'ready' && passkeys.value > 0,
      value:
        passkeys.state === 'loading'
          ? 'Checking…'
          : passkeys.value === 0
            ? 'None set up (optional)'
            : `${passkeys.value} ${passkeys.value === 1 ? 'device' : 'devices'}`,
      href: '#quick-unlock',
      optional: true,
    },
  ]

  const counted = checks.filter((check) => !check.optional)
  const onCount = counted.filter((check) => check.ok).length
  const allOn = onCount === counted.length

  return (
    <SettingsSection
      title="Security status"
      description={
        allOn
          ? 'Every protection is on.'
          : `${onCount} of ${counted.length} protections on. The ones marked below are worth turning on.`
      }
    >
      <ul className="flex flex-col divide-y divide-line">
        {checks.map((check) => {
          const warn = !check.ok && !check.optional
          return (
            <li key={check.label} className="flex items-start gap-3 py-3">
              {check.ok ? (
                <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ok" />
              ) : check.optional ? (
                <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-muted" />
              ) : (
                <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warn" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">{check.label}</p>
                <p className={cn('text-sm', warn ? 'text-warn' : 'text-ink-muted')}>{check.value}</p>
              </div>
              {!check.ok ? (
                <a
                  href={check.href}
                  className={cn(
                    'shrink-0 text-sm font-medium text-safe underline underline-offset-2',
                    TAP_TARGET,
                  )}
                >
                  {check.optional ? 'Set up' : 'Turn on'}
                </a>
              ) : null}
            </li>
          )
        })}
      </ul>
    </SettingsSection>
  )
}
