import { ImageResponse } from 'next/og'

/**
 * The app icon, generated in code.
 *
 * No raster images are committed to this repository, so every PNG the manifest
 * needs is drawn here with plain boxes and rounded corners — shapes that the
 * renderer behind next/og handles without needing a font file.
 *
 * The mark is a hash sign: two horizontal bars and two vertical bars tilted
 * like an italic "#", in enamel on the brand green.
 *
 * Maskable icons keep the mark inside the central area on a full-bleed
 * background, so platforms that crop to a circle or a squircle never clip it.
 */

const SAFE = '#2E4A3F'
const ENAMEL = '#F5F7F2'

export function renderAppIcon(size: number, opts: { maskable?: boolean } = {}): ImageResponse {
  const maskable = opts.maskable === true
  // The hash fills 58% of a maskable icon (inside the safe zone) and 66% of a normal one.
  const mark = size * (maskable ? 0.58 : 0.66)

  return new ImageResponse(
    (
      <div
        style={{
          width: size,
          height: size,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: SAFE,
          borderRadius: maskable ? 0 : size * 0.22,
        }}
      >
        <HashMark size={mark} color={ENAMEL} />
      </div>
    ),
    { width: size, height: size },
  )
}

/** A hash sign drawn with four bars, `size` pixels square. Shared with the social image. */
export function HashMark({ size, color }: { size: number; color: string }) {
  const bar = size * 0.15
  const vertical = {
    position: 'absolute' as const,
    top: 0,
    width: bar,
    height: size,
    borderRadius: bar,
    background: color,
    transform: 'rotate(12deg)',
  }
  const horizontal = {
    position: 'absolute' as const,
    height: bar,
    width: size * 0.94,
    borderRadius: bar,
    background: color,
  }

  return (
    <div style={{ position: 'relative', display: 'flex', width: size, height: size }}>
      <div style={{ ...vertical, left: size * 0.31 - bar / 2 }} />
      <div style={{ ...vertical, left: size * 0.69 - bar / 2 }} />
      <div style={{ ...horizontal, left: size * 0.05, top: size * 0.33 - bar / 2 }} />
      <div style={{ ...horizontal, left: size * 0.01, top: size * 0.67 - bar / 2 }} />
    </div>
  )
}
