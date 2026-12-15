import { Landing } from '@/components/landing/Landing';
import { landingData } from '@/components/landing/data';

export default function Home() {
  return <Landing {...landingData()} />;
}
