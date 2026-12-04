'use client'

import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { BadgeCheck, Check, Eye, Hourglass, Plus, Trash2 } from 'lucide-react'
import { APP_NAME } from '@/lib/config'
import { focusFirstInvalid, formatDate, formatRelative, nextTwoFrames } from '@/lib/utils'
import { WrongPasswordError } from '@/lib/crypto/keys'
import { createClient } from '@/lib/supabase/client'
import { fetchGrants, inviteContact, removeGrant, requestGrant } from '@/lib/vault/api'
import {
  acceptInvitation,
  answerRequest,
  confirmContact,
  grantsChanged,
  loadContactKey,
  myFingerprint,
  openGrantorVault,
  subscribeGrants,
  type ContactKey,
  type OpenedVault,
} from '@/lib/vault/emergency'
import { requireReprompt } from '@/lib/vault/reprompt'
import { useVault } from '@/lib/vault/use-vault'
import type { GrantRow } from '@/lib/vault/types'
import { Badge, type BadgeTone } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Select } from '@/components/ui/select'
import { useToast } from '@/components/ui/toast'
import { SettingsSection } from '@/components/settings/section'

// Only needed once access has been given and is used.
const EmergencyViewer = lazy(() =>
  import('@/components/vault/emergency-viewer').then((module) => ({
    default: module.EmergencyViewer,
  })),
)

/**
 * Settings → Emergency access.
 *
 * Two halves. "Your emergency contacts": people this person trusts with
 * their vault. Each is invited by email, accepts from their own account,
 * and is then confirmed here after comparing fingerprints, which wraps the
 * vault key for them. "People who added you": the same thing from the
 * other side, including opening a vault once access has been given.
 *
 * Nothing is emailed. The grantor sees a request at the top of their vault
 * (EmergencyBanner) and here; if they don't refuse within the waiting
 * period, the server hands the contact the wrapped key. Taking access back
 * stops the server from handing anything more over, but only "Rotate vault
 * key" makes a copy the contact may have kept useless, and the copy says so.
 */

type Load = { state: 'loading' } | { state: 'ready'; rows: GrantRow[] } | { state: 'error'; message: string }

const MAX_CONTACTS = 5
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const DAY_MS = 24 * 60 * 60 * 1000

const WAIT_OPTIONS = [
  { value: '1', label: '1 day' },
  { value: '2', label: '2 days' },
  { value: '3', label: '3 days' },
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
]

function dayCount(count: number): string {
  return count === 1 ? '1 day' : `${count} days`
}

/** The contact can open the vault now: allowed, or the waiting period ran out unrefused. */
function accessOpen(row: GrantRow, now: number): boolean {
  if (row.status === 'released') return true
  return row.status === 'requested' && row.release_at !== null && Date.parse(row.release_at) <= now
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}

interface RowView {
  badge: { tone: BadgeTone; label: string }
  text: string
}

function contactView(row: GrantRow, now: number): RowView {
  if (accessOpen(row, now)) {
    return {
      badge: { tone: 'danger', label: 'Has access' },
      text: 'They can open your vault now. If you take access back, also rotate your vault key (Settings → Encryption key), so a copy they kept stops opening.',
    }
  }
  switch (row.status) {
    case 'invited':
      return {
        badge: { tone: 'neutral', label: 'Invited' },
        text: `Waiting for them to accept. Ask them to sign in to ${APP_NAME} with this address and open Settings → Emergency access.`,
      }
    case 'accepted':
      return {
        badge: { tone: 'brass', label: 'Accepted' },
        text: 'Check their fingerprint with them, then confirm them.',
      }
    case 'requested':
      return {
        badge: { tone: 'warn', label: 'Asked for access' },
        text: `Asked ${formatRelative(row.requested_at)}. They can open your vault on ${formatDate(row.release_at)} (${formatRelative(row.release_at)}) unless you refuse.`,
      }
    default:
      return {
        badge: { tone: 'ok', label: 'Confirmed' },
        text: `Can ask for access. Waiting period: ${dayCount(row.wait_days)}.`,
      }
  }
}

