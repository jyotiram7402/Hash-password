'use client'

import { useCallback } from 'react'
import { breachCount } from '@/lib/password/hibp'

/**
 * Check a new sign-in password against known breaches before it is saved:
 * sign-up, reset and Settings → Account. A password from a breach list is
 * the first thing every credential-stuffing tool tries, so it is refused
 * (Supabase only offers this on paid plans; this does it for free).
 *
 * Never for the master password. Even five characters of its hash would
 * make a copied vault far quicker to guess, so it is only checked on the
 * device (useMasterPasswordWarning).
 *
 * `check` resolves to null when the caller may save, or to the message to show
 * instead. When the breach service can't be reached it resolves to null.
 */

function timesText(count: number): string {
  return count === 1 ? 'once' : `${count.toLocaleString('en-US')} times`
}

export function useBreachCheck() {
  const check = useCallback(async (password: string): Promise<string | null> => {
    const count = await breachCount(password)
    if (!count) return null
    return `This password appears ${timesText(count)} in known data breaches, so attackers try it early. Choose a different one.`
  }, [])

  return check
}
