/**
 * Receives Content Security Policy violation reports and writes one compact
 * line per report to the server log (Vercel → the project → Logs). Nothing is
 * stored, nothing is sent anywhere else, and the response is always 204.
 *
 * This route never sees vault data: a report describes what the browser
 * blocked, not what was on the page. Even so, only a few fields are kept, and
 * each is trimmed — addresses to their origin, page paths without their query
 * — and the `script-sample` field (the first characters of a blocked inline
 * script, which could be anything the page held) is never read at all.
 *
 * Reports caused by browser extensions are dropped: they say nothing about
 * this site and would bury the ones that do.
 */

// Larger bodies are not reports from a browser.
const MAX_BODY_BYTES = 16 * 1024
const MAX_REPORTS = 20

interface Violation {
  directive: string
  blocked: string
  page: string
  source: string
  line: number | null
  disposition: string
}

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** An address cut down to its origin, or a keyword such as "inline" or "eval". */
function origin(value: unknown): string {
  const raw = text(value, 2048)
  if (!raw) return ''
  if (!raw.includes(':')) return raw.slice(0, 40)
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : `${url.protocol}`
  } catch {
    return raw.slice(0, 40)
  }
}

/** A page address cut down to its path. */
function path(value: unknown): string {
  const raw = text(value, 2048)
  if (!raw) return ''
  try {
    return new URL(raw).pathname.slice(0, 200)
  } catch {
    return ''
  }
}

const EXTENSION = /^(chrome|moz|safari|safari-web|ms-browser)-extension:/

/** One report, from either format, or null if it isn't a usable one. */
function readReport(record: Record<string, unknown>): Violation | null {
  const blockedRaw = text(record['blocked-uri'] ?? record.blockedURL, 2048)
  const sourceRaw = text(record['source-file'] ?? record.sourceFile, 2048)
  if (EXTENSION.test(blockedRaw) || EXTENSION.test(sourceRaw)) return null

  const lineValue = record['line-number'] ?? record.lineNumber
  return {
    directive: text(record['effective-directive'] ?? record.effectiveDirective ?? record['violated-directive'], 60),
    blocked: origin(blockedRaw),
    page: path(record['document-uri'] ?? record.documentURL),
    source: origin(sourceRaw),
    line: typeof lineValue === 'number' && Number.isFinite(lineValue) ? lineValue : null,
    disposition: text(record.disposition, 20),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Two shapes arrive: `{"csp-report": {...}}` (report-uri, Firefox and Safari)
 * and `[{"type": "csp-violation", "body": {...}}, ...]` (report-to, Chromium).
 */
function violations(parsed: unknown): Violation[] {
  const found: Violation[] = []
  if (isRecord(parsed) && isRecord(parsed['csp-report'])) {
    const report = readReport(parsed['csp-report'])
    if (report) found.push(report)
  } else if (Array.isArray(parsed)) {
    for (const entry of parsed.slice(0, MAX_REPORTS)) {
      if (isRecord(entry) && entry.type === 'csp-violation' && isRecord(entry.body)) {
        const report = readReport(entry.body)
        if (report) found.push(report)
      }
    }
  }
  return found
}

export async function POST(request: Request): Promise<Response> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 })
  }

  let body = ''
  try {
    body = await request.text()
  } catch {
    return new Response(null, { status: 204 })
  }
  if (body.length > MAX_BODY_BYTES) return new Response(null, { status: 413 })

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return new Response(null, { status: 204 })
  }

  for (const violation of violations(parsed)) {
    // One line, easy to search for in the Vercel logs.
    console.warn(`csp-violation ${JSON.stringify(violation)}`)
  }
  return new Response(null, { status: 204 })
}
