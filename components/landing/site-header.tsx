import Link from 'next/link'
import { Logo } from '@/components/brand/logo'
import { APP_NAME } from '@/lib/config'
import { cn } from '@/lib/utils'
import { isSupabaseConfigured } from '@/lib/env'
import { createClient } from '@/lib/supabase/server'

/**
 * Public header. Signed-in visitors get "Open vault" instead of the sign-up
 * call to action, decided on the server with getClaims().
 *
 * Sticky, on a translucent surface, so the way in is always one tap away.
 * Section links appear as the width allows; on the narrowest phones only the
 * logo and the main button stay (the hero repeats "Sign in" just below).
 */

const NAV_LINK =
  'rounded-btn px-3 py-2 text-sm font-medium text-ink-muted transition-colors hover:text-ink'

export async function SiteHeader() {
  let signedIn = false
  if (isSupabaseConfigured) {
    try {
      const supabase = await createClient()
      const { data } = await supabase.auth.getClaims()
      signedIn = typeof data?.claims?.sub === 'string'
    } catch {
      signedIn = false
    }
  }

  return (
    <header className="safe-top sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-2 px-4 sm:gap-4 sm:px-6">
        <Link href="/" className="shrink-0 rounded-btn" aria-label={`${APP_NAME}, home`}>
          <Logo />
        </Link>

        <nav aria-label="Main" className="ml-auto flex items-center gap-1 sm:gap-2">
          <Link href="/#features" className={cn('hidden md:inline-flex', NAV_LINK)}>
            Features
          </Link>
          <Link href="/#how-it-works" className={cn('hidden md:inline-flex', NAV_LINK)}>
            How it works
          </Link>
          <Link href="/security" className={cn('hidden lg:inline-flex', NAV_LINK)}>
            Security
          </Link>
          <Link href="/generator" className={cn('hidden lg:inline-flex', NAV_LINK)}>
            Password generator
          </Link>

          {signedIn ? (
            <Link
              href="/vault"
              className="inline-flex h-11 items-center rounded-btn bg-primary px-4 text-sm font-semibold text-on-primary transition-[filter] hover:brightness-110 active:brightness-95"
            >
              Open vault
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="hidden h-11 items-center rounded-btn px-3 text-sm font-medium text-ink transition-colors hover:bg-surface-2 active:bg-line min-[380px]:inline-flex"
              >
                Sign in
              </Link>
              <Link
                href="/signup"
                className="inline-flex h-11 items-center rounded-btn bg-primary px-4 text-sm font-semibold text-on-primary transition-[filter] hover:brightness-110 active:brightness-95"
              >
                <span className="sm:hidden">Start free</span>
                <span className="hidden sm:inline">Get started free</span>
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  )
}
