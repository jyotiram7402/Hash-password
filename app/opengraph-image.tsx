import { ImageResponse } from 'next/og'
import { APP_NAME, APP_PROMISE, APP_TAGLINE } from '@/lib/config'
import { HashMark } from '@/lib/brand/app-icon'

export const alt = `${APP_NAME} — ${APP_TAGLINE}`
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const BG = '#0F1513'
const SAFE = '#2E4A3F'
const INK = '#E5EAE4'
const MUTED = '#97A49C'
const BRASS = '#D6A54E'
const ENAMEL = '#F5F7F2'

export default function OpengraphImage() {
  const accent = APP_NAME.startsWith('#') ? '#' : ''
  const rest = accent ? APP_NAME.slice(1) : APP_NAME

  return new ImageResponse(
    (
      <div
        style={{
          width: size.width,
          height: size.height,
          display: 'flex',
          alignItems: 'center',
          gap: 72,
          padding: 80,
          background: BG,
        }}
      >
        <div
          style={{
            width: 260,
            height: 260,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 64,
            background: SAFE,
          }}
        >
          <HashMark size={170} color={ENAMEL} />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 700 }}>
          <div style={{ display: 'flex', fontSize: 88, fontWeight: 700, color: INK }}>
            {accent ? <span style={{ color: BRASS }}>{accent}</span> : null}
            <span>{rest}</span>
          </div>
          <div
            style={{
              display: 'flex',
              marginTop: 20,
              fontSize: 42,
              lineHeight: 1.25,
              color: MUTED,
            }}
          >
            {APP_TAGLINE}
          </div>
          <div style={{ display: 'flex', marginTop: 32, fontSize: 30, color: BRASS }}>
            {APP_PROMISE}
          </div>
        </div>
      </div>
    ),
    size,
  )
}
