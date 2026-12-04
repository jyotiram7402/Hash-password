import { fromBase64, fromBase64Url, toBase64, toBase64Url, toBytes, utf8Decode, utf8Encode } from '@/lib/crypto/bytes'
import { IV_BYTES, PAD_BLOCK, shareAad } from '@/lib/crypto/constants'
import { randomBytes } from '@/lib/crypto/random'

/**
 * Share links: one item's chosen fields, sealed under a key that exists only
 * in the link.
 *
 * The key is 32 random bytes, written into the URL fragment (after "#").
 * Browsers never send the fragment to a server, so the database holds only
 * ciphertext it cannot open, and the link alone is the secret. The AAD binds
 * the ciphertext to its share id, so it can't be moved to another link.
 *
 * The payload is padded like vault items, so the stored size says nothing
 * about how long the password is.
 */

const SHARE_KEY_BYTES = 32

export interface SharePayload {
  v: 1
  title: string
  url?: string
  username?: string
  password?: string
  notes?: string
}

export class ShareOpenError extends Error {
  constructor() {
    super('This link can’t be opened. It may be incomplete: copy the whole link, including everything after the # sign.')
    this.name = 'ShareOpenError'
  }
}

function pad(json: string): Uint8Array<ArrayBuffer> {
  const length = utf8Encode(json).length
  const remainder = length % PAD_BLOCK
  return utf8Encode(remainder === 0 ? json : json + ' '.repeat(PAD_BLOCK - remainder))
}

function isOptionalString(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= max)
}

/** Validate and copy field by field, so nothing undeclared survives. */
export function sanitizeSharePayload(value: unknown): SharePayload | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (record.v !== 1 || typeof record.title !== 'string' || record.title.length > 200) return null
  if (
    !isOptionalString(record.url, 2048) ||
    !isOptionalString(record.username, 500) ||
    !isOptionalString(record.password, 1000) ||
    !isOptionalString(record.notes, 20000)
  ) {
    return null
  }
  const payload: SharePayload = { v: 1, title: record.title }
  if (typeof record.url === 'string') payload.url = record.url
  if (typeof record.username === 'string') payload.username = record.username
  if (typeof record.password === 'string') payload.password = record.password
  if (typeof record.notes === 'string') payload.notes = record.notes
  return payload
}

async function importShareKey(raw: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [usage])
}

/** Seal a payload for a new share. Returns the row's fields and the key for the link. */
export async function sealShare(
  shareId: string,
  payload: SharePayload,
): Promise<{ ciphertext: string; iv: string; keyText: string }> {
  const clean = sanitizeSharePayload(payload)
  if (!clean) throw new Error('That can’t be shared.')

  const raw = randomBytes(SHARE_KEY_BYTES)
  const key = await importShareKey(raw, 'encrypt')
  const iv = randomBytes(IV_BYTES)
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8Encode(shareAad(shareId)) },
    key,
    pad(JSON.stringify(clean)),
  )
  const result = {
    ciphertext: toBase64(toBytes(sealed)),
    iv: toBase64(iv),
    keyText: toBase64Url(raw),
  }
  raw.fill(0)

  // Same insurance as items: open it again before anyone depends on it.
  const check = await openShare(shareId, result.ciphertext, result.iv, result.keyText)
  if (JSON.stringify(check) !== JSON.stringify(clean)) {
    throw new Error('The link failed its safety check and was not created. Try again.')
  }
  return result
}

/** Open a share with the key from the link. Throws ShareOpenError on any problem. */
export async function openShare(
  shareId: string,
  ciphertext: string,
  iv: string,
  keyText: string,
): Promise<SharePayload> {
  let json: string
  try {
    const raw = fromBase64Url(keyText)
    if (raw.length !== SHARE_KEY_BYTES) throw new ShareOpenError()
    const key = await importShareKey(raw, 'decrypt')
    raw.fill(0)
    const opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(iv), additionalData: utf8Encode(shareAad(shareId)) },
      key,
      fromBase64(ciphertext),
    )
    json = utf8Decode(toBytes(opened))
  } catch {
    throw new ShareOpenError()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new ShareOpenError()
  }
  const payload = sanitizeSharePayload(parsed)
  if (!payload) throw new ShareOpenError()
  return payload
}
