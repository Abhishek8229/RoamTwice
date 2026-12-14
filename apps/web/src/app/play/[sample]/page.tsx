import { notFound } from 'next/navigation';
import { SAMPLE_TRIPS } from '@roamtwice/fixtures';
import { SandboxSimulator } from '@/components/sim/SandboxSimulator';

export function generateStaticParams() {
  return Object.keys(SAMPLE_TRIPS).map((sample) => ({ sample }));
}

export async function generateMetadata({ params }: { params: Promise<{ sample: string }> }) {
  const { sample } = await params;
  const s = SAMPLE_TRIPS[sample];
  return { title: s ? `Play: ${s.plan.title}` : 'Sample not found' };
}

export default async function PlayPage({ params }: { params: Promise<{ sample: string }> }) {
  const { sample } = await params;
  if (!SAMPLE_TRIPS[sample]) notFound();
  return <SandboxSimulator sampleId={sample} />;
}
