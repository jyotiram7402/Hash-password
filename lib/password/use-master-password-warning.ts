'use client'

import { useCallback, useRef } from 'react'
import { estimateStrength } from '@/lib/password/strength'

/**
 * One warning before a very weak master password is saved, worked out on
 * this device alone. Used by setup, Settings → Master password and recovery.
 *
 * The master password is never sent to Have I Been Pwned, unlike the sign-in
 * password (useBreachCheck). That request carries the first five characters
 * of the password's unsalted SHA-1, plus the browser's IP address and the
 * deployment's origin. For a master password that is in no breach, those 20
 * bits would let anyone holding a log of the request and a copy of the
 * keyset rule out all but one guess in a million before running Argon2id at
 * all: the very shortcut the KDF and the per-user salt exist to deny.
 *
 * So the check is the one the strength meter already makes, the common
 * passwords list included: a "Very weak" rating gets the warning. The rules
 * stay permissive by the owner's decision (CLAUDE.md), so pressing the button
 * again with the same password goes ahead.
 */
export function useMasterPasswordWarning(email: string | null) {
  // The one password the person has already been warned about and chose to keep.
  const acceptedRef = useRef<string | null>(null)

  return useCallback(
    (password: string): string | null => {
      if (acceptedRef.current === password) return null
      if (estimateStrength(password, { email: email ?? undefined }).score > 0) return null
      acceptedRef.current = password
      return 'Attackers try passwords like this first, so anyone who copied your encrypted vault could guess it quickly. Choose a different one, or press the button again to use it anyway.'
    },
    [email],
  )
}
