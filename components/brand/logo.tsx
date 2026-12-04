import { APP_NAME } from '@/lib/config'
import { cn } from '@/lib/utils'

/**
 * The mark: a hash sign cut out of a rounded tile.
 *
 * The tile takes the current text colour (the brand green from `text-safe`),
 * and the hash is drawn in the page background colour, so it reads as cut out
 * of the tile in both themes: dark green with a light hash in light mode,
 * light green with a dark hash in dark mode. Tokens only, no fixed colours.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={cn('size-8 shrink-0', className)}
    >
      <rect x="2" y="2" width="60" height="60" rx="16" fill="currentColor" />
      <g className="stroke-bg" strokeWidth="6" strokeLinecap="round" fill="none">
        <line x1="27.5" y1="15" x2="23.5" y2="49" />
        <line x1="41.5" y1="15" x2="37.5" y2="49" />
        <line x1="17" y1="26" x2="49" y2="26" />
        <line x1="15" y1="38" x2="47" y2="38" />
      </g>
    </svg>
  )
}

export interface LogoProps {
  className?: string
  markClassName?: string
  /** Hide the wordmark and keep only the mark. */
  markOnly?: boolean
}

/**
 * When the name starts with "#", the wordmark sets that character in brass and
 * the rest in ink. Derived from APP_NAME, so a rename still needs no change here.
 */
function splitName(name: string): { accent: string; rest: string } {
  return name.startsWith('#') ? { accent: '#', rest: name.slice(1) } : { accent: '', rest: name }
}

/** The name as text, with the accent applied. `className` sets size and weight. */
export function Wordmark({ className }: { className?: string }) {
  const { accent, rest } = splitName(APP_NAME)
  return (
    <span className={cn('plate text-ink', className)}>
      {accent ? <span className="text-brass">{accent}</span> : null}
      {rest}
    </span>
  )
}

export function Logo({ className, markClassName, markOnly = false }: LogoProps) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-safe', className)}>
      <LogoMark className={markClassName} />
      {markOnly ? <span className="sr-only">{APP_NAME}</span> : <Wordmark className="text-xl" />}
    </span>
  )
}
