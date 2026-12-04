import Link from 'next/link'
import { APP_PROMISE } from '@/lib/config'
import { SiteHeader } from '@/components/landing/site-header'
import { SiteFooter } from '@/components/landing/site-footer'
import { Hero } from '@/components/landing/hero'
import { TrustFacts } from '@/components/landing/trust-facts'
import { FreeForever } from '@/components/landing/free-forever'
import { FeatureList } from '@/components/landing/feature-list'
import { SealSteps } from '@/components/landing/seal-steps'
import { Faq } from '@/components/landing/faq'

export default function HomePage() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-btn focus:bg-surface focus:px-4 focus:py-2 focus:text-ink focus:shadow-overlay"
      >
        Skip to main content
      </a>

      <SiteHeader />

      <main id="main">
        <Hero />
        <TrustFacts />
        <FeatureList />
        <FreeForever />
        <SealSteps />
        <Faq />

        {/* Last call: the brand colour, full width of the content column. */}
        <section className="mx-auto w-full max-w-6xl px-4 pt-4 pb-8 sm:px-6">
          <div className="relative overflow-hidden rounded-panel bg-primary px-6 py-12 text-center sm:px-10 sm:py-16">
            <h2 className="plate text-3xl text-on-primary sm:text-4xl">
              Start remembering just one password
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-on-primary/85">
              Setting up takes about a minute: an account, a master password, and a Recovery Key you
              keep somewhere safe. {APP_PROMISE}
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Link
                href="/signup"
                className="inline-flex h-12 w-full items-center justify-center rounded-btn bg-on-primary px-6 font-semibold text-primary transition-[filter] hover:brightness-95 active:brightness-90 sm:w-auto"
              >
                Create your free vault
              </Link>
              <Link
                href="/login"
                className="inline-flex h-12 w-full items-center justify-center rounded-btn border border-on-primary/40 px-6 font-semibold text-on-primary transition-colors hover:bg-on-primary/10 sm:w-auto"
              >
                I already have one
              </Link>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  )
}
