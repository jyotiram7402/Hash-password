import type { SupabaseBrowserClient } from '@/lib/supabase/client'

/**
 * Checking a two-factor code against more than one authenticator.
 *
 * An account can have backup authenticators (Settings → Two-factor), and the
 * person may not know which one they have to hand, so a code is tried against
 * each in turn until one accepts it. Used by the sign-in step (MfaChallenge)
 * and before removing an authenticator, where only the ones being kept count.
 *
 * A code that one of them accepts also moves this session onto that
 * authenticator: GoTrue records which factor a session was verified with, and
 * removing a factor drops the sessions verified with it back to aal1.
 */

/** GoTrue's answer when too many codes were tried: stop rather than spend more. */
export function isRateLimited(error: { status?: number; code?: string; message?: string }): boolean {
  return (
    error.status === 429 ||
    (error.code ?? '').includes('rate_limit') ||
    (error.message ?? '').toLowerCase().includes('rate limit')
  )
}

export type CodeCheck = 'verified' | 'wrong' | 'rate-limited'

/** Try `code` against each of these verified factors, in the order given, until one accepts it. */
export async function verifyCodeWithAny(
  supabase: SupabaseBrowserClient,
  factorIds: readonly string[],
  code: string,
): Promise<CodeCheck> {
  for (const factorId of factorIds) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code })
    if (!error) return 'verified'
    if (isRateLimited(error)) return 'rate-limited'
  }
  return 'wrong'
}
