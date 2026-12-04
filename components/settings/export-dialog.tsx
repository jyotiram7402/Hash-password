'use client'

import { useEffect, useState } from 'react'
import { FileDown, TriangleAlert } from 'lucide-react'
import { nextTwoFrames } from '@/lib/utils'
import { WrongPasswordError } from '@/lib/crypto/keys'
import { holdLockOnHide } from '@/lib/vault/auto-lock'
import { recordBackup } from '@/lib/vault/backup-reminder'
import { unwrapWithMasterPassword } from '@/lib/vault/master-password'
import { useVault } from '@/lib/vault/use-vault'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { PasswordInput } from '@/components/ui/password-input'
import { Segmented } from '@/components/ui/segmented'
import { useToast } from '@/components/ui/toast'

type Tab = 'encrypted' | 'csv'

const TABS = [
  { value: 'encrypted' as const, label: 'Encrypted backup' },
  { value: 'csv' as const, label: 'Plain CSV' },
]

const MIN_BACKUP_PASSWORD = 12

/**
 * Both kinds of export ask for the master password first.
 *
 * The encrypted backup needs it just as much as the plain CSV: whoever types
 * the backup password can open the file anywhere, so without this check
 * anyone at an unlocked vault could carry every item away, cards included,
 * without ever seeing the master-password prompt.
 */
export function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { toast } = useToast()
  const { items, userId, keyset } = useVault()

  const [tab, setTab] = useState<Tab>('encrypted')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [masterPassword, setMasterPassword] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const cardCount = items.filter((item) => item.data.type === 'card').length

  // A "save as" dialog can hide the tab briefly; don't lock mid-export.
  useEffect(() => {
    if (!open) return
    return holdLockOnHide()
  }, [open])

  const reset = () => {
    setPassword('')
    setConfirm('')
    setMasterPassword('')
    setAcknowledged(false)
    setError(null)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  /** The same check, and the same throttle, as the unlock screen. The key it produces is thrown away. */
  const checkMasterPassword = async () => {
    if (!userId || !keyset) throw new Error('Your vault isn’t open. Unlock it and try again.')
    await unwrapWithMasterPassword(keyset, userId, masterPassword)
  }

  const describe = (cause: unknown, fallback: string): string =>
    cause instanceof WrongPasswordError
      ? 'That master password is wrong.'
      : cause instanceof Error
        ? cause.message
        : fallback

  const exportEncrypted = async () => {
    setError(null)
    if (!masterPassword) {
      setError('Enter your master password.')
      return
    }
    if (password.length < MIN_BACKUP_PASSWORD) {
      setError(`Use at least ${MIN_BACKUP_PASSWORD} characters for the backup password.`)
      return
    }
    if (password !== confirm) {
      setError('The two backup passwords don’t match.')
      return
    }

    setBusy(true)
    await nextTwoFrames()
    try {
      await checkMasterPassword()
      const { downloadEncryptedBackup } = await import('@/lib/vault/export')
      await downloadEncryptedBackup(
        items.map((item) => item.data),
        password,
      )
      // Only the encrypted backup counts for the 30-day reminder: a plain CSV
      // is for moving elsewhere, not for keeping.
      recordBackup()
      reset()
      toast({ message: 'Encrypted backup downloaded', tone: 'success' })
      onClose()
    } catch (cause) {
      setError(describe(cause, 'Couldn’t create the backup.'))
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = async () => {
    setError(null)
    if (!masterPassword) {
      setError('Enter your master password.')
      return
    }
    if (!acknowledged) {
      setError('Tick the box to confirm you understand this file is not encrypted.')
      return
    }

    setBusy(true)
    await nextTwoFrames()
    try {
      // Re-check the master password before writing plaintext to disk.
      await checkMasterPassword()
      const { downloadPlainCsv } = await import('@/lib/vault/export')
      downloadPlainCsv(items)
      reset()
      toast({ message: 'CSV downloaded. Delete it when you’re done.', tone: 'success' })
      onClose()
    } catch (cause) {
      setError(describe(cause, 'Couldn’t create the CSV.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Export your vault"
      size="md"
      footer={
        <>
          <Button onClick={handleClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={tab === 'csv' ? 'danger' : 'primary'}
            loading={busy}
            onClick={() => void (tab === 'encrypted' ? exportEncrypted() : exportCsv())}
          >
            <FileDown aria-hidden="true" className="size-4" />
            {tab === 'encrypted' ? 'Download backup' : 'Download CSV'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Segmented
          label="Export format"
          value={tab}
          options={TABS}
          onChange={(value) => {
            setTab(value)
            reset()
          }}
        />

        {tab === 'encrypted' ? (
          <>
            <p className="text-sm text-ink-muted">
              A single file, sealed with a password of its own so it still opens after you change
              your master password. This is the recommended backup.
            </p>
            <Field id="export-backup-master" label="Your master password">
              <PasswordInput
                id="export-backup-master"
                value={masterPassword}
                onChange={(event) => setMasterPassword(event.target.value)}
                autoFocus
              />
            </Field>
            <Field id="export-password" label="New backup password">
              <PasswordInput
                id="export-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                minLength={MIN_BACKUP_PASSWORD}
              />
            </Field>
            <Field id="export-confirm" label="Confirm backup password">
              <PasswordInput
                id="export-confirm"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
              />
            </Field>
          </>
        ) : (
          <>
            <p className="flex items-start gap-2 rounded-field border border-danger/40 bg-surface-2 p-3 text-sm text-ink">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
              This file holds every password in readable text. Only use it to move into another
              password manager, and delete it immediately afterwards.
            </p>

            {cardCount > 0 ? (
              <p className="text-sm text-ink-muted">
                {cardCount} {cardCount === 1 ? 'card is' : 'cards are'} left out: card details are
                only ever written to encrypted backups.
              </p>
            ) : null}

            <Field id="export-master" label="Master password">
              <PasswordInput
                id="export-master"
                value={masterPassword}
                onChange={(event) => setMasterPassword(event.target.value)}
                autoFocus
              />
            </Field>

            <label className="flex items-start gap-3 rounded-field border border-line p-3">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                className="mt-1 size-4 shrink-0 accent-[var(--primary)]"
              />
              <span className="text-sm text-ink">I understand this file is not encrypted.</span>
            </label>
          </>
        )}

        {error ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
