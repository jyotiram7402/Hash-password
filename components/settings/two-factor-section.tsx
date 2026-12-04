'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { focusFirstInvalid, formatDate, nextTwoFrames } from '@/lib/utils'
import { WrongPasswordError } from '@/lib/crypto/keys'
import { createClient } from '@/lib/supabase/client'
import { verifyCodeWithAny } from '@/lib/supabase/mfa'
import { unwrapWithMasterPassword } from '@/lib/vault/master-password'
import { useVault } from '@/lib/vault/use-vault'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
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
 * Adding an authenticator always asks for the master password, in its own
 * field: never through the reveal prompt, whose five-minute grace period and
 * on/off switch would let someone at an unlocked vault skip it. It looks like
 * tightening, but it is a new key to the front door: they could add their own
 * phone as a "backup", or as the first authenticator, which signs every other
 * device out and locks the owner out of signing in. Each one gets a name the
 * person chooses, so they can tell them apart later.
 *
 * Removing one always asks for the master password too and, while others
 * remain, for a current code from one that stays. GoTrue drops every session
 * verified with the removed authenticator back to aal1: if that was this
 * session, and the person no longer has the others, they could neither open
 * the vault nor change their authenticators, and only a project admin could
 * let them back in. The code proves they still have a way in, and verifying
 * it moves this session onto the authenticator that stays.
 */

/** Supabase allows up to ten factors per account. */
const MAX_AUTHENTICATORS = 10

/** Enough for "Work phone" or "Old tablet, drawer"; the list truncates anyway. */
const MAX_NAME_LENGTH = 40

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
 * factors with the same name; only the part before it is shown. Ones added
 * before names could be chosen keep what they were called then.
 */
function displayName(friendlyName: string | undefined, index: number): string {
  const name = (friendlyName ?? '').replace(/\s+\d{4}-\d{2}-\d{2}T\S*$/, '').trim()
  return name || (index === 0 ? 'Authenticator' : 'Backup authenticator')
}

function masterPasswordProblem(cause: unknown): string {
  if (cause instanceof WrongPasswordError) return 'That master password is wrong.'
  return cause instanceof Error ? cause.message : 'Couldn’t check your master password.'
}

