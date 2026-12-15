import { Suspense } from 'react';
import { TripStudio } from '@/components/studio/TripStudio';

export const metadata = { title: 'Trip Studio' };

export default async function TripPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  return (
    <Suspense>
      <TripStudio tripId={tripId} />
    </Suspense>
  );
}
