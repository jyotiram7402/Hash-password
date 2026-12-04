'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { KeyRound } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import {
  clearUnsavedRecoveryKey,
  owesRecoveryKey,
  subscribeUnsavedRecoveryKey,
} from '@/lib/vault/unsaved-recovery-key'
import { useVault } from '@/lib/vault/use-vault'
import { Button } from '@/components/ui/button'

/**
 * Shown when the vault opens while a new Recovery Key made on this device was
 * never confirmed as saved: the vault locked or the tab closed before the
 * person pressed "I've saved it", and the old key had already stopped
 * working. Checked once per unlock against the keyset on the server
 * (lib/vault/unsaved-recovery-key.ts). A failure to check stays quiet.
 */
export function UnsavedRecoveryKeyBanner() {
  const { userId } = useVault()
  const [owed, setOwed] = useState(false)

  useEffect(() => {
    if (!userId) return
    let active = true
    owesRecoveryKey(createClient(), userId)
      .then((value) => {
        if (active) setOwed(value)
      })
      .catch(() => {
        if (active) setOwed(false)
      })
    const unsubscribe = subscribeUnsavedRecoveryKey(userId, () => setOwed(false))
    return () => {
      active = false
      unsubscribe()
    }
  }, [userId])

  if (!owed || !userId) return null

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 border-b border-warn/40 bg-surface-2 px-4 py-3 sm:flex-row sm:items-center"
    >
      <KeyRound aria-hidden="true" className="hidden size-5 shrink-0 text-warn sm:block" />
      <p className="min-w-0 flex-1 text-sm text-ink">
        Your new Recovery Key was never confirmed as saved, and the old one no longer works.{' '}
        <span className="text-ink-muted">
          If you didn’t save it, create another one now. It is the only way back into your vault if
          you forget your master password.
        </span>
      </p>
      <div className="flex shrink-0 gap-2">
        {/* A link, styled as the small primary button: it changes page. */}
        <Link
          href="/vault/settings#recovery"
          className="inline-flex h-9 items-center justify-center rounded-btn border border-transparent bg-primary px-3 text-sm font-medium text-on-primary transition-[filter] duration-150 hover:brightness-110 active:brightness-95 pointer-coarse:h-11"
        >
          Create a new Recovery Key
        </Link>
        <Button size="sm" variant="quiet" onClick={() => clearUnsavedRecoveryKey(userId)}>
          I’ve saved it
        </Button>
      </div>
    </div>
  )
}
