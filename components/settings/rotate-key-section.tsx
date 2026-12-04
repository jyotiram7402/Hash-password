'use client'

import { useEffect, useState } from 'react'
import { Download, KeyRound, Printer } from 'lucide-react'
import { APP_NAME } from '@/lib/config'
import { siteUrl } from '@/lib/env'
import { nextTwoFrames } from '@/lib/utils'
import { WrongPasswordError } from '@/lib/crypto/keys'
import { createClient } from '@/lib/supabase/client'
import { holdLockOnHide } from '@/lib/vault/auto-lock'
import { postSessionMessage } from '@/lib/vault/broadcast'
import { buildEmergencyKit, downloadEmergencyKit } from '@/lib/vault/export'
import { openVault } from '@/lib/vault/items'
import { rotateVaultKey, type RotationProgress } from '@/lib/vault/rotate'
import { isUnlocked } from '@/lib/vault/store'
import { useVault } from '@/lib/vault/use-vault'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { PasswordInput } from '@/components/ui/password-input'
import { useToast } from '@/components/ui/toast'
import { CopyButton } from '@/components/vault/copy-button'
import { SecretText } from '@/components/vault/secret-text'
import { SettingsSection } from '@/components/settings/section'

/**
 * Settings → Encryption key: re-encrypt the whole vault under a new key.
 *
 * For "I think I was compromised": a master password change leaves the vault
 * key as it was, so an old copy of the data plus an old password would still
 * open it. Rotation also issues a new Recovery Key (the old one stops
 * working), removes quick unlock everywhere (those wrappers hold the old key)
 * and signs out other devices, which can't read anything new anyway.
 *
 * Lock-on-hide is held for the whole flow: the rotation must finish, and the
 * new Recovery Key on screen must not be thrown away by a lock. If the vault
 * locks some other way meanwhile (the idle timer), the rotation still
 * completes, but the vault is not reopened: the next unlock uses the new key.
 */

const PHASE_TEXT: Record<RotationProgress['phase'], string> = {
  checking: 'Checking your master password…',
  reading: 'Reading your items…',
  encrypting: 'Re-encrypting your items…',
  uploading: 'Uploading the re-encrypted items…',
  saving: 'Switching to the new key…',
}

export function RotateKeySection() {
  const { toast } = useToast()
  const { userId, email, keyset, items } = useVault()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<RotationProgress | null>(null)
  const [created, setCreated] = useState<string | null>(null)

  // Hold off lock-on-hide while rotating and while the new key is on screen.
  useEffect(() => {
    if (!busy && !created) return
    return holdLockOnHide()
  }, [busy, created])

  const site = siteUrl()
  const kitText = created
    ? buildEmergencyKit({
        appName: APP_NAME,
        siteUrl: site,
        email: email ?? 'your account',
        recoveryKey: created,
      })
    : ''

  const cancel = () => {
    setOpen(false)
    setPassword('')
    setError(null)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!userId || !keyset) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('You’re offline. Rotating the key needs a connection the whole way through.')
      return
    }

    setBusy(true)
    setError(null)
    setProgress({ phase: 'checking', done: 0, total: 0 })
    await nextTwoFrames()

    try {
      const supabase = createClient()
      const result = await rotateVaultKey({
        supabase,
        userId,
        keyset,
        masterPassword: password,
        onProgress: setProgress,
      })
      setPassword('')

      // Reopen with the new key, unless the vault locked meanwhile.
      if (isUnlocked()) {
        await openVault({
          supabase,
          vaultKey: result.sessionKey,
          userId,
          email,
          keyset: result.keyset,
        })
      }
      // Other tabs here lock and unlock with the new key; other devices are
      // signed out. Both best effort.
      postSessionMessage({ type: 'lock' })
      try {
        await supabase.auth.signOut({ scope: 'others' })
      } catch {
        // Their next sync or save refuses anyway: the key version changed.
      }

      setCreated(result.recoveryKeyText)
      setOpen(false)
      toast({ message: 'Vault key rotated', tone: 'success' })
    } catch (cause) {
      setError(
        cause instanceof WrongPasswordError
          ? 'That master password is wrong.'
          : cause instanceof Error
            ? cause.message
            : 'Couldn’t rotate the key. Nothing was changed.',
      )
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const percent =
    progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null

  return (
    <SettingsSection
      id="rotate-key"
      title="Encryption key"
      description="Re-encrypt your whole vault with a brand-new key."
    >
      {created ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-ink">
            Done. Every item is now locked with a new key. Here is your new Recovery Key: save it
            now. It is not shown again, and your previous key no longer works.
          </p>
          <div className="rounded-panel border border-brass/50 bg-bg p-4">
            <SecretText value={created} size="lg" className="tracking-wide" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton value={created} label="Recovery Key" />
            <Button
              size="sm"
              onClick={() => {
                downloadEmergencyKit({
                  appName: APP_NAME,
                  siteUrl: site,
                  email: email ?? 'your account',
                  recoveryKey: created,
                })
                toast({ message: 'Emergency Kit downloaded', tone: 'success' })
              }}
            >
              <Download aria-hidden="true" className="size-4" />
              Download Emergency Kit
            </Button>
            <Button size="sm" onClick={() => window.print()}>
              <Printer aria-hidden="true" className="size-4" />
              Print
            </Button>
            <Button size="sm" variant="primary" onClick={() => setCreated(null)}>
              I’ve saved it
            </Button>
          </div>
          <p className="text-sm text-ink-muted">
            Quick unlock was removed from every device, so set it up again if you use it. Other
            devices were signed out; sign in there again when you need them. If you have emergency
            contacts, confirm them again in Settings → Emergency access.
          </p>
          <div className="print-only print-root">{kitText}</div>
        </div>
      ) : !open ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-muted">
            Use this if you think someone may have copied your encrypted data and learned your
            master password or Recovery Key. Changing the master password alone keeps the same key;
            rotating makes every old copy useless.
          </p>
          <Button className="self-start" onClick={() => setOpen(true)} disabled={items.length > 5000}>
            <KeyRound aria-hidden="true" className="size-4" />
            Rotate vault key
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="rounded-field border border-line bg-surface-2 px-3 py-2.5 text-sm text-ink">
            <p className="font-medium">What happens</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-muted">
              <li>
                All {items.length} {items.length === 1 ? 'item is' : 'items are'} re-encrypted with a
                new key, on this device. Your master password stays the same.
              </li>
              <li>You get a new Recovery Key. The old one stops working.</li>
              <li>Quick unlock is removed from every device.</li>
              <li>
                Emergency contacts you confirmed need confirming again, and any copy of your vault
                key they hold stops working.
              </li>
              <li>Your other devices are signed out.</li>
              <li>If anything goes wrong before the end, nothing is changed.</li>
            </ul>
          </div>

          <Field
            id="rotate-master"
            label="Master password"
            hint="Keep this page open until it finishes."
            error={error}
          >
            <PasswordInput
              id="rotate-master"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
              required
              disabled={busy}
              invalid={Boolean(error)}
              aria-describedby={error ? 'rotate-master-error' : 'rotate-master-hint'}
            />
          </Field>

          {progress ? (
            <div aria-live="polite" className="flex flex-col gap-2">
              <p className="text-sm text-ink">
                {PHASE_TEXT[progress.phase]}
                {progress.total > 0 ? ` ${progress.done} of ${progress.total}` : ''}
              </p>
              <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200"
                  style={{ width: `${percent ?? 8}%` }}
                />
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={busy}>
              Rotate vault key
            </Button>
            <Button onClick={cancel} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </SettingsSection>
  )
}
