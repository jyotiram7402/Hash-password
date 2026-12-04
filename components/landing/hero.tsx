import Link from 'next/link'
import { CircleCheck, Sparkles } from 'lucide-react'
import { APP_TAGLINE } from '@/lib/config'
import { TAP_TARGET, cn } from '@/lib/utils'
import { ProductPreview } from '@/components/landing/product-preview'

/**
 * The first screen: the slogan, what it costs (nothing), and a drawing of
 * the app. Two columns from `lg`, stacked on phones with the drawing last.
 */

const REASSURANCES = ['No credit card', 'No ads or trackers', 'Phone and computer']

/**
 * The slogan with the word "password" set in brass, when it contains it.
 * Built from APP_TAGLINE, so a new slogan still renders, just without the accent.
 */
function Headline() {
  const word = 'password'
  const at = APP_TAGLINE.indexOf(word)
  if (at < 0) return <>{APP_TAGLINE}</>
  return (
    <>
      {APP_TAGLINE.slice(0, at)}
      <span className="text-brass">{word}</span>
      {APP_TAGLINE.slice(at + word.length)}
    </>
  )
}

export function Hero() {
  return (
    <section className="relative overflow-hidden">
      {/* Soft brand-coloured light behind the first screen. Decorative. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 -right-24 size-[28rem] rounded-full bg-brass/15 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-40 -left-32 size-[24rem] rounded-full bg-safe/15 blur-3xl"
      />

      <div className="relative mx-auto grid w-full max-w-6xl items-center gap-12 px-4 pt-12 pb-16 sm:px-6 sm:pt-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10 lg:pt-20 lg:pb-24">
        <div className="anim-rise">
          <p className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-ink">
            <Sparkles aria-hidden="true" className="size-4 text-brass" />
            100% free, forever
          </p>

          <h1 className="plate mt-5 text-4xl leading-[1.05] text-ink sm:text-5xl lg:text-6xl">
            <Headline />
          </h1>

          <p className="prose-measure mt-5 text-lg text-ink-muted">
            Keep every login, card and note in one place, locked on your own device before anything
            is saved. Remember one master password. We take care of the rest.
          </p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/signup"
              className="inline-flex h-12 items-center justify-center rounded-btn bg-primary px-6 font-semibold text-on-primary transition-[filter] hover:brightness-110 active:brightness-95"
            >
              Create your free vault
            </Link>
            <Link
              href="/#how-it-works"
              className="inline-flex h-12 items-center justify-center rounded-btn border border-line-strong bg-surface px-6 font-semibold text-ink transition-colors hover:bg-surface-2 active:bg-line"
            >
              See how it works
            </Link>
          </div>

          {/* The gap above and below keeps this link's invisible tap area clear
              of the buttons and the list around it. */}
          <p className="mt-6 text-sm text-ink-muted">
            Already have an account?{' '}
            <Link
              href="/login"
              className={cn('font-medium text-safe underline underline-offset-2', TAP_TARGET)}
            >
              Sign in
            </Link>
          </p>

          <ul className="mt-7 flex flex-wrap gap-x-5 gap-y-2">
            {REASSURANCES.map((line) => (
              <li key={line} className="inline-flex items-center gap-1.5 text-sm text-ink-muted">
                <CircleCheck aria-hidden="true" className="size-4 text-ok" />
                {line}
              </li>
            ))}
          </ul>
        </div>

        <ProductPreview />
      </div>
    </section>
  )
}