export function TwoFactorSection() {
  const { toast } = useToast()
  const { userId, keyset } = useVault()
  const [authenticators, setAuthenticators] = useState<Authenticator[] | null>(null)
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The add and remove dialogs. Only one is open at a time, so they share
  // the master password field and its busy state.
  const [adding, setAdding] = useState<{ backup: boolean } | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Authenticator | null>(null)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [masterPassword, setMasterPassword] = useState('')
  const [masterError, setMasterError] = useState<string | null>(null)
  const [keepCode, setKeepCode] = useState('')
  const [keepCodeError, setKeepCodeError] = useState<string | null>(null)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)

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

  const resetDialog = () => {
    setName('')
    setNameError(null)
    setMasterPassword('')
    setMasterError(null)
    setKeepCode('')
    setKeepCodeError(null)
    setDialogError(null)
    setDialogBusy(false)
  }

  const openAdd = (backup: boolean) => {
    resetDialog()
    setError(null)
    setAdding({ backup })
  }

  const closeAdd = () => {
    setAdding(null)
    resetDialog()
  }

  const openRemove = (target: Authenticator) => {
    resetDialog()
    setError(null)
    setRemoveTarget(target)
  }

  const closeRemove = () => {
    setRemoveTarget(null)
    resetDialog()
  }

  /**
   * The master password, every time, against the stored keyset. It shares
   * the lock screen's throttle (unwrapWithMasterPassword). Leaves the dialog
   * busy when it passes, for the caller to carry on.
   */
  const checkMasterPassword = async (form: HTMLFormElement): Promise<boolean> => {
    if (!userId || !keyset) {
      setDialogError('Your vault is locked. Unlock it, then try again.')
      return false
    }
    setDialogBusy(true)
    // Let the busy state paint before Argon2id takes the main thread.
    await nextTwoFrames()
    try {
      await unwrapWithMasterPassword(keyset, userId, masterPassword)
      return true
    } catch (cause) {
      setMasterError(masterPasswordProblem(cause))
      setDialogBusy(false)
      void focusFirstInvalid(form)
      return false
    }
  }

  const startEnrolment = async (label: string, backup: boolean) => {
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
        friendlyName: `${label} ${new Date().toISOString()}`,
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

  const submitAdd = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!adding) return
    const form = event.currentTarget
    const label = name.trim().replace(/\s+/g, ' ')
    const taken = (authenticators ?? []).some(
      (item) => item.label.toLowerCase() === label.toLowerCase(),
    )
    const nameProblem = !label
      ? 'Give it a name, like Work phone or Tablet.'
      : taken
        ? `You already have one called ${label}. Choose another name.`
        : null
    const passwordProblem = masterPassword ? null : 'Enter your master password.'
    setNameError(nameProblem)
    setMasterError(passwordProblem)
    if (nameProblem || passwordProblem) {
      void focusFirstInvalid(form)
      return
    }

    // A new authenticator is a new way past two-factor: prove it's the owner.
    if (!(await checkMasterPassword(form))) return
    const backup = adding.backup
    closeAdd()
    await startEnrolment(label, backup)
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

  const submitRemove = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!removeTarget || !authenticators) return
    const form = event.currentTarget
    const target = removeTarget
    const keeping = authenticators.filter((item) => item.id !== target.id)
    const passwordProblem = masterPassword ? null : 'Enter your master password.'
    const codeProblem =
      keeping.length > 0 && keepCode.length !== 6
        ? 'Enter the six-digit code from an authenticator you’re keeping.'
        : null
    setMasterError(passwordProblem)
    setKeepCodeError(codeProblem)
    setDialogError(null)
    if (passwordProblem || codeProblem) {
      void focusFirstInvalid(form)
      return
    }

    // Removing one weakens sign-in, and removing the last turns it off.
    if (!(await checkMasterPassword(form))) return

    try {
      const supabase = createClient()
      if (keeping.length > 0) {
        // Proves another way in remains, and moves this session onto it.
        const check = await verifyCodeWithAny(
          supabase,
          keeping.map((item) => item.id),
          keepCode,
        )
        if (check !== 'verified') {
          setKeepCode('')
          setKeepCodeError(
            check === 'rate-limited'
              ? 'Too many attempts. Wait a minute, then enter a fresh code.'
              : 'That code didn’t work. Use one from an authenticator you’re keeping; codes change every 30 seconds.',
          )
          setDialogBusy(false)
          void focusFirstInvalid(form)
          return
        }
      }
      const { error: unenrollError } = await supabase.auth.mfa.unenroll({ factorId: target.id })
      if (unenrollError) throw unenrollError
    } catch {
      setDialogError(
        'Couldn’t remove that authenticator. Sign out and back in with your code, then try again.',
      )
      setDialogBusy(false)
      return
    }

    closeRemove()
    await load()
    toast({ message: keeping.length === 0 ? 'Two-factor sign-in is off' : `${target.label} removed` })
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
                  onClick={() => openRemove(authenticator)}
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
            <Button className="self-start" onClick={() => openAdd(true)} loading={busy}>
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
          <Button className="self-start" onClick={() => openAdd(false)} loading={busy}>
            Turn on two-factor
          </Button>
        </div>
      )}

      <Dialog
        open={adding !== null}
        onClose={closeAdd}
        dismissible={!dialogBusy}
        title={adding?.backup ? 'Add an authenticator' : 'Turn on two-factor sign-in'}
        description="Give it a name you’ll recognise, then confirm it’s you."
        size="sm"
        footer={
          <>
            <Button onClick={closeAdd} disabled={dialogBusy}>
              Cancel
            </Button>
            <Button type="submit" form="mfa-add-form" variant="primary" loading={dialogBusy}>
              Continue
            </Button>
          </>
        }
      >
        <form id="mfa-add-form" onSubmit={submitAdd} noValidate className="flex flex-col gap-4">
          <Field
            id="mfa-add-name"
            label="Name"
            hint="Like Work phone or Tablet. It’s saved with your sign-in, not in your vault."
            error={nameError}
          >
            <Input
              id="mfa-add-name"
              value={name}
              onChange={(event) => setName(event.target.value.slice(0, MAX_NAME_LENGTH))}
              maxLength={MAX_NAME_LENGTH}
              autoComplete="off"
              autoFocus
              disabled={dialogBusy}
              invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'mfa-add-name-error' : 'mfa-add-name-hint'}
            />
          </Field>
          <Field
            id="mfa-add-master"
            label="Master password"
            hint="Asked every time: a new authenticator is a new way past two-factor."
            error={masterError}
          >
            <PasswordInput
              id="mfa-add-master"
              value={masterPassword}
              onChange={(event) => setMasterPassword(event.target.value)}
              disabled={dialogBusy}
              invalid={Boolean(masterError)}
              aria-describedby={masterError ? 'mfa-add-master-error' : 'mfa-add-master-hint'}
            />
          </Field>
          {dialogError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {dialogError}
            </p>
          ) : null}
        </form>
      </Dialog>

      <Dialog
        open={removeTarget !== null}
        onClose={closeRemove}
        dismissible={!dialogBusy}
        title={removingLast ? 'Turn off two-factor sign-in?' : `Remove ${removeTarget?.label ?? ''}?`}
        description={
          removingLast
            ? 'This is your only authenticator. Without it, a stolen sign-in password would be enough to reach your encrypted data.'
            : `Codes from the one added ${formatDate(removeTarget?.addedAt)} will no longer let you sign in.`
        }
        size="sm"
        footer={
          <>
            <Button onClick={closeRemove} disabled={dialogBusy}>
              Cancel
            </Button>
            <Button type="submit" form="mfa-remove-form" variant="danger" loading={dialogBusy}>
              {removingLast ? 'Turn off two-factor' : 'Remove'}
            </Button>
          </>
        }
      >
        <form id="mfa-remove-form" onSubmit={submitRemove} noValidate className="flex flex-col gap-4">
          <Field
            id="mfa-remove-master"
            label="Master password"
            hint="Asked every time an authenticator is removed."
            error={masterError}
          >
            <PasswordInput
              id="mfa-remove-master"
              value={masterPassword}
              onChange={(event) => setMasterPassword(event.target.value)}
              autoFocus
              disabled={dialogBusy}
              invalid={Boolean(masterError)}
              aria-describedby={masterError ? 'mfa-remove-master-error' : 'mfa-remove-master-hint'}
            />
          </Field>
          {removingLast ? null : (
            <Field
              id="mfa-remove-code"
              label="Code from an authenticator you’re keeping"
              hint="Proves you can still sign in once this one is gone."
              error={keepCodeError}
            >
              <Input
                id="mfa-remove-code"
                value={keepCode}
                onChange={(event) => setKeepCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                secret
                disabled={dialogBusy}
                className="mono w-40 text-center text-lg tracking-[0.3em]"
                invalid={Boolean(keepCodeError)}
                aria-describedby={keepCodeError ? 'mfa-remove-code-error' : 'mfa-remove-code-hint'}
              />
            </Field>
          )}
          {dialogError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {dialogError}
            </p>
          ) : null}
        </form>
      </Dialog>
    </SettingsSection>
  )
}
