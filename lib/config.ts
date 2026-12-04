/**
 * One place to rename the app.
 *
 * IMPORTANT: crypto strings are NEVER built from APP_NAME. See
 * `lib/crypto/constants.ts` — those strings must stay fixed forever, even if
 * the app is renamed, or every existing vault becomes impossible to open.
 */

export const APP_NAME = '#password'

/**
 * Lower-case, hyphenated form of APP_NAME, used for download file names
 * (`hashpassword-backup-2026-12-04.json`). A leading "#" is spelled out as
 * "hash" — a bare "#" would be dropped and leave just "password-backup", and
 * "#" means something else in URLs. Derived, so renaming stays a one-line job.
 */
export const APP_SLUG = APP_NAME.toLowerCase()
  .replace(/#/g, 'hash')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')

/**
 * Namespace for everything this app stores in the browser: the settings and
 * throttle entries in localStorage, the theme cookie, and the BroadcastChannel
 * tabs talk over.
 *
 * Deliberately a literal rather than derived from APP_NAME. Browser storage is
 * a persistence contract, and tying it to a display name would mean a future
 * rename silently reset everyone's preferences. Change it only if you actually
 * want that reset.
 *
 * None of this is secret, and none of it ever holds vault data.
 */
export const STORAGE_PREFIX = 'vault'

/** The slogan: the master password is the one thing left to remember. */
export const APP_TAGLINE = 'The only password you need to remember.'

/** The short promise that goes beside the slogan: what it costs, where it’s locked. */
export const APP_PROMISE = 'Free forever. Encrypted on your device.'

/**
 * Deliberately does not name the app, so it reads well in metadata and
 * search results whatever the name is.
 */
export const APP_DESCRIPTION =
  'A free password manager that encrypts every login on your device before anything is saved. The server only holds scrambled data it can’t read, and your master password is the only key.'

/** Public repository address. Leave empty to hide the repository link. */
export const REPO_URL = ''

/** Maximum items one account may hold (matches the database trigger). */
export const ITEM_LIMIT = 5000
