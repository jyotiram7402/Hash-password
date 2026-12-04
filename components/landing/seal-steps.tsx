import { CipherDemo } from '@/components/landing/cipher-demo'

const STEPS = [
  {
    title: 'You type your master password on your device.',
    body: 'It is never sent to us, never stored, and never written to disk. It exists in the memory of your browser tab and nowhere else.',
  },
  {
    title: 'Argon2id stretches it into a key.',
    body: 'That is the dial you see turning: 64 MiB of memory and three passes, deliberately slow, so guessing it is expensive even for someone holding your encrypted data.',
  },
  {
    title: 'AES-256-GCM locks every entry.',
    body: 'Each item gets its own random IV and is tied to your account and to that item, so no entry can be swapped for another.',
  },
  {
    title: 'We store the locked result. Nothing else.',
    body: 'The database holds ciphertext, an IV and the time a row changed. No titles, no addresses, no usernames.',
  },
]

/** How it works: four numbered steps, and the live demo beside them to try it. */
export function SealSteps() {
  return (
    <section id="how-it-works" className="mx-auto w-full max-w-6xl scroll-mt-20 px-4 py-16 sm:px-6">
      <p className="text-sm font-semibold tracking-wide text-safe uppercase">How it works</p>
      <h2 className="plate mt-2 text-3xl text-ink sm:text-4xl">Locked before it leaves your hands</h2>

      <div className="mt-10 grid gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-start">
        <ol className="grid gap-4 sm:grid-cols-2">
          {STEPS.map((step, index) => (
            <li key={step.title} className="rounded-panel border border-line bg-surface p-5">
              <span
                aria-hidden="true"
                className="plate tabular inline-flex size-9 items-center justify-center rounded-full bg-primary text-base text-on-primary"
              >
                {index + 1}
              </span>
              <h3 className="plate-tight mt-3 text-base text-ink">{step.title}</h3>
              <p className="mt-1 text-sm text-ink-muted">{step.body}</p>
            </li>
          ))}
        </ol>

        <div>
          <h3 className="plate-tight mb-3 text-lg text-ink">Try it yourself</h3>
          <CipherDemo />
        </div>
      </div>
    </section>
  )
}
