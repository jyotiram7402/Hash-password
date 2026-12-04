import { bytesEqual, fromBase64, toBase64, toBytes, toHex, utf8Encode } from '@/lib/crypto/bytes'
import {
  IV_BYTES,
  emergencyKekInfo,
  emergencyReleaseAad,
  emergencyVaultKeyAad,
  identityKeyAad,
} from '@/lib/crypto/constants'
import { hkdfAesKey } from '@/lib/crypto/kdf'
import { randomBytes } from '@/lib/crypto/random'

/**
 * Emergency access, without the server ever holding a usable key.
 *
 * Every trusted contact has an ECDH P-256 key pair (their "identity"). The
 * public half is stored as it is; the private half is sealed with the
 * contact's own vault key, so only they can use it, and only while their
 * vault is unlocked.
 *
 * To give a contact emergency access, the grantor makes a one-off key pair,
 * agrees a secret with the contact's public key (ECDH), stretches it with
 * HKDF and wraps their own vault key under it. The contact later agrees the
 * same secret with their private key and the one-off public key, and unwraps.
 * The server stores the wrapped key, but has neither private key.
 *
 * The one thing the server could do is hand the grantor its own public key
 * instead of the contact's. That is what the fingerprint is for: the grantor
 * compares it with what the contact sees before confirming.
 */

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const

export interface SealedIdentity {
  publicKey: string
  privateKey: string
  privateKeyIv: string
}

/** A new identity key pair, its private half sealed with the owner's vault key. */
export async function createIdentity(vaultKey: CryptoKey, userId: string): Promise<SealedIdentity> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])
  const publicKey = toBytes(await crypto.subtle.exportKey('spki', pair.publicKey))
  const privateKey = toBytes(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  try {
    const sealed = await sealIdentityPrivateKey(vaultKey, userId, privateKey)
    // Prove it opens again before anyone depends on it.
    const reopened = await openIdentityPrivateKeyBytes(vaultKey, userId, sealed.ciphertext, sealed.iv)
    reopened.fill(0)
    return { publicKey: toBase64(publicKey), privateKey: sealed.ciphertext, privateKeyIv: sealed.iv }
  } finally {
    privateKey.fill(0)
  }
}

/** Seal raw PKCS#8 bytes of an identity private key with a vault key. */
export async function sealIdentityPrivateKey(
  vaultKey: CryptoKey,
  userId: string,
  pkcs8: Uint8Array<ArrayBuffer>,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = randomBytes(IV_BYTES)
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8Encode(identityKeyAad(userId)) },
    vaultKey,
    pkcs8,
  )
  return { ciphertext: toBase64(toBytes(sealed)), iv: toBase64(iv) }
}

/** The raw PKCS#8 bytes back. Callers zero them when done. */
export async function openIdentityPrivateKeyBytes(
  vaultKey: CryptoKey,
  userId: string,
  ciphertext: string,
  iv: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const opened = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(iv), additionalData: utf8Encode(identityKeyAad(userId)) },
    vaultKey,
    fromBase64(ciphertext),
  )
  return toBytes(opened)
}

/**
 * For key rotation: the same private key, opened with the old vault key and
 * sealed with the new one, then opened again with the new one to prove it.
 */
export async function resealIdentityPrivateKey(
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
  userId: string,
  ciphertext: string,
  iv: string,
): Promise<{ ciphertext: string; iv: string }> {
  const bytes = await openIdentityPrivateKeyBytes(oldVaultKey, userId, ciphertext, iv)
  try {
    const sealed = await sealIdentityPrivateKey(newVaultKey, userId, bytes)
    const reopened = await openIdentityPrivateKeyBytes(newVaultKey, userId, sealed.ciphertext, sealed.iv)
    const same = bytesEqual(reopened, bytes)
    reopened.fill(0)
    if (!same) throw new Error('The emergency key didn’t survive re-sealing.')
    return sealed
  } finally {
    bytes.fill(0)
  }
}

/** The public key the server holds isn't the one that belongs to this private key. */
export class IdentityMismatchError extends Error {
  constructor() {
    super(
      'The emergency key stored on the server for you doesn’t match the one only you can open, so your fingerprint can’t be trusted. Someone may have changed it. Don’t let anyone confirm you as their contact until this is resolved.',
    )
    this.name = 'IdentityMismatchError'
  }
}

/**
 * This person's own fingerprint, worked out from their private key rather
 * than read from the server. The stored public key is only accepted once it
 * matches: a server that swapped it for one of its own would otherwise show
 * both people the same, wrong, fingerprint, and the comparison would prove
 * nothing.
 */
export async function verifiedIdentityFingerprint(
  vaultKey: CryptoKey,
  userId: string,
  identity: { publicKey: string; privateKey: string; privateKeyIv: string },
): Promise<string> {
  const bytes = await openIdentityPrivateKeyBytes(vaultKey, userId, identity.privateKey, identity.privateKeyIv)
  let x: string | undefined
  let y: string | undefined
  try {
    const privateKey = await crypto.subtle.importKey('pkcs8', bytes, CURVE, true, ['deriveBits'])
    const jwk = await crypto.subtle.exportKey('jwk', privateKey)
    x = jwk.x
    y = jwk.y
  } finally {
    bytes.fill(0)
  }
  if (!x || !y) throw new IdentityMismatchError()

  const publicKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y }, CURVE, true, [])
  const spki = toBase64(toBytes(await crypto.subtle.exportKey('spki', publicKey)))
  if (spki !== identity.publicKey) throw new IdentityMismatchError()
  return keyFingerprint(spki)
}

