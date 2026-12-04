# Security

#password is a zero-knowledge password manager: everything is encrypted in your browser before anything is sent, and the server only ever stores ciphertext.

This document describes what that means precisely, what it does not protect against, and how to report a problem.

---

## Threat model

### What this app is designed to resist

| Threat | Defence |
|---|---|
| The database is stolen or leaked | Every item is AES-256-GCM ciphertext. The key is wrapped under a key derived from a master password that was never sent. |
| The hosting provider or a database administrator reads the data | Same. There is no server-side key, no escrow and no recovery channel. |
| Another user tries to read your rows | Row Level Security on every table, with owner-only policies, plus AAD binding each ciphertext to its owner's user id. |
| Someone steals your account password | They can sign in, but not open the vault. With two-factor on, Row Level Security refuses them even the ciphertext. |
| An attacker swaps one item's ciphertext for another's | AES-GCM additional authenticated data binds every ciphertext to the user id, the item id and the format version. |
| Someone walks up to your unlocked laptop | An immediate lock the moment the tab is hidden (on by default), an idle timer behind it, cross-tab locking, a privacy screen that blurs secrets when the window loses focus, clipboard clearing, and a master-password prompt before any stored secret is revealed, copied, edited or exported, and before any of these protections is switched off or loosened. Adding or removing a two-factor authenticator asks for it every time, whatever that prompt's setting, and removing one you might still need also takes a code from one you keep. A **Security status** checklist in Settings shows which of these are on. |
| Someone at a signed-in computer while the vault is locked | **Reset vault** asks for the sign-in password. The new-password page only works straight after a reset email; changing the sign-in password otherwise needs the current one, which Supabase also enforces when "Require current password when updating" is on. |
| Someone copied your encrypted data and later learned your master password or Recovery Key | Settings → **Encryption key** → *Rotate vault key* re-encrypts every item under a brand-new key and issues a new Recovery Key, so the old copy can no longer be opened with anything. It is all-or-nothing: the re-encrypted items are staged and swapped in by one database transaction, and nothing changes if any step fails. The new Recovery Key is shown before anything else, and if it never reaches the screen or isn't confirmed as saved, the vault asks for a new one each time it opens on that device. |
| Sending a password to someone over chat or email, where it stays forever | **Share by link** (an item's ⋯ menu) seals the chosen fields under a key that lives only in the link's `#fragment`, which browsers never send to a server; the database holds ciphertext it can't open. The link stops working after the chosen number of opens (1–10) or its expiry (at most 7 days), whichever comes first, and the owner can revoke it any time. Opening needs a press of **Reveal**, so a mail scanner that fetches the address doesn't use it up. Anyone who holds the link can open it, so it must be sent privately. |
| Something happens to you, and nobody you trust can get into your accounts | Settings → **Emergency access**. You add up to five people by email and choose a waiting period (1–30 days). Each accepts from their own account, which gives them an ECDH key pair, and you confirm them after comparing a fingerprint of their public key with them by phone or in person; confirming wraps your vault key for that key, in your browser. Later they can ask for access. You see the request at the top of your vault and can refuse it; if you haven't within the waiting period, the server hands them the wrapped key and your encrypted items, and their browser opens a read-only copy. Letting them in early takes your unlocked vault, not just a signed-in browser: confirming also seals a random release key with your vault key, and the server only cuts the wait short for someone who sends that key back. The server holds the wrapped key but no private key, so it can't open it; the fingerprint check is what stops it from slipping its own key in place of your contact's. |
| A lost device, or a sign-in you don't recognise | Settings → **Signed-in devices** lists every session on the account (browser, address, last activity) and signs out any one of them, or all the others at once. A signed-out device can't renew its sign-in; its current token lapses within the access-token lifetime. |
| A phishing link that goes through the real sign-in page | Where to go after signing in (`next=`) is resolved the way a browser would and must stay on this site, so a hidden tab or backslash can't turn it into another address. |
| Offline brute force of the master password | Argon2id with 64 MiB of memory and three passes, with a per-user random salt. **How much that buys you depends entirely on the password you choose — see below.** |
| Online guessing of the master password | Exponential backoff after three wrong attempts, capped at 60 seconds. |
| Cross-site scripting | A strict nonce-based Content Security Policy with `strict-dynamic`; no third-party scripts at all. |
| Leaking which sites you use | Website icons are never fetched. Sites are drawn as locally generated monograms. |
| Leaking password lengths | Payloads are padded with spaces to a multiple of 256 bytes before encryption. |

### What this app cannot resist

These are in section 3.8 of the build brief, and they are worth repeating plainly.

- **Malware or a keylogger on your device defeats any password manager**, including this one. If something is reading your keystrokes or your browser's memory, no amount of encryption helps.
- **Whoever controls the hosting could ship modified JavaScript.** A malicious deployment could serve a build that exfiltrates your master password the next time you type it. The mitigations are that the source is open, the Content Security Policy forbids third-party scripts, and anyone who wants full control can self-host.
- **A malicious server could serve an older version of an item.** The AAD stops ciphertext being swapped between items or users, but it does not prove freshness. A server could withhold an update and replay a previous ciphertext for the same item.
- **Supabase session cookies are readable by JavaScript.** The browser client needs them, so they are not `HttpOnly`. The strict CSP is the defence against XSS reading them.
- **Losing both the master password and the Recovery Key means nobody can open the vault.** That is the cost of zero-knowledge encryption, and the app says so before setup finishes.
- **Locking protects what is in the vault, not the account.** A locked vault still has a live sign-in session. Nothing in the app will erase data from a locked screen without the sign-in password, but anyone who can open the browser's developer tools on a signed-in computer can delete rows through Supabase. They can't read the vault that way, nor let an emergency contact in early: that needs the release key, which only the unlocked vault opens. Sign out, rather than just lock, on computers you share, and keep an encrypted backup.
- **Emergency access trusts the server with the timing, and you with the checking.** The server decides when a waiting period has run out, so a compromised database could hand a confirmed contact your wrapped key early; it still could not open it, but your contact could. Nothing is emailed: a request is only shown when you open your vault, so a waiting period you never look at simply passes. Taking access back stops the server from handing over anything more, but cannot take back what a contact already opened or kept; only **Rotate vault key** makes their copy of the key useless (and every contact then needs confirming again). Confirming without really comparing the fingerprint gives up the one protection against a server that substitutes its own key.
- **Clipboard clearing is best effort.** If a wipe falls due while you are in another tab or app, it runs the moment you come back to this page. Some browsers refuse clipboard writes without a click, and the operating system's clipboard history (Windows' Win+V, for example) keeps its own copy, out of any web page's reach.

