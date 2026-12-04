import type { Metadata } from 'next'
import { SecurityStatus } from '@/components/settings/security-status'
import { SecuritySection } from '@/components/settings/security-section'
import { MasterPasswordSection } from '@/components/settings/master-password-section'
import { RecoverySection } from '@/components/settings/recovery-section'
import { RotateKeySection } from '@/components/settings/rotate-key-section'
import { QuickUnlockSection } from '@/components/settings/quick-unlock-section'
import { TwoFactorSection } from '@/components/settings/two-factor-section'
import { DataSection } from '@/components/settings/data-section'
import { AppearanceSection } from '@/components/settings/appearance-section'
import { AccountSection } from '@/components/settings/account-section'
import { SessionsSection } from '@/components/settings/sessions-section'
import { SharesSection } from '@/components/settings/shares-section'
import { EmergencySection } from '@/components/settings/emergency-section'
import { InstallSection } from '@/components/settings/install-section'
import { DangerZone } from '@/components/settings/danger-zone'
import { AboutSection } from '@/components/settings/about-section'

export const metadata: Metadata = {
  title: 'Settings',
  robots: { index: false, follow: false },
}

export default function VaultSettingsPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="plate text-2xl text-ink">Settings</h1>

      <div className="mt-6 flex flex-col gap-5">
        <SecurityStatus />
        <SecuritySection />
        <MasterPasswordSection />
        <RecoverySection />
        <RotateKeySection />
        <QuickUnlockSection />
        <TwoFactorSection />
        <DataSection />
        <SharesSection />
        <EmergencySection />
        <AppearanceSection />
        <AccountSection />
        <SessionsSection />
        <InstallSection />
        <AboutSection />
        <DangerZone />
      </div>
    </div>
  )
}
