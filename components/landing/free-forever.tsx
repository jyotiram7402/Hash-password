import { BadgeCheck, CreditCard, Monitor, ShieldCheck } from 'lucide-react'
import { ITEM_LIMIT } from '@/lib/config'

/**
 * What "free" means here, plainly. Every line has to stay true: no trial, no
 * paid tier, no ads, no trackers. If any of that ever changes, change this.
 */

const POINTS = [
  {
    icon: BadgeCheck,
    title: 'No trial, no paid plan',
    body: 'Nothing runs out after 30 days and nothing is held back for a premium tier.',
  },
  {
    icon: CreditCard,
    title: 'No card to sign up',
    body: 'An email address and a password. That is the whole form.',
  },
  {
    icon: ShieldCheck,
    title: 'No ads, no trackers',
    body: 'Not one analytics script on any page. There is nothing to sell, and nobody watching.',
  },
  {
    icon: Monitor,
    title: 'Every device',
    body: `Phone, tablet and computer, in any modern browser, for up to ${ITEM_LIMIT.toLocaleString('en-US')} logins, cards and notes.`,
  },
]

export function FreeForever() {
  return (
    <section id="free" className="mx-auto w-full max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <div className="rounded-panel border border-line bg-surface p-6 sm:p-10">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center">
          <div>
            <p className="plate text-6xl text-brass sm:text-7xl">Free.</p>
            <h2 className="plate mt-2 text-3xl text-ink sm:text-4xl">Not free for now. Free.</h2>
            <p className="prose-measure mt-4 text-ink-muted">
              A password manager should not cost money to keep you safe. This one runs on free
              hosting and keeps nothing it could sell, so it can stay free.
            </p>
          </div>

          <ul className="grid gap-4 sm:grid-cols-2">
            {POINTS.map((point) => (
              <li key={point.title} className="rounded-panel border border-line bg-bg p-5">
                <span className="inline-flex size-10 items-center justify-center rounded-tile bg-surface-2 text-safe">
                  <point.icon aria-hidden="true" className="size-5" />
                </span>
                <h3 className="plate-tight mt-3 text-base text-ink">{point.title}</h3>
                <p className="mt-1 text-sm text-ink-muted">{point.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
