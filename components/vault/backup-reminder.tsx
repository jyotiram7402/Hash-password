'use client'

import { Suspense, lazy, useState, useSyncExternalStore } from 'react'
import { Download, FileDown } from 'lucide-react'
import {
  backupReminderDue,
  getBackupVersion,
  getServerBackupVersion,
  lastBackupAt,
  snoozeBackupReminder,
  subscribeBackup,
} from '@/lib/vault/backup-reminder'
import { useVault } from '@/lib/vault/use-vault'
import { formatRelative } from '@/lib/utils'
import { Button } from '@/components/ui/button'

const ExportDialog = lazy(() =>
  import('@/components/settings/export-dialog').then((module) => ({
    default: module.ExportDialog,
  })),
)

/**
 * The banner that asks for an encrypted backup every 30 days.
 *
 * Shown inside the vault only, never on an empty vault, and "Not now" quiets
 * it for a week. "Download backup" opens the same export dialog as Settings,
 * which asks for the master password and records the backup when it's done.
 */
export function BackupReminder() {
  useSyncExternalStore(subscribeBackup, getBackupVersion, getServerBackupVersion)
  const { items } = useVault()
  const [exportOpen, setExportOpen] = useState(false)

  const due = backupReminderDue(items.length)
  if (!due && !exportOpen) return null

  const last = lastBackupAt()

  return (
    <>
      {due ? (
        <div
          role="status"
          className="flex flex-col gap-3 border-b border-line bg-surface-2 px-4 py-3 sm:flex-row sm:items-center"
        >
          <FileDown aria-hidden="true" className="hidden size-5 shrink-0 text-safe sm:block" />
          <p className="min-w-0 flex-1 text-sm text-ink">
            {last === null
              ? 'Keep a copy of your vault. You haven’t downloaded an encrypted backup on this device yet.'
              : `Time for a fresh backup. Your last encrypted backup on this device was ${formatRelative(last)}.`}{' '}
            <span className="text-ink-muted">
              A free database can be removed if it stays paused too long; a backup file can restore
              everything.
            </span>
          </p>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="primary" onClick={() => setExportOpen(true)}>
              <Download aria-hidden="true" className="size-4" />
              Download backup
            </Button>
            <Button size="sm" variant="quiet" onClick={snoozeBackupReminder}>
              Not now
            </Button>
          </div>
        </div>
      ) : null}

      {exportOpen ? (
        <Suspense fallback={null}>
          <ExportDialog open onClose={() => setExportOpen(false)} />
        </Suspense>
      ) : null}
    </>
  )
}
