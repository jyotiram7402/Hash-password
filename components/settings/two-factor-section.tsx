'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { requireReprompt } from '@/lib/vault/reprompt'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/ui/toast'
import { CopyButton } from '@/components/vault/copy-button'
import { SettingsSection } from '@/components/settings/section'

/**
 * Two-factor sign-in, through Supabase MFA, with room for backup authenticators.
 *
 * This also protects the ciphertext: the restrictive Row Level Security policy
 * refuses vault data to an aal1 session of an account that has 2FA on, so a
 * stolen account password alone can't even download the encrypted rows.
 *
 * With one authenticator, losing that phone means losing sign-in. Supabase
 * allows up to ten per account, and a code from any of them passes the check
 * (MfaChallenge tries each), so a second phone, a tablet or a second app is
 * the backup.
 *
 * Adding an authenticator asks for the master password, even though it looks
 * like tightening: it is a new key to the front door. Someone at an unlocked
 * vault could otherwise add their own phone as a "backup", or as the first
 * authenticator, and lock the owner out of signing in. Removing one asks too,
 * like any other loosening.
 */

/** Supabase allows up to ten factors per account. */
const MAX_AUTHENTICATORS = 10

interface Authenticator {
  id: string
  label: string
  addedAt: string
}

interface Enrolment {
  factorId: string
  qrCode: string
  secret: string
  backup: boolean
}

/**
 * Names are made unique with a timestamp, because Supabase refuses two
 * factors with the same name; only the part before it is shown.
 */
function displayName(friendlyName: string | undefined, index: number): string {
  const name = (friendlyName ?? '').replace(/\s+\d{4}-\d{2}-\d{2}T\S*$/, '').trim()
  return name || (index === 0 ? 'Authenticator' : 'Backup authenticator')
}

