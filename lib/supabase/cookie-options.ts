/**
 * Attributes for the Supabase auth cookies, shared by the browser client, the
 * server client and the proxy so all three write the same thing.
 *
 * `@supabase/ssr` sets Path, SameSite=Lax and a long Max-Age by default but
 * not Secure. HSTS already keeps these cookies off plain HTTP on Vercel; this
 * makes the cookie itself say so, in production. SameSite must stay Lax: the
 * OAuth and email-link returns are cross-site top-level GETs that need the
 * session and PKCE cookies sent with them. No HttpOnly — the browser client
 * has to read them, which SECURITY.md documents.
 */
export const AUTH_COOKIE_OPTIONS = {
  path: '/',
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
}