/** The identity private key as a non-extractable key that can only agree secrets. */
export async function loadIdentityPrivateKey(
  vaultKey: CryptoKey,
  userId: string,
  ciphertext: string,
  iv: string,
): Promise<CryptoKey> {
  const bytes = await openIdentityPrivateKeyBytes(vaultKey, userId, ciphertext, iv)
  try {
    return await crypto.subtle.importKey('pkcs8', bytes, CURVE, false, ['deriveBits'])
  } finally {
    bytes.fill(0)
  }
}

async function importPublicKey(spkiBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', fromBase64(spkiBase64), CURVE, true, [])
}

async function agreeKek(privateKey: CryptoKey, publicKey: CryptoKey): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256)
  // hkdfAesKey overwrites the shared secret once it has been imported.
  return hkdfAesKey(toBytes(bits), emergencyKekInfo(), ['wrapKey', 'unwrapKey'])
}

/**
 * A short, readable fingerprint of a public key: five groups of four
 * characters from its SHA-256. Both people should see the same one.
 */
export async function keyFingerprint(spkiBase64: string): Promise<string> {
  const digest = toBytes(await crypto.subtle.digest('SHA-256', fromBase64(spkiBase64)))
  const hex = Array.from(digest.slice(0, 10), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  return hex.match(/.{4}/g)?.join('-') ?? hex
}

export interface GrantIds {
  grantId: string
  grantorId: string
  granteeId: string
}

/**
 * Wrap the grantor's (extractable, re-wrap-flow) vault key for one contact.
 * Round-tripped with the same agreed key before it is returned.
 */
export async function wrapForGrantee(
  vaultKey: CryptoKey,
  granteePublicKey: string,
  ids: GrantIds,
): Promise<{ wrapped: string; iv: string; ephemeralPublicKey: string }> {
  const grantee = await importPublicKey(granteePublicKey)
  const ephemeral = await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])
  const kek = await agreeKek(ephemeral.privateKey, grantee)

  const iv = randomBytes(IV_BYTES)
  const aad = utf8Encode(emergencyVaultKeyAad(ids.grantId, ids.grantorId, ids.granteeId))
  const wrapped = toBytes(
    await crypto.subtle.wrapKey('raw', vaultKey, kek, { name: 'AES-GCM', iv, additionalData: aad }),
  )

  // The contact will derive this same key-encryption key, so it must unwrap here.
  await crypto.subtle.unwrapKey(
    'raw',
    wrapped,
    kek,
    { name: 'AES-GCM', iv, additionalData: aad },
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )

  const ephemeralPublicKey = toBase64(toBytes(await crypto.subtle.exportKey('spki', ephemeral.publicKey)))
  return { wrapped: toBase64(wrapped), iv: toBase64(iv), ephemeralPublicKey }
}

const RELEASE_TOKEN_BYTES = 32

export interface SealedReleaseToken {
  /** SHA-256 of the key, in hex: all the server can read. */
  hash: string
  /** The key itself, AES-GCM under the grantor's vault key. */
  sealed: string
  iv: string
}

function releaseAad(ids: Pick<GrantIds, 'grantId' | 'grantorId'>): Uint8Array<ArrayBuffer> {
  return utf8Encode(emergencyReleaseAad(ids.grantId, ids.grantorId))
}

/**
 * A grant's release key: random bytes the grantor's browser seals with their
 * own vault key when confirming a contact. Allowing a request before the
 * waiting period ends has to present them (ea_respond compares the SHA-256),
 * so it takes an unlocked vault: a signed-in session on its own, a locked
 * browser's or a stolen one, can only refuse. Opened again and compared
 * before it is returned.
 */
export async function createReleaseToken(
  vaultKey: CryptoKey,
  ids: Pick<GrantIds, 'grantId' | 'grantorId'>,
): Promise<SealedReleaseToken> {
  const token = randomBytes(RELEASE_TOKEN_BYTES)
  try {
    const iv = randomBytes(IV_BYTES)
    const aad = releaseAad(ids)
    const sealed = toBytes(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, vaultKey, token),
    )
    const reopened = toBytes(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, vaultKey, sealed),
    )
    const same = bytesEqual(reopened, token)
    reopened.fill(0)
    if (!same) throw new Error('The emergency release key didn’t survive sealing.')
    const hash = toHex(toBytes(await crypto.subtle.digest('SHA-256', token)))
    return { hash, sealed: toBase64(sealed), iv: toBase64(iv) }
  } finally {
    token.fill(0)
  }
}

/** The release key, opened with the grantor's vault key, as the hex the server hashes. */
export async function openReleaseToken(
  vaultKey: CryptoKey,
  ids: Pick<GrantIds, 'grantId' | 'grantorId'>,
  sealed: string,
  iv: string,
): Promise<string> {
  const token = toBytes(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(iv), additionalData: releaseAad(ids) },
      vaultKey,
      fromBase64(sealed),
    ),
  )
  try {
    return toHex(token)
  } finally {
    token.fill(0)
  }
}

/** The contact's side: the grantor's vault key, non-extractable, for reading only. */
export async function unwrapAsGrantee(
  identityPrivateKey: CryptoKey,
  ephemeralPublicKey: string,
  wrapped: string,
  iv: string,
  ids: GrantIds,
): Promise<CryptoKey> {
  const ephemeral = await importPublicKey(ephemeralPublicKey)
  const kek = await agreeKek(identityPrivateKey, ephemeral)
  return crypto.subtle.unwrapKey(
    'raw',
    fromBase64(wrapped),
    kek,
    {
      name: 'AES-GCM',
      iv: fromBase64(iv),
      additionalData: utf8Encode(emergencyVaultKeyAad(ids.grantId, ids.grantorId, ids.granteeId)),
    },
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )
}
