import Link from 'next/link'
import {
  Dices,
  Download,
  Fingerprint,
  Gauge,
  LayoutGrid,
  Lock,
  Smartphone,
  Timer,
} from 'lucide-react'

const FEATURES = [
  {
    icon: LayoutGrid,
    title: 'Every login, one tap away',
    body: 'Your accounts as colourful tiles or a tidy list, searchable in an instant.',
  },
  {
    icon: Lock,
    title: 'Encrypted on your device',
    body: 'Your master password never leaves the browser tab you typed it into.',
  },
  {
    icon: Smartphone,
    title: 'Phone and computer',
    body: 'Installs like an app on your phone, and fills a wide screen on your desk.',
  },
  {
    icon: Dices,
    title: 'Password generator',
    body: 'Random strings or readable passphrases, with the real strength shown.',
  },
  {
    icon: Gauge,
    title: 'Vault health',
    body: 'Finds weak, reused and ageing passwords, and checks them against known breaches.',
  },
  {
    icon: Fingerprint,
    title: '2FA codes',
    body: 'Keeps your authenticator codes beside the login they belong to.',
  },
  {
    icon: Download,
    title: 'Import what you have',
    body: 'Brings passwords in from Chrome, Edge, Firefox, Safari, Bitwarden and more.',
  },
  {
    icon: Timer,
    title: 'Locks itself',
    body: 'Locks when you walk away and wipes copied passwords from the clipboard.',
  },
]

export function FeatureList() {
  return (
    <section id="features" className="mx-auto w-full max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <p className="text-sm font-semibold tracking-wide text-safe uppercase">Features</p>
      <h2 className="plate mt-2 text-3xl text-ink sm:text-4xl">Everything you need. Nothing you pay for.</h2>

      <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((feature) => (
          <li
            key={feature.title}
            className="rounded-panel border border-line bg-surface p-5 transition-colors hover:border-line-strong"
          >
            <span className="inline-flex size-10 items-center justify-center rounded-tile bg-surface-2 text-safe">
              <feature.icon aria-hidden="true" className="size-5" />
            </span>
            <h3 className="plate-tight mt-3 text-base text-ink">{feature.title}</h3>
            <p className="mt-1 text-sm text-ink-muted">{feature.body}</p>
          </li>
        ))}
      </ul>

      {/* Someone who has read this far has decided: don't make them scroll
          back to the top, or on past the questions, to act on it. */}
      <Link
        href="/signup"
        className="mt-10 inline-flex h-12 items-center rounded-btn bg-primary px-6 font-semibold text-on-primary transition-[filter] hover:brightness-110 active:brightness-95"
      >
        Create your free vault
      </Link>
    </section>
  )
}
