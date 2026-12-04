import { SUPABASE_URL } from '@/lib/env'

/** Where browsers send a report each time the policy blocks something. */
export const CSP_REPORT_PATH = '/api/csp-report'

/** The name the `report-to` directive and the Reporting-Endpoints header share. */
export const CSP_REPORT_GROUP = 'csp-endpoint'

export function buildContentSecurityPolicy(nonce: string): string {
  const isDev = process.env.NODE_ENV === 'development'
  let supabaseOrigin = ''
  try {
    if (SUPABASE_URL) supabaseOrigin = new URL(SUPABASE_URL).origin
  } catch {
    supabaseOrigin = ''
  }
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    ['connect-src', "'self'", supabaseOrigin, 'https://api.pwnedpasswords.com'].filter(Boolean).join(' '),
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    // Blocking stays silent to the visitor; these let the owner see it in the
    // Vercel logs. report-uri for Firefox and Safari, report-to for Chromium
    // (which then ignores report-uri). Same origin, so form-action and
    // connect-src don't need to allow anything new.
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ]
  if (!isDev) directives.push('upgrade-insecure-requests')
  return directives.join('; ')
}
