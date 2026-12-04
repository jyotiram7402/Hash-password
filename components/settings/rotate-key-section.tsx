'use client'

import { useEffect, useRef, useState } from 'react'
import { Download, KeyRound, Printer } from 'lucide-react'
import { APP_NAME } from '@/lib/config'
import { siteUrl } from '@/lib/env'
import { nextTwoFrames } from '@/lib/utils'
import { WrongPasswordError } from '@/lib/crypto/keys'
import { createClient } from '@/lib/supabase/client'
import { holdAutoLock, holdLockOnHide } from '@/lib/vault/auto-lock'
import { postSessionMessage } from '@/lib/vault/broadcast'
import { buildEmergencyKit, downloadEmergencyKit } from '@/lib/vault/export'
import { RotationUnclearError, rotateVaultKey, type RotationProgress } from '@/lib/vault/rotate'
import { lock } from '@/lib/vault/store'
import { clearUnsavedRecoveryKey } from '@/lib/vault/unsaved-recovery-key'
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
 * The new Recovery Key comes first. While the rotation runs, no automatic
 * lock may interrupt it (holdAutoLock); while the key is on screen,
 * lock-on-hide is held so a print or save dialog can't throw it away. This
 * tab keeps the old key until then, which can't save anything (every write
 * checks key_version), and locks when the person presses "I've saved it" or
 * leaves the page: the next unlock opens the new key. If the vault locks
 * some other way first (the Lock button, another tab), the rotation still
 * completes, and the note written before the swap makes the vault ask for a
 * new Recovery Key after the next unlock (UnsavedRecoveryKeyBanner).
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
  const mountedRef = useRef(false)
  // Set once the rotation is done: from then on this tab holds a key that is
  // no longer live, so leaving the page locks the vault.
  const lockOnLeaveRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (lockOnLeaveRef.current) lock('manual')
    }
  }, [])

  // No automatic lock while rotating: a lock halfway would hide the new
  // Recovery Key the moment it exists.
  useEffect(() => {
    if (!busy) return
    return holdAutoLock()
  }, [busy])

  // While the new key is on screen, a print or save dialog can briefly hide
  // the tab on some platforms; an immediate lock would throw the key away.
  useEffect(() => {
    if (!created) return
    return holdLockOnHide()
  }, [created])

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
      // The new Recovery Key reaches the screen before anything else runs.
      setCreated(result.recoveryKeyText)
      setOpen(false)
      toast({ message: 'Vault key rotated', tone: 'success' })

      // Other tabs here lock and unlock with the new key; other devices are
      // signed out. Both best effort: their next sync or save refuses
      // anyway, because the key version changed.
      postSessionMessage({ type: 'lock' })
      void supabase.auth.signOut({ scope: 'others' }).catch(() => undefined)

      // Still on screen: the vault stays open on the old key until the
      // person is done with the new Recovery Key. If the page went away
      // while the rotation ran (the vault locked, or the person moved on),
      // the key can't be shown: lock now, and the vault asks for a new
      // Recovery Key after the next unlock.
      if (mountedRef.current) lockOnLeaveRef.current = true
      else lock('manual')
    } catch (cause) {
      if (cause instanceof RotationUnclearError) {
        // This tab may now hold a key that is no longer live. Lock: the next
        // unlock reads whichever keyset is on the server. A toast, because
        // the lock takes this page away.
        toast({ message: cause.message, tone: 'danger', duration: 15000 })
        lock('manual')
        return
      }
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

  // Saved: nothing is owed any more, and the old key this tab still holds is
  // put away. The next unlock opens the new one.
  const handleSaved = () => {
    if (userId) clearUnsavedRecoveryKey(userId)
    setCreated(null)
    lock('manual')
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
            <Button size="sm" variant="primary" onClick={handleSaved}>
              I’ve saved it
            </Button>
          </div>
          <p className="text-sm text-ink-muted">
            When you press “I’ve saved it”, your vault locks. Unlock it with your master password,
            which hasn’t changed. Quick unlock was removed from every device, so set it up again if
            you use it. Other devices were signed out; sign in there again when you need them. If you
            have emergency contacts, confirm them again in Settings → Emergency access.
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
              <li>
                Your other devices are signed out, and this one locks once you’ve saved the new
                Recovery Key.
              </li>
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
