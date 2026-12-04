import type { Metadata } from 'next'
import { AuthCard } from '@/components/auth/auth-card'
import { ShareView } from '@/components/share/share-view'

export const metadata: Metadata = {
  title: 'Shared with you',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

/**
 * A share link. Everything happens in the browser (ShareView): the key is
 * after the "#" and never reaches this server.
 */
export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <AuthCard
      title="Someone shared a login with you"
      subtitle="It was locked in their browser before it was sent. Only this link can open it."
    >
      <ShareView shareId={id} />
    </AuthCard>
  )
}
