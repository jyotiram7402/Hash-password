/**
 * Which commit this deployment was built from, as Vercel reports it.
 *
 * Server only: these are Vercel's system environment variables, present at
 * build time and at run time on Vercel, and absent anywhere else (local
 * development shows "not reported"). Nothing here is secret — the commit is
 * public on GitHub — and none of it is a NEXT_PUBLIC_ value, so nothing needs
 * configuring.
 *
 * The values come from the platform, but they still end up in a link, so each
 * is checked against the shape it should have before it is used.
 */

export interface BuildInfo {
  sha: string | null
  shortSha: string | null
  branch: string | null
  /** production, preview or development. */
  environment: string | null
  /** The commit on GitHub, when the repository is on GitHub. */
  commitUrl: string | null
}

const SHA = /^[0-9a-f]{7,40}$/i
const NAME = /^[A-Za-z0-9._-]{1,100}$/
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/

function read(name: string): string | null {
  const value = process.env[name]?.trim()
  return value ? value : null
}

export function buildInfo(): BuildInfo {
  const rawSha = read('VERCEL_GIT_COMMIT_SHA')
  const sha = rawSha && SHA.test(rawSha) ? rawSha.toLowerCase() : null
  const owner = read('VERCEL_GIT_REPO_OWNER')
  const slug = read('VERCEL_GIT_REPO_SLUG')
  const provider = read('VERCEL_GIT_PROVIDER')
  const rawBranch = read('VERCEL_GIT_COMMIT_REF')
  const environment = read('VERCEL_ENV')

  const commitUrl =
    sha && provider === 'github' && owner && slug && NAME.test(owner) && NAME.test(slug)
      ? `https://github.com/${owner}/${slug}/commit/${sha}`
      : null

  return {
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    branch: rawBranch && BRANCH.test(rawBranch) ? rawBranch : null,
    environment: environment && NAME.test(environment) ? environment : null,
    commitUrl,
  }
}
