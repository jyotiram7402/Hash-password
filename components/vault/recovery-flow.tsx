'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, KeyRound } from 'lucide-react'
import { TAP_TARGET, cn, focusFirstInvalid, nextTwoFrames, sleep } from '@/lib/utils'
import { toBase64 } from '@/lib/crypto/bytes'
import { KDF_DEFAULTS, recoveryVaultKeyAad, vaultKeyAad } from '@/lib/crypto/constants'
import { decryptItem } from '@/lib/crypto/items'
import {
  KeyMismatchError,
  deriveMasterKek,
  deriveRecoveryKek,
  newKdfSalt,
  unwrapVaultKey,
  verifyWrappedKey,
  wrapVaultKey,
} from '@/lib/crypto/keys'
import {
  InvalidRecoveryKeyError,
  decodeRecoveryKey,
  looksLikeRecoveryKey,
} from '@/lib/crypto/recovery-key'
import {
  estimateStrength,
  masterPasswordCaution,
  masterPasswordProblem,
} from '@/lib/password/strength'
import { useMasterPasswordWarning } from '@/lib/password/use-master-password-warning'
import { createClient } from '@/lib/supabase/client'
import { VaultRequestError, fetchRawSample, latestKeyset, updateKeyset } from '@/lib/vault/api'
import { openVault } from '@/lib/vault/items'
import { clearUnlockFailures } from '@/lib/vault/auto-lock'
import { readSettings } from '@/lib/vault/settings'
import type { KeysetRow } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Dial, type DialState } from '@/components/brand/dial'
import { StrengthMeter } from '@/components/vault/strength-meter'

/**
 * Recovery: open the vault with the Recovery Key, then set a new master
 * password.
 *
 * The vault key itself never changes — only the wrapper around it — so every
 * existing item stays readable without being re-encrypted.
 */

type Step = 'key' | 'password' | 'done'

/**
 * Between "Open with recovery key" and "Save and unlock" this component holds
 * an extractable copy of the vault key, and nothing else bounds that window:
 * auto-lock only runs once the gate is unlocked. So it is bounded here — five
 * minutes, or the tab being hidden while lock-on-hide is on, the same rule
 * the open vault follows.
 */
const PASSWORD_STEP_WINDOW_MS = 5 * 60_000

export interface RecoveryFlowProps {
  userId: string
  email: string | null
  keyset: KeysetRow
  onUnlocked: (failedCount: number) => void
  onCancel: () => void
}