export function TwoFactorSection() {
  const { toast } = useToast()
  const [authenticators, setAuthenticators] = useState<Authenticator[] | null>(null)
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Authenticator | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const supabase = createClient()
      const { data, error: listError } = await supabase.auth.mfa.listFactors()
      if (listError) throw listError
      const verified = (data?.totp ?? [])
        .filter((factor) => factor.status === 'verified')
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      setAuthenticators(
        verified.map((factor, index) => ({
          id: factor.id,
          label: displayName(factor.friendly_name, index),
          addedAt: factor.created_at,
        })),
      )
    } catch {
      setAuthenticators([])
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const startEnrolment = async (backup: boolean) => {
    // A new authenticator is a new way past two-factor: prove it's the owner.
    if (!(await requireReprompt())) return
    setBusy(true)
    setError(null)
    try {
      const supabase = createClient()

      // Clear out any half-finished enrolment first.
      const { data: existing } = await supabase.auth.mfa.listFactors()
      for (const factor of existing?.totp ?? []) {
        if (factor.status !== 'verified') {
          await supabase.auth.mfa.unenroll({ factorId: factor.id })
        }
      }

      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `${backup ? 'Backup authenticator' : 'Authenticator'} ${new Date().toISOString()}`,
      })
      if (enrollError) throw enrollError
      if (!data) throw new Error('No enrolment returned')

      setEnrolment({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
        backup,
      })
    } catch {
      // Never a raw library message (lib/supabase/auth-errors.ts).
      setError(
        backup
          ? 'Couldn’t start adding an authenticator. Try again in a moment.'
          : 'Couldn’t start two-factor setup. Try again in a moment.',
      )
    } finally {
      setBusy(false)
    }
  }

  const cancelEnrolment = () => {
    setEnrolment(null)
    setCode('')
    setError(null)
  }

  const verify = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!enrolment) return

    setBusy(true)
    setError(null)
    try {
      const supabase = createClient()
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: enrolment.factorId,
        code,
      })
      if (verifyError) throw verifyError

      const backup = enrolment.backup
      setEnrolment(null)
      setCode('')
      await load()
      toast({
        message: backup ? 'Authenticator added' : 'Two-factor sign-in is on',
        tone: 'success',
      })
    } catch {
      setError('That code didn’t work. Codes change every 30 seconds.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (target: Authenticator) => {
    setRemoveTarget(null)
    // Removing one weakens sign-in, and removing the last turns it off.
    if (!(await requireReprompt())) return
    const wasLast = (authenticators?.length ?? 0) <= 1
    setBusy(true)
    setError(null)
    try {
      const supabase = createClient()
      const { error: unenrollError } = await supabase.auth.mfa.unenroll({ factorId: target.id })
      if (unenrollError) throw unenrollError
      await load()
      toast({ message: wasLast ? 'Two-factor sign-in is off' : `${target.label} removed` })
    } catch {
      setError(
        'Couldn’t remove that authenticator. Sign out and back in with your code, then try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (authenticators === null) return null

  const enabled = authenticators.length > 0
  const removingLast = removeTarget !== null && authenticators.length <= 1

  return (
    <SettingsSection
      id="two-factor"
      title="Two-factor sign-in"
      description="A code from an authenticator app, on top of your account password."
    >
      {enrolment ? (
        <form onSubmit={verify} className="flex flex-col gap-4">
          <p className="text-sm text-ink">
            {enrolment.backup
              ? 'Scan this with your backup: a second phone, a tablet, or another authenticator app. Then enter the code it shows.'
              : 'Scan this with your authenticator app, then enter the code it shows.'}
          </p>
          {/* A data: URL from Supabase, which is why img-src allows data:. The
              QR code IS the secret, so it blurs with the privacy screen too. */}
          <img
            src={enrolment.qrCode}
            alt="QR code for setting up your authenticator app"
            width={200}
            height={200}
            className="secret rounded-field border border-line bg-white p-2"
          />
          <div className="flex items-center gap-2">
            <code className="mono secret min-w-0 flex-1 rounded-field border border-line bg-bg px-3 py-2 text-sm break-all text-ink">
              {enrolment.secret}
            </code>
            <CopyButton value={enrolment.secret} label="Setup key" size="sm" />
          </div>

          <Field id="mfa-enroll-code" label="Six-digit code" error={error}>
            <Input
              id="mfa-enroll-code"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              secret
              autoFocus
              className="mono w-40 text-center text-lg tracking-[0.3em]"
              invalid={Boolean(error)}
              aria-describedby={error ? 'mfa-enroll-code-error' : undefined}
            />
          </Field>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={busy} disabled={code.length !== 6}>
              {enrolment.backup ? 'Add authenticator' : 'Turn on two-factor'}
            </Button>
            <Button onClick={cancelEnrolment} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : enabled ? (
        <div className="flex flex-col gap-4">
          <Badge tone="ok" className="self-start">
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            On
          </Badge>
          <p className="text-sm text-ink-muted">
            While this is on, the server refuses to hand over even your encrypted data until you
            have entered a code. A code from any authenticator below works.
          </p>

          <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
            {authenticators.map((authenticator) => (
              <li key={authenticator.id} className="flex items-center gap-3 px-4 py-3">
                <Smartphone aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{authenticator.label}</p>
                  <p className="text-sm text-ink-muted">Added {formatDate(authenticator.addedAt)}</p>
                </div>
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() => setRemoveTarget(authenticator)}
                  disabled={busy}
                  aria-label={`Remove ${authenticator.label}`}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                  Remove
                </Button>
              </li>
            ))}
          </ul>

          {authenticators.length === 1 ? (
            <p className="rounded-field border border-warn/40 bg-surface-2 px-3 py-2.5 text-sm text-ink">
              You have one authenticator. If you lose that phone, you can’t sign in. Add a backup on a
              second phone, a tablet or another authenticator app.
            </p>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          ) : null}

          {authenticators.length < MAX_AUTHENTICATORS ? (
            <Button className="self-start" onClick={() => void startEnrolment(true)} loading={busy}>
              <Plus aria-hidden="true" className="size-4" />
              Add authenticator
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Badge className="self-start">Off</Badge>
          {error ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          ) : null}
          <Button className="self-start" onClick={() => void startEnrolment(false)} loading={busy}>
            Turn on two-factor
          </Button>
        </div>
      )}

      <Dialog
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        title={removingLast ? 'Turn off two-factor sign-in?' : `Remove ${removeTarget?.label ?? ''}?`}
        description={
          removingLast
            ? 'This is your only authenticator. Without it, a stolen sign-in password would be enough to reach your encrypted data.'
            : 'Codes from this app will no longer let you sign in.'
        }
        size="sm"
        footer={
          <>
            <Button onClick={() => setRemoveTarget(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => removeTarget && void remove(removeTarget)}
            >
              {removingLast ? 'Turn off two-factor' : 'Remove'}
            </Button>
          </>
        }
      >
        <p className="text-ink-muted">You’ll be asked for your master password first.</p>
      </Dialog>
    </SettingsSection>
  )
}
