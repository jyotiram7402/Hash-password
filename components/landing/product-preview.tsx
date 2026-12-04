import { LayoutGrid, Lock, Search, Star } from 'lucide-react'
import { TILE_COLOURS, TILE_TEXT } from '@/components/vault/monogram'
import { LogoMark } from '@/components/brand/logo'

/**
 * A drawing of the app for the home page: a laptop with the tile grid and a
 * phone with the icon grid, built from the same colours as the real tiles.
 *
 * Decorative only (hidden from screen readers), with no screenshots and no
 * real brands: the names are generic, so nothing here pretends to be someone
 * else's logo, and the page stays free of images to download.
 */

const SAMPLES = [
  { name: 'Email', colour: TILE_COLOURS[2] },
  { name: 'Bank', colour: TILE_COLOURS[7] },
  { name: 'Shopping', colour: TILE_COLOURS[4] },
  { name: 'Streaming', colour: TILE_COLOURS[3] },
  { name: 'Work', colour: TILE_COLOURS[1] },
  { name: 'Cloud', colour: TILE_COLOURS[11] },
  { name: 'Social', colour: TILE_COLOURS[0] },
  { name: 'Travel', colour: TILE_COLOURS[5] },
] as const

function LaptopPreview() {
  return (
    <div className="overflow-hidden rounded-panel border border-line bg-surface shadow-overlay">
      {/* Window bar */}
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <span className="size-2.5 rounded-full bg-line-strong" />
        <span className="size-2.5 rounded-full bg-line-strong" />
        <span className="size-2.5 rounded-full bg-line-strong" />
      </div>

      <div className="flex">
        {/* Sidebar */}
        <div className="hidden w-28 shrink-0 flex-col gap-2 border-r border-line p-3 md:flex">
          <span className="flex items-center gap-1.5 text-safe">
            <LogoMark className="size-5" />
            <span className="h-2 w-12 rounded-full bg-line-strong" />
          </span>
          <span className="mt-2 h-2 w-16 rounded-full bg-primary/70" />
          <span className="h-2 w-14 rounded-full bg-line" />
          <span className="h-2 w-12 rounded-full bg-line" />
          <span className="h-2 w-16 rounded-full bg-line" />
        </div>

        <div className="min-w-0 flex-1 p-3">
          {/* Search bar */}
          <div className="flex items-center gap-2">
            <span className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-field border border-line-strong bg-bg px-2">
              <Search className="size-3 text-ink-muted" />
              <span className="h-1.5 w-20 rounded-full bg-line" />
            </span>
            <LayoutGrid className="size-4 text-ink" />
            <span className="h-7 w-12 rounded-btn bg-primary" />
          </div>

          {/* Tiles */}
          <div className="mt-3 grid grid-cols-4 gap-2">
            {SAMPLES.map((sample, index) => (
              <div key={sample.name} className="overflow-hidden rounded-tile border border-line bg-bg">
                <div
                  className="relative flex aspect-[16/10] items-center justify-center"
                  style={{ backgroundColor: sample.colour, color: TILE_TEXT }}
                >
                  <span className="plate truncate px-1 text-[0.7rem] sm:text-xs">{sample.name}</span>
                  {index === 1 ? (
                    <Star className="absolute top-1 right-1 size-2.5 fill-current" />
                  ) : null}
                </div>
                <div className="space-y-1 px-1.5 py-1.5">
                  <span className="block h-1.5 w-3/4 rounded-full bg-line-strong" />
                  <span className="block h-1.5 w-1/2 rounded-full bg-line" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function PhonePreview() {
  return (
    <div className="w-40 rounded-[1.6rem] border-4 border-ink/80 bg-surface p-2.5 shadow-overlay sm:w-44">
      <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-line-strong" />
      <div className="flex items-center justify-between px-0.5">
        <span className="plate-tight text-[0.7rem] text-ink">Logins</span>
        <Lock className="size-3 text-ink-muted" />
      </div>
      <div className="mt-2 grid grid-cols-3 gap-x-1.5 gap-y-2">
        {SAMPLES.slice(0, 6).map((sample) => (
          <div key={sample.name} className="flex flex-col items-center gap-0.5">
            <span
              className="plate flex aspect-square w-full items-center justify-center rounded-lg text-sm"
              style={{ backgroundColor: sample.colour, color: TILE_TEXT }}
            >
              {sample.name[0]}
            </span>
            <span className="w-full truncate text-center text-[0.55rem] text-ink-muted">
              {sample.name}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ProductPreview() {
  return (
    <div aria-hidden="true" className="relative mx-auto w-full max-w-xl select-none">
      {/* Phones: the phone alone, centred. Larger screens: laptop with the phone in front. */}
      <div className="flex justify-center sm:hidden">
        <PhonePreview />
      </div>
      <div className="hidden pb-10 sm:block sm:pr-12">
        <LaptopPreview />
        <div className="absolute right-0 bottom-0">
          <PhonePreview />
        </div>
      </div>
    </div>
  )
}