function trustedView(row: GrantRow, now: number): RowView {
  if (accessOpen(row, now)) {
    return {
      badge: { tone: 'ok', label: 'Open' },
      text: 'You can open a read-only copy of their vault.',
    }
  }
  switch (row.status) {
    case 'invited':
      return {
        badge: { tone: 'brass', label: 'Invitation' },
        text: `Wants you as an emergency contact, with a ${dayCount(row.wait_days)} waiting period.`,
      }
    case 'accepted':
      return {
        badge: { tone: 'neutral', label: 'Waiting' },
        text: 'Waiting for them to confirm you. Read them your fingerprint, shown above.',
      }
    case 'requested':
      return {
        badge: { tone: 'warn', label: 'Requested' },
        text: `You asked ${formatRelative(row.requested_at)}. You can open their vault on ${formatDate(row.release_at)} (${formatRelative(row.release_at)}) unless they refuse.`,
      }
    default:
      return {
        badge: { tone: 'ok', label: 'Confirmed' },
        text: `If you ever need to, ask for access. You can open their vault ${dayCount(row.wait_days)} after asking, unless they refuse.`,
      }
  }
}

export function EmergencySection() {
  const { toast } = useToast()
  const { userId, email, keyset } = useVault()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [fingerprint, setFingerprint] = useState<string | null>(null)
  const [fingerprintError, setFingerprintError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [contactEmail, setContactEmail] = useState('')
  const [waitDays, setWaitDays] = useState('7')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [confirming, setConfirming] = useState<{ grant: GrantRow; contact: ContactKey } | null>(null)
  const [masterPassword, setMasterPassword] = useState('')
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)

  const [removing, setRemoving] = useState<GrantRow | null>(null)
  const [requesting, setRequesting] = useState<GrantRow | null>(null)
  const [opened, setOpened] = useState<OpenedVault | null>(null)

  const refresh = useCallback(async () => {
    if (!userId) return
    const supabase = createClient()
    try {
      setLoad({ state: 'ready', rows: await fetchGrants(supabase) })
    } catch (cause) {
      setLoad({ state: 'error', message: errorText(cause, 'Couldn’t load emergency access.') })
      return
    }
    try {
      setFingerprint(await myFingerprint(supabase, userId))
      setFingerprintError(null)
    } catch (cause) {
      setFingerprint(null)
      setFingerprintError(errorText(cause, 'Couldn’t check your emergency key.'))
    }
  }, [userId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The banner at the top of the vault can answer requests too.
  useEffect(() => subscribeGrants(() => void refresh()), [refresh])

  /** One grant action with a busy state and a toast either way. */
  const run = async (grantId: string, action: () => Promise<unknown>, success: string, fallback: string) => {
    setBusy(grantId)
    try {
      await action()
      toast({ message: success, tone: 'success' })
      grantsChanged()
    } catch (cause) {
      toast({ message: errorText(cause, fallback), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------- grantor ----

  const add = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const target = contactEmail.trim().toLowerCase()
    const problem = !EMAIL_PATTERN.test(target)
      ? 'Enter their email address, like name@example.com.'
      : email && target === email.toLowerCase()
        ? 'That’s your own address. Add someone you trust.'
        : null
    if (problem) {
      setAddError(problem)
      void focusFirstInvalid(form)
      return
    }

    setAdding(true)
    setAddError(null)
    try {
      await inviteContact(createClient(), target, Number(waitDays))
      setContactEmail('')
      toast({ message: 'Contact added', tone: 'success' })
      grantsChanged()
    } catch (cause) {
      setAddError(errorText(cause, 'Couldn’t add that contact.'))
      void focusFirstInvalid(form)
    } finally {
      setAdding(false)
    }
  }

  const startConfirm = async (grant: GrantRow) => {
    setBusy(grant.grant_id)
    try {
      const contact = await loadContactKey(createClient(), grant.grant_id)
      setMasterPassword('')
      setConfirmError(null)
      setConfirming({ grant, contact })
    } catch (cause) {
      toast({ message: errorText(cause, 'Couldn’t load that contact’s key.'), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  const closeConfirm = () => {
    setConfirming(null)
    setMasterPassword('')
    setConfirmError(null)
  }

  const submitConfirm = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!confirming || !userId || !keyset) return
    const form = event.currentTarget
    if (!masterPassword) {
      setConfirmError('Enter your master password.')
      void focusFirstInvalid(form)
      return
    }

    setConfirmBusy(true)
    setConfirmError(null)
    await nextTwoFrames()
    try {
      await confirmContact({
        supabase: createClient(),
        userId,
        keyset,
        masterPassword,
        grantId: confirming.grant.grant_id,
        contact: confirming.contact,
      })
      closeConfirm()
      toast({ message: 'Contact confirmed', tone: 'success' })
    } catch (cause) {
      setConfirmError(
        cause instanceof WrongPasswordError
          ? 'That master password is wrong.'
          : errorText(cause, 'Couldn’t confirm that contact.'),
      )
      void focusFirstInvalid(form)
    } finally {
      setConfirmBusy(false)
    }
  }

  const respond = async (grant: GrantRow, approve: boolean) => {
    if (!userId) return
    const hadAccess = accessOpen(grant, Date.now())
    setBusy(grant.grant_id)
    try {
      const answered = await answerRequest(createClient(), userId, grant.grant_id, approve)
      if (answered) {
        toast({
          message: approve ? 'Access allowed' : hadAccess ? 'Access taken back' : 'Request refused',
          tone: 'success',
        })
      }
    } catch (cause) {
      toast({ message: errorText(cause, 'Couldn’t answer that request.'), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------- contact ----

  const accept = (grant: GrantRow) => {
    if (!userId) return
    void run(
      grant.grant_id,
      () => acceptInvitation(createClient(), userId, grant.grant_id),
      'Invitation accepted',
      'Couldn’t accept that invitation.',
    )
  }

  const request = () => {
    const grant = requesting
    if (!grant) return
    setRequesting(null)
    void run(
      grant.grant_id,
      () => requestGrant(createClient(), grant.grant_id),
      'Access requested',
      'Couldn’t send the request.',
    )
  }

  const openVault = async (grant: GrantRow) => {
    if (!userId) return
    // Someone else's secrets: the same prompt as revealing your own.
    if (!(await requireReprompt())) return
    setBusy(grant.grant_id)
    try {
      setOpened(await openGrantorVault(createClient(), userId, grant.grant_id))
    } catch (cause) {
      toast({ message: errorText(cause, 'Couldn’t open their vault.'), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  // ------------------------------------------------------------ either ----

  const remove = () => {
    const grant = removing
    if (!grant) return
    setRemoving(null)
    const success =
      grant.my_role === 'grantor'
        ? 'Contact removed'
        : grant.status === 'invited'
          ? 'Invitation declined'
          : 'Removed'
    void run(grant.grant_id, () => removeGrant(createClient(), grant.grant_id), success, 'Couldn’t remove that.')
  }

  const now = Date.now()
  const rows = load.state === 'ready' ? load.rows : []
  const contacts = rows.filter((row) => row.my_role === 'grantor')
  const trusted = rows.filter((row) => row.my_role === 'grantee')

  const removeCopy = (() => {
    if (!removing) return { title: '', body: '', action: 'Remove' }
    if (removing.my_role === 'grantor') {
      return {
        title: `Remove ${removing.grantee_email}?`,
        body: accessOpen(removing, now)
          ? 'They can no longer ask for access. They could already open your vault, so rotate your vault key afterwards (Settings → Encryption key): that makes any copy they kept useless.'
          : 'They can no longer ask for access to your vault.',
        action: 'Remove contact',
      }
    }
    if (removing.status === 'invited') {
      return {
        title: 'Decline this invitation?',
        body: `You won’t be ${removing.grantor_email}’s emergency contact. They can invite you again later.`,
        action: 'Decline',
      }
    }
    return {
      title: `Stop being ${removing.grantor_email}’s emergency contact?`,
      body: 'You won’t be able to ask for access to their vault any more.',
      action: 'Remove',
    }
  })()

  return (
    <SettingsSection
      id="emergency"
      title="Emergency access"
      description="Let someone you trust open your vault if something happens to you. They have to ask first, and you can refuse."
    >
      {load.state === 'loading' ? (
        <p className="text-sm text-ink-muted" aria-live="polite">
          Loading emergency access…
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
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-ink">Your emergency contacts</h3>
            <p className="text-sm text-ink-muted">
              A contact can ask for access whenever they like. If you don’t refuse within the waiting
              period you choose, they can open a read-only copy of your vault in their own browser.
              Nobody else can read it, this app’s server included. You see requests at the top of your
              vault when you open it; nothing is emailed, so open it now and then.
            </p>

            {contacts.length > 0 ? (
              <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
                {contacts.map((row) => {
                  const view = contactView(row, now)
                  const rowBusy = busy === row.grant_id
                  const hasAccess = accessOpen(row, now)
                  return (
                    <li key={row.grant_id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                          <span className="break-all">{row.grantee_email}</span>
                          <Badge tone={view.badge.tone}>{view.badge.label}</Badge>
                        </p>
                        <p className="mt-0.5 text-sm text-ink-muted">{view.text}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        {row.status === 'accepted' ? (
                          <Button size="sm" variant="primary" loading={rowBusy} onClick={() => void startConfirm(row)}>
                            <BadgeCheck aria-hidden="true" className="size-4" />
                            Confirm
                          </Button>
                        ) : null}
                        {hasAccess ? (
                          <Button size="sm" variant="primary" loading={rowBusy} onClick={() => void respond(row, false)}>
                            Take access back
                          </Button>
                        ) : row.status === 'requested' ? (
                          <>
                            <Button size="sm" variant="primary" loading={rowBusy} onClick={() => void respond(row, false)}>
                              Refuse
                            </Button>
                            <Button size="sm" disabled={rowBusy} onClick={() => void respond(row, true)}>
                              Allow now
                            </Button>
                          </>
                        ) : null}
                        <Button
                          size="sm"
                          variant="quiet"
                          disabled={rowBusy}
                          onClick={() => setRemoving(row)}
                          aria-label={`Remove ${row.grantee_email}`}
                        >
                          <Trash2 aria-hidden="true" className="size-4" />
                          Remove
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : null}

            {contacts.length < MAX_CONTACTS ? (
              <form onSubmit={add} noValidate className="flex flex-col gap-3">
                <Field id="ea-email" label="Their email address" error={addError}>
                  <Input
                    id="ea-email"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    value={contactEmail}
                    onChange={(event) => setContactEmail(event.target.value)}
                    invalid={Boolean(addError)}
                    aria-describedby={addError ? 'ea-email-error' : undefined}
                  />
                </Field>
                <div className="flex flex-wrap items-end gap-3">
                  <Field id="ea-wait" label="Waiting period" className="w-44">
                    <Select
                      id="ea-wait"
                      value={waitDays}
                      onChange={(event) => setWaitDays(event.target.value)}
                      options={WAIT_OPTIONS}
                    />
                  </Field>
                  <Button type="submit" loading={adding}>
                    <Plus aria-hidden="true" className="size-4" />
                    Add contact
                  </Button>
                </div>
              </form>
            ) : (
              <p className="text-sm text-ink-muted">
                You have {MAX_CONTACTS} emergency contacts, the most allowed. Remove one to add someone
                else.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-3 border-t border-line pt-5">
            <h3 className="text-sm font-semibold text-ink">People who added you</h3>

            {fingerprintError ? (
              <p role="alert" className="text-sm font-medium text-danger">
                {fingerprintError}
              </p>
            ) : null}

            {fingerprint ? (
              <div className="rounded-field border border-line bg-surface-2 px-3 py-2.5">
                <p className="text-sm font-medium text-ink">Your fingerprint</p>
                <p className="mono mt-1 text-base tracking-wide text-ink">{fingerprint}</p>
                <p className="mt-1 text-sm text-ink-muted">
                  Read it to anyone who adds you, by phone or in person, so they can check it before
                  they confirm you.
                </p>
              </div>
            ) : null}

            {trusted.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Nobody yet. When someone adds this account’s email address, their invitation shows
                here.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
                {trusted.map((row) => {
                  const view = trustedView(row, now)
                  const rowBusy = busy === row.grant_id
                  const hasAccess = accessOpen(row, now)
                  const mismatch =
                    fingerprint !== null && row.key_fingerprint !== null && row.key_fingerprint !== fingerprint
                  return (
                    <li key={row.grant_id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                          <span className="break-all">{row.grantor_email}</span>
                          <Badge tone={view.badge.tone}>{view.badge.label}</Badge>
                        </p>
                        <p className="mt-0.5 text-sm text-ink-muted">{view.text}</p>
                        {mismatch ? (
                          <p className="mt-1 text-sm font-medium text-danger">
                            They confirmed a different fingerprint ({row.key_fingerprint}) from yours. Tell
                            them, and ask them to remove you and invite you again.
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        {row.status === 'invited' ? (
                          <Button size="sm" variant="primary" loading={rowBusy} onClick={() => accept(row)}>
                            <Check aria-hidden="true" className="size-4" />
                            Accept
                          </Button>
                        ) : null}
                        {row.status === 'confirmed' ? (
                          <Button size="sm" loading={rowBusy} onClick={() => setRequesting(row)}>
                            <Hourglass aria-hidden="true" className="size-4" />
                            Request access
                          </Button>
                        ) : null}
                        {hasAccess ? (
                          <Button size="sm" variant="primary" loading={rowBusy} onClick={() => void openVault(row)}>
                            <Eye aria-hidden="true" className="size-4" />
                            Open vault
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="quiet"
                          disabled={rowBusy}
                          onClick={() => setRemoving(row)}
                          aria-label={
                            row.status === 'invited'
                              ? `Decline ${row.grantor_email}’s invitation`
                              : `Stop being ${row.grantor_email}’s emergency contact`
                          }
                        >
                          {row.status === 'invited' ? null : <Trash2 aria-hidden="true" className="size-4" />}
                          {row.status === 'invited' ? 'Decline' : 'Remove'}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      <Dialog
        open={confirming !== null}
        onClose={closeConfirm}
        title={confirming ? `Confirm ${confirming.grant.grantee_email}` : 'Confirm contact'}
        description="Make sure this key is really theirs before you give them a locked copy of your vault key."
        size="sm"
        footer={
          <>
            <Button onClick={closeConfirm} disabled={confirmBusy}>
              Cancel
            </Button>
            <Button type="submit" form="ea-confirm-form" variant="primary" loading={confirmBusy}>
              Confirm contact
            </Button>
          </>
        }
      >
        {confirming ? (
          <form id="ea-confirm-form" onSubmit={submitConfirm} noValidate className="flex flex-col gap-4">
            <p className="text-sm text-ink">
              Ask {confirming.grant.grantee_email} to open Settings → Emergency access and read you their
              fingerprint, by phone or in person. Confirm only if every character matches:
            </p>
            <p className="mono rounded-field border border-brass/50 bg-bg px-3 py-2.5 text-center text-lg tracking-wide text-ink">
              {confirming.contact.fingerprint}
            </p>
            <Field
              id="ea-confirm-master"
              label="Master password"
              hint="Confirming locks a copy of your vault key to their key, so it needs your master password."
              error={confirmError}
            >
              <PasswordInput
                id="ea-confirm-master"
                value={masterPassword}
                onChange={(event) => setMasterPassword(event.target.value)}
                autoFocus
                disabled={confirmBusy}
                invalid={Boolean(confirmError)}
                aria-describedby={confirmError ? 'ea-confirm-master-error' : 'ea-confirm-master-hint'}
              />
            </Field>
          </form>
        ) : null}
      </Dialog>

      <Dialog
        open={requesting !== null}
        onClose={() => setRequesting(null)}
        title={requesting ? `Ask for access to ${requesting.grantor_email}’s vault?` : 'Ask for access?'}
        description="Only ask if you really need it."
        size="sm"
        footer={
          <>
            <Button onClick={() => setRequesting(null)}>Cancel</Button>
            <Button variant="primary" onClick={request}>
              Request access
            </Button>
          </>
        }
      >
        {requesting ? (
          <p className="text-ink-muted">
            They see your request the next time they open their vault, and can refuse it. If they
            don’t, you can open a read-only copy on{' '}
            {formatDate(Date.now() + requesting.wait_days * DAY_MS)}.
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={removeCopy.title}
        size="sm"
        footer={
          <>
            <Button onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>
              {removeCopy.action}
            </Button>
          </>
        }
      >
        <p className="text-ink-muted">{removeCopy.body}</p>
      </Dialog>

      {opened ? (
        <Suspense fallback={null}>
          <EmergencyViewer vault={opened} onClose={() => setOpened(null)} />
        </Suspense>
      ) : null}
    </SettingsSection>
  )
}
