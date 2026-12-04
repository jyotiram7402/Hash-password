import { cn, stringHash } from '@/lib/utils'

/**
 * A site tile.
 *
 * Favicons and brand logos are never fetched: asking a third party for them
 * would tell that party exactly which sites a person holds accounts on. A
 * letter on a colour chosen by hashing the host is recognisable enough and
 * leaks nothing. The same colour is used for an item's tile in the grid, its
 * row in the list and its detail header, so it stays recognisable everywhere.
 *
 * The one deliberate exception to "design tokens only": these are content
 * colours, like the brand tiles in other password managers, and they look the
 * same in both themes. Each passes 4.5:1 against the white letter on it
 * (measured with the WCAG formula; the lowest is the gold, #9A6A00, at 4.7:1),
 * so they need no re-check when the theme changes. Re-measure before adding one.
 */

export const TILE_COLOURS = [
  '#5B3FD9', // violet
  '#1D1D1F', // ink
  '#0B63CE', // blue
  '#C8364F', // raspberry
  '#C04A00', // orange
  '#0F7B6C', // teal
  '#9A6A00', // gold
  '#2E7D32', // green
  '#A3307A', // magenta
  '#37474F', // slate
  '#00737D', // cyan
  '#283593', // indigo
] as const

/** The letter colour on every tile. */
export const TILE_TEXT = '#FFFFFF'

/** The tile colour for an item: host where there is one, otherwise its title. */
export function tileColour(seed: string): string {
  return TILE_COLOURS[stringHash(seed) % TILE_COLOURS.length] ?? TILE_COLOURS[0]
}

const SIZES = {
  sm: 'size-8 text-sm',
  md: 'size-10 text-base',
  lg: 'size-12 text-lg',
} as const

export interface MonogramProps {
  /** Host where there is one, otherwise the item title. */
  seed: string
  label: string
  size?: keyof typeof SIZES
  className?: string
}

export function Monogram({ seed, label, size = 'md', className }: MonogramProps) {
  const letter = (label.trim()[0] ?? '?').toUpperCase()

  return (
    <span
      aria-hidden="true"
      style={{ backgroundColor: tileColour(seed || label), color: TILE_TEXT }}
      className={cn(
        'plate inline-flex shrink-0 items-center justify-center rounded-tile select-none',
        SIZES[size],
        className,
      )}
    >
      {letter}
    </span>
  )
}