export function RecoveryFlow({
  userId,
  email,
  keyset,
  onUnlocked,
  onCancel,
}: RecoveryFlowProps) {
  const [step, setStep] = useState<Step>('key')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dial, setDial] = useState<DialState>('idle')

  /**
   * Extractable only for the length of this flow, then dropped. A ref, not
   * state: React state is inspectable and ends up in DevTools snapshots.
   */
  const recoveredKeyRef = useRef<CryptoKey | null>(null)
  // The keyset the Recovery Key was checked against, read fresh from the
  // server (latestKeyset): its key_version guards the save in the next step.
  const checkedKeysetRef = useRef<KeysetRow | null>(null)
  const savingRef = useRef(false)
  // A discard that came due while the new password was being saved: the five
  // minutes ran out, or the tab was hidden with lock-on-hide on. A save that
  // succeeds drops the key itself; one that fails carries this out, rather
  // than leaving the key, and a live form, on screen for whoever comes next.
  const discardOwedRef = useRef<'timeout' | 'hidden' | null>(null)

  const strength = useMemo(
    () => estimateStrength(password, { email: email ?? undefined }),
    [password, email],
  )
  const caution = useMemo(() => masterPasswordCaution(password, email), [password, email])
  const warnIfWeak = useMasterPasswordWarning(email)

  const discardRecoveredKey = useCallback((why: 'timeout' | 'hidden') => {
    if (savingRef.current) {
      discardOwedRef.current = why
      return
    }
    discardOwedRef.current = null
    recoveredKeyRef.current = null
    checkedKeysetRef.current = null
    setPassword('')
    setConfirm('')
    setDial('idle')
    setStep('key')
    setError(
      why === 'timeout'
        ? 'More than five minutes passed, so the vault was closed again. Enter your recovery key once more.'
        : 'The vault was closed when you switched away. Enter your recovery key once more.',
    )
  }, [])

  useEffect(() => {
    if (step !== 'password') return
    const timer = window.setTimeout(() => discardRecoveredKey('timeout'), PASSWORD_STEP_WINDOW_MS)
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && readSettings().lockOnHide) {
        discardRecoveredKey('hidden')
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [step, discardRecoveredKey])

  const handleCheckKey = async (event: React.FormEvent) => {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true)
    setError(null)
    setDial('working')
    await nextTwoFrames()

    try {
      const secret = decodeRecoveryKey(recoveryKey)
      // Read now: a copy from before a key rotation elsewhere would refuse
      // the new Recovery Key as a typo.
      const current = await latestKeyset(createClient(), userId, keyset)
      const kek = await deriveRecoveryKek(secret)
      const vaultKey = await unwrapVaultKey(
        current.recovery_wrapped_key,
        current.recovery_wrapped_key_iv,
        kek,
        recoveryVaultKeyAad(userId),
        true,
      )

      // The Recovery Key opened recovery_wrapped_key, but nothing yet proves
      // the key inside is the one the items were encrypted with. The next
      // step replaces the master wrap with one around THIS key, so if it
      // were the wrong key the vault would be lost. Decrypt a stored item
      // first; an empty vault has nothing to check and nothing to lose.
      const samples = await fetchRawSample(createClient(), userId, 3)
      if (samples.length > 0) {
        const opened = await Promise.all(
          samples.map((row) =>
            decryptItem(vaultKey, userId, row.id, {
              ciphertext: row.ciphertext,
              iv: row.iv,
              encVersion: row.enc_version,
            }).then(
              () => true,
              () => false,
            ),
          ),
        )
        if (!opened.some(Boolean)) throw new KeyMismatchError()
      }

      recoveredKeyRef.current = vaultKey
      checkedKeysetRef.current = current
      setRecoveryKey('')
      setDial('idle')
      setStep('password')
    } catch (cause) {
      setDial('error')
      setError(
        cause instanceof InvalidRecoveryKeyError ||
          cause instanceof KeyMismatchError ||
          cause instanceof VaultRequestError
          ? cause.message
          : 'That recovery key didn’t work. Check for typos.',
      )
      void focusFirstInvalid(form)
    } finally {
      setBusy(false)
    }
  }

  const handleSetPassword = async (event: React.FormEvent) => {
    event.preventDefault()
    const form = event.currentTarget
    const recoveredKey = recoveredKeyRef.current
    if (!recoveredKey) return

    const problem = masterPasswordProblem(password, confirm, email)
    if (problem) {
      setError(problem)
      void focusFirstInvalid(form)
      return
    }
    // On this device only, and synchronous: the master password is never
    // sent anywhere, and nothing waits on the network before the save.
    const weak = warnIfWeak(password)
    if (weak) {
      setError(weak)
      void focusFirstInvalid(form)
      return
    }

    setBusy(true)
    setError(null)
    // From here a discard that comes due waits for the save (discardOwedRef).
    savingRef.current = true
    setDial('working')
    await nextTwoFrames()

    try {
      const salt = newKdfSalt()
      const kek = await deriveMasterKek(password, salt, KDF_DEFAULTS)
      const aad = vaultKeyAad(userId)
      const wrapped = await wrapVaultKey(recoveredKey, kek, aad)
      await verifyWrappedKey(wrapped, kek, aad)

      const supabase = createClient()
      const checked = checkedKeysetRef.current ?? keyset
      const updated = await updateKeyset(supabase, userId, checked.key_version, {
        kdf_salt: toBase64(salt),
        kdf_memory_kib: KDF_DEFAULTS.memoryKiB,
        kdf_iterations: KDF_DEFAULTS.iterations,
        kdf_parallelism: KDF_DEFAULTS.parallelism,
        wrapped_key: wrapped.wrapped,
        wrapped_key_iv: wrapped.iv,
      })

      // Session key is always the non-extractable copy.
      const sessionKey = await unwrapVaultKey(wrapped.wrapped, wrapped.iv, kek, aad, false)

      recoveredKeyRef.current = null
      setPassword('')
      setConfirm('')

      setDial('success')
      // Animation and loading in parallel, as on the unlock screen.
      const [failed] = await Promise.all([
        openVault({
          supabase,
          vaultKey: sessionKey,
          userId,
          email,
          keyset: updated,
        }),
        sleep(450),
      ])
      clearUnlockFailures()
      setStep('done')
      // Let the "make a new Recovery Key" note be seen before handing over.
      await sleep(1400)
      onUnlocked(failed)
    } catch (cause) {
      savingRef.current = false
      setBusy(false)
      const owed = discardOwedRef.current
      if (owed) {
        // Time ran out, or the tab was hidden, while this was saving.
        discardRecoveredKey(owed)
        return
      }
      setDial('error')
      setError(
        cause instanceof Error ? cause.message : 'Couldn’t save your new master password.',
      )
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-4 py-10">
      <Dial
        state={dial}
        statusText={
          dial === 'working'
            ? step === 'key'
              ? 'Checking your recovery key…'
              : 'Making your new key…'
            : dial === 'error'
              ? 'That didn’t work'
              : dial === 'success'
                ? 'Unlocked'
                : ''
        }
      />

      {step === 'key' ? (
        <form onSubmit={handleCheckKey} className="mt-6 w-full">
          <h1 className="plate text-center text-2xl text-ink">Use your recovery key</h1>
          <p className="mt-3 text-ink-muted">
            Enter the 32-character key from your Emergency Kit. Spacing and capitals don’t matter.
          </p>

          <Field
            id="recovery-key"
            label="Recovery Key"
            error={error}
            className="mt-6"
          >
            <Input
              id="recovery-key"
              value={recoveryKey}
              onChange={(event) => setRecoveryKey(event.target.value)}
              autoComplete="off"
              autoFocus
              secret
              className="mono tracking-wide"
              placeholder="7KQ2-M9XD-…"
              invalid={Boolean(error)}
              aria-describedby={error ? 'recovery-key-error' : undefined}
            />
          </Field>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            className="mt-4"
            loading={busy}
            disabled={!looksLikeRecoveryKey(recoveryKey)}
          >
            <KeyRound aria-hidden="true" className="size-4" />
            Open with recovery key
          </Button>

          <button
            type="button"
            onClick={onCancel}
            className={cn(
              'mt-5 inline-flex w-full items-center justify-center gap-1.5 text-sm text-ink-muted underline underline-offset-2 transition-colors hover:text-ink',
              TAP_TARGET,
            )}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back to master password
          </button>
        </form>
      ) : null}

      {step === 'password' ? (
        <form onSubmit={handleSetPassword} className="mt-6 w-full">
          <h1 className="plate text-center text-2xl text-ink">Choose a new master password</h1>
          <p className="mt-3 text-ink-muted">
            Your vault is open. Pick a new master password — the old one stops working straight
            away.
          </p>

          <div className="mt-6 flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Field id="recovery-password" label="New master password">
                <PasswordInput
                  id="recovery-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  autoFocus
                />
              </Field>
              {password ? (
                <>
                  <StrengthMeter result={strength} detailed />
                  {caution ? <p className="text-sm text-warn">{caution}</p> : null}
                </>
              ) : null}
            </div>

            <Field id="recovery-confirm" label="Confirm master password" error={error}>
              <PasswordInput
                id="recovery-confirm"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
                invalid={Boolean(error)}
                aria-describedby={error ? 'recovery-confirm-error' : undefined}
              />
            </Field>

            <Button type="submit" variant="primary" size="lg" fullWidth loading={busy}>
              Save and unlock
            </Button>
          </div>
        </form>
      ) : null}

      {step === 'done' ? (
        <div className="mt-6 w-full text-center">
          <h1 className="plate text-2xl text-ink">Vault unlocked</h1>
          <p className="mt-3 text-ink-muted">
            Your old Recovery Key still works. Create a new one in Settings → Recovery Key so the
            old Emergency Kit can’t open your vault.
          </p>
        </div>
      ) : null}
    </div>
  )
}
