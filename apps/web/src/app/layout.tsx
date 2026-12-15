import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Inter, JetBrains_Mono } from 'next/font/google';
import { Providers } from '@/components/Providers';
import './globals.css';

const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-bricolage',
  display: 'swap',
});
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
// Not preloaded: mono is only used for small figures (HUD clock, costs), never for the largest text,
// and a preload in the root layout competes with the render-blocking CSS on every route.
const mono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
  weight: ['400', '600'],
  preload: false,
});

export const metadata: Metadata = {
  title: { default: 'RoamTwice — Live your trip before you take it', template: '%s · RoamTwice' },
  description:
    'Play a group trip on a real map before you book it. Change one assumption, see the consequences, compare a repair and decide together.',
  manifest: '/manifest.webmanifest',
  applicationName: 'RoamTwice',
  icons: { icon: '/icon.svg', apple: '/icon-192.png' },
};

export const viewport: Viewport = {
  themeColor: '#070b16',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en-IN"
      className={`${bricolage.variable} ${inter.variable} ${mono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <a
          href="#main"
          className="sr-only-focusable fixed left-3 top-3 z-[100] rounded-lg bg-saffron px-3 py-2 font-semibold text-ink-950"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
