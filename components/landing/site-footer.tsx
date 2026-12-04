import Link from 'next/link'
import { APP_PROMISE, APP_TAGLINE, REPO_URL } from '@/lib/config'
import { TAP_TARGET, cn } from '@/lib/utils'
import { Logo } from '@/components/brand/logo'

const FOOTER_LINK = cn('text-sm text-ink-muted transition-colors hover:text-ink', TAP_TARGET)

export function SiteFooter() {
  return (
    <footer className="mt-12 border-t border-line bg-surface">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 pt-10 pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div className="max-w-sm">
          <Link href="/" className="inline-flex rounded-btn">
            <Logo />
          </Link>
          <p className="mt-3 text-sm text-ink">{APP_TAGLINE}</p>
          <p className="mt-1 text-sm text-ink-muted">{APP_PROMISE}</p>
        </div>

        {/* The taller row gap on touch screens keeps the tap areas apart when
            the links wrap onto a second line. */}
        <nav
          aria-label="Footer"
          className="flex flex-wrap items-center gap-x-6 gap-y-3 pointer-coarse:gap-y-6 sm:max-w-md sm:justify-end"
        >
          <Link href="/#features" className={FOOTER_LINK}>
            Features
          </Link>
          <Link href="/#free" className={FOOTER_LINK}>
            Why it’s free
          </Link>
          <Link href="/security" className={FOOTER_LINK}>
            Security
          </Link>
          <Link href="/privacy" className={FOOTER_LINK}>
            Privacy
          </Link>
          <Link href="/generator" className={FOOTER_LINK}>
            Password generator
          </Link>
          {REPO_URL ? (
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={FOOTER_LINK}>
              Source code
            </a>
          ) : null}
        </nav>
      </div>
    </footer>
  )
}
