import { ExternalLink } from 'lucide-react'
import { APP_NAME } from '@/lib/config'
import { buildInfo } from '@/lib/build-info'
import { TAP_TARGET, cn } from '@/lib/utils'
import { SettingsSection } from '@/components/settings/section'

/**
 * Which code this site is running: the commit it was built from, linked to
 * GitHub, so the owner can check a deployment is the one they merged.
 *
 * A Server Component: it reads Vercel's build variables on the server and
 * sends only the result. The copy is honest about the limit — the same server
 * sends this page, so a hostile deployment could show any number here. It
 * catches a stale or unexpected deploy; it can't prove the code is genuine.
 */
export function AboutSection() {
  const build = buildInfo()

  return (
    <SettingsSection
      id="about"
      title={`About ${APP_NAME}`}
      description="The exact version of the code this site is running."
    >
      {build.shortSha ? (
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-ink-muted">Version</dt>
            <dd className="mono text-ink">{build.shortSha}</dd>
            {build.branch ? (
              <>
                <dt className="text-ink-muted">Branch</dt>
                <dd className="truncate text-ink">{build.branch}</dd>
              </>
            ) : null}
            {build.environment ? (
              <>
                <dt className="text-ink-muted">Deployment</dt>
                <dd className="text-ink">{build.environment}</dd>
              </>
            ) : null}
          </dl>

          {build.commitUrl ? (
            <a
              href={build.commitUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                'inline-flex items-center gap-1.5 self-start text-sm font-medium text-safe underline underline-offset-2',
                TAP_TARGET,
              )}
            >
              See this commit on GitHub
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          ) : null}

          <p className="text-sm text-ink-muted">
            Compare it with the latest commit on your repository’s main branch. If they differ when
            you haven’t merged anything new, something else was deployed. This catches a stale or
            unexpected deployment; it can’t prove the code is genuine, because the same server sends
            this page.
          </p>
        </div>
      ) : (
        <p className="text-sm text-ink-muted">
          The hosting didn’t report a version. On Vercel this appears automatically after the next
          deployment from GitHub.
        </p>
      )}
    </SettingsSection>
  )
}