- **The reveal-and-copy prompt is a barrier, not a boundary.** With it on (the default), showing or copying a stored secret asks for your master password again, verified by a real Argon2id derivation, then stays satisfied for five minutes or until the vault locks. It covers the detail pane, the copy button on each row, the command palette, showing notes, the edit form however it is opened, both kinds of export, and loosening any setting in Settings → Security. Adding or removing a two-factor authenticator, deleting all items and deleting the account don't rely on it: they ask every time, in their own field, even inside those five minutes or with the prompt switched off.

  What it stops is a person: someone at your unlocked machine, or reading over your shoulder. What it cannot stop is code. The vault is unlocked, so the decrypted items are in the page's memory, and anything able to run JavaScript there can read them without ever touching a button. Locking the vault is the real control when you step away; this just makes casual access inconvenient.

- **The master password has no strength requirement.** The only rules are six characters or more, and not your own email address. Digits only, letters only, any mixture — all permitted.

  This is a deliberate choice by whoever deployed this app, and it is the weakest point in everything described above. Argon2id makes each guess expensive, not impossible: a six-digit master password is a million guesses, and a memory-hard KDF does not save you from a search space that small. Someone who obtains a copy of the encrypted rows can grind them offline, at their leisure, with no rate limit to stop them — the throttling in this app only applies to the unlock screen.

  Every other defence here assumes the master password is hard to guess. If it isn't, they are decoration. The strength meter and an estimated crack time are shown while you type; they inform, they no longer block.

  To change this back, restore the strength gate in `masterPasswordProblem` in `lib/password/strength.ts`.

---

## Cryptographic design

All primitives come from the Web Crypto API (`crypto.subtle`), except Argon2id, which comes from `hash-wasm` (WebAssembly). Binary values are stored as standard base64 text.

