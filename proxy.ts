import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/proxy'
import { CSP_REPORT_GROUP, CSP_REPORT_PATH, buildContentSecurityPolicy } from '@/lib/security/csp'

export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const csp = buildContentSecurityPolicy(nonce)
  const { response, userId } = await updateSession(request, {
    'x-nonce': nonce,
    'Content-Security-Policy': csp,
  })

  const { pathname, search } = request.nextUrl
  const isVault = pathname === '/vault' || pathname.startsWith('/vault/')

  if (isVault && !userId) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = `?next=${encodeURIComponent(pathname + search)}`
    return carrySession(response, NextResponse.redirect(url))
  }
  if (userId && (pathname === '/login' || pathname === '/signup')) {
    const url = request.nextUrl.clone()
    url.pathname = '/vault'
    url.search = ''
    return carrySession(response, NextResponse.redirect(url))
  }

  response.headers.set('Content-Security-Policy', csp)
  // Pairs with `report-to` in the policy. An absolute URL on this origin.
  response.headers.set(
    'Reporting-Endpoints',
    `${CSP_REPORT_GROUP}="${request.nextUrl.origin}${CSP_REPORT_PATH}"`,
  )
  if (isVault) response.headers.set('Cache-Control', 'private, no-store')
  return response
}

// Copy refreshed auth cookies and cache headers onto a different response.
function carrySession(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((cookie) => to.cookies.set(cookie))
  for (const header of ['cache-control', 'expires', 'pragma']) {
    const value = from.headers.get(header)
    if (value) to.headers.set(header, value)
  }
  return to
}

export const config = {
  matcher: [
    {
      source:
        // api/csp-report is skipped: browsers post to it without cookies, so
        // a session check would only cost a call per report.
        '/((?!_next/static|_next/image|pwa/|api/csp-report|favicon.ico|icon.svg|apple-icon|opengraph-image|manifest.webmanifest|robots.txt|sw.js|offline.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|js|css|map)$).*)',
      // Router prefetches fetch RSC payloads, not documents, and the vault's
      // Server Components hold nothing sensitive, so skipping them is safe.
      // A browser's own `Purpose: prefetch` can be a whole document that is
      // then shown as-is, so those are NOT skipped: they get the CSP and the
      // sign-in check like any other page load.
      missing: [{ type: 'header', key: 'next-router-prefetch' }],
    },
  ],
}
