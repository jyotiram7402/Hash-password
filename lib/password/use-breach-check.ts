'use client'

import { useCallback, useRef } from 'react'
import { breachCount } from '@/lib/password/hibp'

/**
 * Check a new password against known breaches before it is saved.
 *
 * Two policies, because the two passwords are treated differently on purpose:
 *  - 'block', for the sign-in password: a password from a breach list is the
 *    first thing every credential-stuffing tool tries, so it is refused
 *    (Supabase only offers this on paid plans; this does it for free).
 *  - 'warn', for the master password: its rules are deliberately permissive
 *    (see CLAUDE.md), so a breached one is warned about once, and pressing the
 *    button again with the same password goes ahead.
 *
 * `check` resolves to null when the caller may save, or to the message to show
 * instead. When the breach service can't be reached it resolves to null.
 */
export type BreachPolicy = 'block' | 'warn'

function timesText(count: number): string {
  return count === 1 ? 'once' : `${count.toLocaleString('en-US')} times`
}

export function useBreachCheck(policy: BreachPolicy) {
  // The one password the person has already been warned about and chose to keep.
  const acceptedRef = useRef<string | null>(null)

  const check = useCallback(
    async (password: string): Promise<string | null> => {
      if (policy === 'warn' && acceptedRef.current === password) return null

      const count = await breachCount(password)
      if (!count) return null

      if (policy === 'block') {
        return `This password appears ${timesText(count)} in known data breaches, so attackers try it early. Choose a different one.`
      }
      acceptedRef.current = password
      return `This password appears ${timesText(count)} in known data breaches. Anyone who copied your encrypted vault would try it early. Choose a different one, or press the button again to use it anyway.`
    },
    [policy],
  )

  return check
}