| What | How |
|---|---|
| KDF salt | 16 random bytes per user, from `crypto.getRandomValues` |
| Master key material | `argon2id({ password: masterPassword.normalize('NFKC'), salt, memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 })` — 64 MiB, three passes |
| Master KEK | HKDF-SHA-256 over those 32 bytes, salt = 32 zero bytes, info = `tijori-vault-v1:master-kek` → non-extractable AES-GCM-256 key with usages `wrapKey`/`unwrapKey` |
| Vault key | `generateKey({ name: 'AES-GCM', length: 256 })`, created once at setup |
| Wrapped vault key | `wrapKey('raw', vaultKey, masterKek, { name: 'AES-GCM', iv, additionalData })`, fresh 12-byte IV, AAD `tijori-vault-v1:vault-key:${userId}` |
| Recovery Key | 20 random bytes shown as 32 Crockford base32 characters in 8 groups of 4. Decoding ignores case, spaces and hyphens, and maps I/L to 1 and O to 0. |
| Recovery KEK | HKDF-SHA-256 over those 20 bytes, zero salt, info `tijori-vault-v1:recovery-kek` |
| Recovery-wrapped vault key | As above, own IV, AAD `tijori-vault-v1:recovery-vault-key:${userId}` |
| Passkey KEK (optional) | HKDF-SHA-256 over the 32-byte WebAuthn PRF output, info `tijori-vault-v1:passkey-kek` |
| Passkey-wrapped vault key | AAD `tijori-vault-v1:passkey-vault-key:${userId}:${credentialId}` |
| Item ciphertext | `encrypt({ name: 'AES-GCM', iv, additionalData }, vaultKey, paddedPayload)`, fresh 12-byte IV, AAD `tijori-vault-v1:item:${userId}:${itemId}:${encVersion}` |
| Encrypted backup | Argon2id with a fresh salt and the current defaults, then AES-256-GCM over the JSON array with AAD `tijori-vault-v1:backup` |
| Emergency key pair | ECDH P-256 from `generateKey`, made when a person first accepts an invitation. The public key is stored as SPKI; the PKCS#8 private key is AES-GCM-encrypted with that person's own vault key, AAD `tijori-vault-v1:identity-key:${userId}` |
| Fingerprint | The first 10 bytes of SHA-256 over the public key's SPKI, as five groups of four hex characters. A person's own fingerprint is worked out from their private key, and the stored public key is refused if it doesn't match |
| Emergency KEK | A fresh ECDH P-256 key pair per confirmation; ECDH with the contact's public key gives 256 bits, then HKDF-SHA-256, zero salt, info `tijori-vault-v1:emergency-kek` |
| Emergency-wrapped vault key | `wrapKey('raw', vaultKey, emergencyKek, …)`, fresh IV, AAD `tijori-vault-v1:emergency-vault-key:${grantId}:${grantorId}:${granteeId}`; the one-off public key is stored beside it and the private half is discarded. The contact repeats the ECDH with their private key and unwraps it non-extractable, for decrypting only |
| Emergency release key | 32 random bytes per confirmation, AES-GCM-encrypted with the grantor's own vault key, fresh IV, AAD `tijori-vault-v1:emergency-release:${grantId}:${grantorId}`. The server keeps that and the key's SHA-256; allowing a request before the waiting period ends has to send the key itself, which only the grantor's unlocked vault can open |

### Rules the code follows

- The session key is always **unwrapped as non-extractable** with usages `['encrypt', 'decrypt']`. That non-extractable key is the only key kept while the vault is open.
- An **extractable** copy is produced only inside flows that must re-wrap it — changing the master password, recovering with the Recovery Key, creating a new Recovery Key, enrolling a passkey, rotating the vault key, and confirming an emergency contact. Each of those asks for the master password or Recovery Key again, and the extractable reference is dropped as soon as the flow ends.
- **Round-trip before saving.** Every newly produced wrapped key is unwrapped again, and a test value is encrypted and decrypted with the result, before anything is written. A keyset that cannot be unwrapped would lock the user out permanently, so this check is not optional.
- Every item is **decrypted and compared** against the input immediately after encryption, before the row is sent.
- Stored KDF parameters **below 19456 KiB or 2 iterations are refused** outright rather than used.
- KDF parameters live in the database row, so they can be raised later without breaking existing vaults. New keysets always use the current defaults.
- Keyset updates carry the `key_version` they were read at and set `key_version + 1`, so two devices cannot silently overwrite each other's key material.

### Protocol constants

The strings above are fixed forever. They live in `lib/crypto/constants.ts` with a prominent warning: **changing any of them makes every existing vault impossible to open.** They are deliberately not built from the application name, so renaming the app is safe.

---

## What the server stores, and what it can see

### `vault_items`

| Column | Contents |
|---|---|
| `id` | a random UUID, chosen in the browser before encryption |
| `user_id` | the owner |
| `ciphertext` | AES-256-GCM ciphertext, base64 |
| `iv` | the 12-byte IV, base64 |
| `enc_version` | the payload format version |
| `created_at`, `updated_at` | server timestamps |

### `vault_keys`

One row per user: the KDF salt and parameters, and two wrapped copies of the vault key (one opened by the master password, one by the Recovery Key), plus `key_version`.

### `vault_passkeys`

One row per device enrolled for quick unlock: the credential id, the PRF salt, and a third wrapped copy of the vault key.

### `vault_shares`

One row per open share link: ciphertext under the link's own key (which is not stored anywhere), the item it came from, how many opens it allows and has had, and when it expires. A row disappears on its last open, and the server learns that a link was opened, not what it held.

