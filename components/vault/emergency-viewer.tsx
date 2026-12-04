'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, CreditCard, ExternalLink, Eye, EyeOff, Globe, StickyNote } from 'lucide-react'
import { MASK, foldText, maskCardNumber } from '@/lib/utils'
import { hostOf, safeExternalUrl } from '@/lib/security/url'
import type { OpenedVault } from '@/lib/vault/emergency'
import { ITEM_TYPE_LABELS, type ItemPayload } from '@/lib/vault/types'
import { Dialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { CopyButton } from '@/components/vault/copy-button'
import { SecretText } from '@/components/vault/secret-text'
import { TotpCode } from '@/components/vault/totp-code'

/**
 * Someone else's vault, opened through emergency access: read-only.
 *
 * The items were decrypted in this browser and live only in the state of
 * the settings section that opened this. Closing the dialog drops them, and
 * so does a lock, which unmounts everything under the vault gate. Nothing is
 * written anywhere. Opening it asked for the master password already, so
 * showing and copying inside it don't ask again; copies still clear from the
 * clipboard like any other secret.
 */

/** Revealed secrets hide themselves again after this long, as in the vault. */
const REVEAL_SECONDS = 20

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-1.5">
      <span className="text-xs font-medium tracking-wide text-ink-muted">{label}</span>
      <div className="flex min-h-9 items-center gap-2">{children}</div>
    </div>
  )
}

function TextRow({ label, value }: { label: string; value: string }) {
  return (
    <Row label={label}>
      <span className="min-w-0 flex-1 text-sm break-all text-ink">{value}</span>
      <CopyButton value={value} label={label} plain size="sm" />
    </Row>
  )
}

function SecretRow({ label, value, multiline = false }: { label: string; value: string; multiline?: boolean }) {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => setShown(false), REVEAL_SECONDS * 1000)
    return () => clearTimeout(timer)
  }, [shown])

  return (
    <Row label={label}>
      <span className="min-w-0 flex-1">
        {!shown ? (
          // A fixed-length mask: the real length is never shown.
          <span className="mono text-ink">{MASK}</span>
        ) : multiline ? (
          <span className="secret block text-sm break-words whitespace-pre-wrap text-ink">{value}</span>
        ) : (
          <SecretText value={value} size="sm" />
        )}
      </span>
      <IconButton
        label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
        onClick={() => setShown(!shown)}
        size="sm"
      >
        {shown ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
      </IconButton>
      <CopyButton value={value} label={label} size="sm" />
    </Row>
  )
}

function subtitleOf(data: ItemPayload): string {
  if (data.type === 'login') return data.username || hostOf(data.url) || ITEM_TYPE_LABELS.login
  if (data.type === 'card') return data.number ? maskCardNumber(data.number) : ITEM_TYPE_LABELS.card
  return ITEM_TYPE_LABELS.note
}

const TYPE_ICONS = {
  login: Globe,
  card: CreditCard,
  note: StickyNote,
} as const

function ItemFields({ data }: { data: ItemPayload }) {
  if (data.type === 'login') {
    const link = safeExternalUrl(data.url)
    return (
      <>
        {data.url ? (
          <Row label="Website">
            <span className="min-w-0 flex-1 text-sm break-all text-ink">{data.url}</span>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${hostOf(link) || 'website'}`}
                title={`Open ${hostOf(link) || 'website'}`}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-btn text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink active:bg-line pointer-coarse:size-11"
              >
                <ExternalLink aria-hidden="true" className="size-4" />
              </a>
            ) : null}
          </Row>
        ) : null}
        {data.username ? <TextRow label="Username" value={data.username} /> : null}
        {data.password ? <SecretRow label="Password" value={data.password} /> : null}
        {data.totp ? (
          <Row label="2FA code">
            <TotpCode secret={data.totp} />
          </Row>
        ) : null}
        {(data.fields ?? []).map((field, index) =>
          field.value ? (
            field.hidden ? (
              <SecretRow key={index} label={field.label || 'Hidden field'} value={field.value} />
            ) : (
              <TextRow key={index} label={field.label || 'Field'} value={field.value} />
            )
          ) : null,
        )}
        {data.notes ? <SecretRow label="Notes" value={data.notes} multiline /> : null}
      </>
    )
  }

  if (data.type === 'card') {
    const expiry = data.expMonth || data.expYear ? `${data.expMonth ?? '–'}/${data.expYear ?? '–'}` : ''
    return (
      <>
        {data.cardholder ? <TextRow label="Name on card" value={data.cardholder} /> : null}
        {data.number ? <SecretRow label="Card number" value={data.number} /> : null}
        {expiry ? <TextRow label="Expires" value={expiry} /> : null}
        {data.cvv ? <SecretRow label="Security code" value={data.cvv} /> : null}
        {data.pin ? <SecretRow label="PIN" value={data.pin} /> : null}
        {data.notes ? <SecretRow label="Notes" value={data.notes} multiline /> : null}
      </>
    )
  }

  return data.notes ? (
    <SecretRow label="Note" value={data.notes} multiline />
  ) : (
    <p className="py-1.5 text-sm text-ink-muted">This note is empty.</p>
  )
}

export function EmergencyViewer({ vault, onClose }: { vault: OpenedVault; onClose: () => void }) {
  const [query, setQuery] = useState('')

  const shown = useMemo(() => {
    const needle = foldText(query.trim())
    if (!needle) return vault.items
    return vault.items.filter(({ data }) => {
      const haystack = [
        data.title,
        data.type === 'login' ? (data.url ?? '') : '',
        data.type === 'login' ? (data.username ?? '') : '',
        data.type === 'card' ? (data.cardholder ?? '') : '',
      ].join(' ')
      return foldText(haystack).includes(needle)
    })
  }, [vault.items, query])

  const total = vault.items.length

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${vault.email}’s vault`}
      description="A read-only copy, opened in this browser. Nothing is saved on this device: it’s gone when you close this or your vault locks."
      size="lg"
    >
      <div className="flex flex-col gap-4">
        {vault.failed > 0 ? (
          <p className="rounded-field border border-warn/40 bg-surface-2 px-3 py-2.5 text-sm text-ink">
            {vault.failed === 1 ? '1 item' : `${vault.failed} items`} couldn’t be read with the key they
            left you. If that is most of them, ask them to confirm you again.
          </p>
        ) : null}

        {total === 0 ? (
          <p className="text-sm text-ink-muted">Their vault is empty.</p>
        ) : (
          <>
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${total === 1 ? '1 item' : `${total} items`}`}
              aria-label="Search their items"
              autoComplete="off"
            />

            {shown.length === 0 ? (
              <p className="text-sm text-ink-muted">Nothing matches “{query.trim()}”.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line rounded-panel border border-line">
                {shown.map(({ id, data }) => {
                  const Icon = TYPE_ICONS[data.type]
                  return (
                    <li key={id}>
                      <details className="group">
                        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 py-2.5 hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
                          <Icon aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink">{data.title}</span>
                            <span className="block truncate text-xs text-ink-muted">{subtitleOf(data)}</span>
                          </span>
                          <ChevronDown
                            aria-hidden="true"
                            className="size-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180"
                          />
                        </summary>
                        <div className="border-t border-line px-4 py-2">
                          <ItemFields data={data} />
                        </div>
                      </details>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