### `vault_items_next`

Empty except during **Rotate vault key**: the re-encrypted copies of the items, waiting to be swapped in by one transaction. Each row also holds the live row's `updated_at` when it was read and a random id for that rotation attempt, so the swap takes only one attempt's rows and refuses if anything changed meanwhile. Rows can't be edited once written, and rows over an hour old are deleted.

### `vault_identities`

One row per person who has accepted an emergency-access invitation: their public key, and their private key encrypted with their own vault key.

### `emergency_grants`

One row per emergency contact: both email addresses, the waiting period, where it stands (invited, accepted, confirmed, requested, released) and when access was requested, plus — once confirmed — the vault key wrapped for the contact, the one-off public key that goes with it, the fingerprint that was confirmed, and the release key sealed with your vault key beside its SHA-256. It has no table privileges at all; both people reach it only through database functions that check who is asking, and the server enforces the waiting period. Rotating the vault key resets every confirmation, and **Reset vault** removes the person's key pair and every grant tied to the old key.

### What that lets an observer infer

Someone with full read access to the database learns:

- your **email address** (you sign in with it),
- **how many items** you have,
- **when** each row was created and last changed,
- the **size of each ciphertext, rounded up to a 256-byte step** — so "short" and "long" items are distinguishable in coarse buckets, but a password's exact length is not,
- if you use emergency access, **who your emergency contacts are**, their waiting periods, and when anyone asked for access.

They do not learn any title, web address, username, password, card number, note, tag, category or favourite flag. All of those live inside the ciphertext.

---

## What the app never does

- Send the master password, the Recovery Key, or anything derived from them, over the network.
- Write keys or decrypted data to `localStorage`, `sessionStorage`, IndexedDB, cookies, URLs, logs or error messages. The vault key lives in a private module variable and nowhere else.
- Fetch favicons or any other remote image.
- Load third-party scripts, analytics, trackers or fonts at runtime.
- Cache HTML pages or API responses in the service worker.

There are exactly two kinds of outbound request: to your own Supabase project, and to `api.pwnedpasswords.com`, which receives the first five hexadecimal characters of a SHA-1 hash and returns several hundred candidate suffixes for comparison in the browser. The second happens only when you press "Check for breaches", and once each time you choose a new sign-in password, which is refused if it has been breached. If the service can't be reached, nothing is blocked. Like any browser request it carries your IP address and, being a cross-origin request, an `Origin` header naming the deployment, so on a deployment only you use it isn't anonymous. **The master password is never part of it.** Five characters of its unsalted SHA-1 are 20 bits of the one secret Argon2id exists to protect: with a log of the request and a copy of your keyset, an attacker could rule out all but one guess in a million before running Argon2id at all. A new master password is checked on the device only, with the same estimate as the strength meter (the most common passwords included), and a very weak one gets a single warning that you can override.

---

## Synchronisation

Two devices editing the same item is resolved as **last write wins**. There is no merge and no conflict UI: the most recent save replaces what was there. Keyset changes are the exception — those are guarded by `key_version` and will fail loudly rather than overwrite.

---

## Content Security Policy

Every response carries a per-request nonce:

```
default-src 'self';
script-src 'self' 'nonce-…' 'strict-dynamic' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self' https://YOUR-PROJECT.supabase.co https://api.pwnedpasswords.com;
worker-src 'self'; manifest-src 'self';
media-src 'none'; frame-src 'none'; frame-ancestors 'none';
object-src 'none'; base-uri 'none'; form-action 'self';
report-uri /api/csp-report; report-to csp-endpoint;
upgrade-insecure-requests
```

Each time the policy blocks something, the browser reports it to this site's own `/api/csp-report` (paired with a `Reporting-Endpoints` header for Chromium). That route writes one line per report to the server log — the directive, the origin of what was blocked, the page's path — and stores nothing. It never reads the `script-sample` field, and it drops reports caused by browser extensions. A burst of `script-src` reports from your own pages is the sign of an injection attempt worth investigating.

`'wasm-unsafe-eval'` is required for the Argon2id WebAssembly module. `'unsafe-inline'` for styles is acceptable because images, fonts and network destinations are all locked to known origins, which closes the CSS-based exfiltration paths; scripts remain nonce-only.

---

## Reporting a vulnerability

Please report security issues privately, not as a public issue.

**How:** on the repository's GitHub page, open **Security → Report a vulnerability**. That form is private to the repository's owner. (If you run this app, turn it on under **Settings → Code security → Private vulnerability reporting**; without it the form does not exist, and you should put a contact address here instead.)

Please include what you did, what happened, and what you expected. If you have a proof of concept, a minimal one is ideal. We will confirm receipt and keep you updated while a fix is prepared.
