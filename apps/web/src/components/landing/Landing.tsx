'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Compass, Play, Sparkles, MapPin, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LngLat } from '@roamtwice/domain';
import { GROUP_CANDIDATES, GROUP_PROMPT, JAIPUR_PLAN, SAMPLE_TRIPS } from '@roamtwice/fixtures';
import { Badge, Button } from '@/components/ui/primitives';
import { SiteNav } from '@/components/SiteNav';
import type { GlobeHandle, GlobeRoute } from '@/components/map/Globe';

const Globe = dynamic(() => import('@/components/map/Globe').then((m) => m.Globe), { ssr: false });

const ROUTES: GlobeRoute[] = [
  ...JAIPUR_PLAN.routes
    .filter((r) => r.id === 'r-delhi-jaipur-rail' || r.id === 'r-agra-jaipur-road')
    .map((r) => ({
      id: r.id,
      coordinates: r.coordinates,
      color: r.mode === 'train' ? '#ffc145' : '#5aa9ff',
      schematic: r.geometrySource !== 'osm',
    })),
  {
    id: 'dl-rk',
    coordinates: [
      [77.2197, 28.643],
      [78.2676, 30.0869],
    ],
    color: '#4ad6a7',
    schematic: true,
  },
  {
    id: 'lk-rk',
    coordinates: [
      [80.9462, 26.8467],
      [78.2676, 30.0869],
    ],
    color: '#4ad6a7',
    schematic: true,
  },
  {
    id: 'jp-rk',
    coordinates: [
      [75.7878, 26.9196],
      [78.2676, 30.0869],
    ],
    color: '#c38bff',
    schematic: true,
  },
  {
    id: 'dl-ms',
    coordinates: [
      [77.2197, 28.643],
      [78.0644, 30.4598],
    ],
    color: '#ff6b4a',
    schematic: true,
  },
  {
    id: 'dl-ks',
    coordinates: [
      [77.2197, 28.643],
      [77.315, 32.01],
    ],
    color: '#ff8fc7',
    schematic: true,
  },
];

interface Dest {
  id: string;
  name: string;
  lngLat: LngLat;
  zoom: number;
  blurb: string;
  href: string;
  cta: string;
  sample?: boolean;
}

const DESTS: Dest[] = [
  {
    id: 'jaipur',
    name: 'Jaipur',
    lngLat: [75.81, 26.925],
    zoom: 12.6,
    blurb: 'Five friends, three origins, an 18:30 train home.',
    href: '/play/jaipur',
    cta: 'Play the weekend',
    sample: true,
  },
  {
    id: 'rishikesh-sample',
    name: 'Rishikesh',
    lngLat: [78.33, 30.12],
    zoom: 11,
    blurb: 'River weekend where rain can close rafting.',
    href: '/play/rishikesh',
    cta: 'Play the river weekend',
    sample: true,
  },
  ...GROUP_CANDIDATES.filter((c) => c.id !== 'rishikesh').map((c) => ({
    id: c.id,
    name: c.name,
    lngLat: c.lngLat,
    zoom: 9.5,
    blurb: `${c.region} · compare for a group from Delhi, Lucknow and Jaipur`,
    href: '/discover',
    cta: 'Compare for my group',
  })),
];

export function Landing() {
  const router = useRouter();
  const globe = useRef<GlobeHandle>(null);
  const [prompt, setPrompt] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem('roamtwice-prompt');
    if (saved) setPrompt(saved);
  }, []);
  useEffect(() => {
    localStorage.setItem('roamtwice-prompt', prompt);
  }, [prompt]);

  const pick = (id: string) => {
    const d = DESTS.find((x) => x.id === id);
    if (!d) return;
    setActive(id);
    globe.current?.flyTo(d.lngLat, d.zoom);
  };
  const activeDest = DESTS.find((d) => d.id === active);

  return (
    <div className="relative min-h-dvh overflow-hidden bg-ink-950">
      <div className="absolute inset-0" aria-hidden={!!failed}>
        {failed ? (
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_40%,#1d2c4a,transparent_60%)]" />
        ) : (
          <Globe
            ref={globe}
            routes={ROUTES}
            destinations={DESTS.map((d) => ({ id: d.id, name: d.name, lngLat: d.lngLat }))}
            onPick={pick}
            onFail={setFailed}
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-ink-950/95 via-ink-950/40 to-transparent md:via-ink-950/20" />
      </div>

      <header className="relative z-10 mx-auto max-w-7xl">
        <SiteNav />
      </header>

      <main
        id="main"
        className="pointer-events-none relative z-10 mx-auto grid max-w-7xl gap-8 px-4 pb-10 pt-6 md:grid-cols-[minmax(0,34rem)_1fr] md:pt-14"
      >
        <section className="pointer-events-auto">
          <Badge tone="neutral" className="rise mb-4">
            <Sparkles className="size-3" aria-hidden /> Try it without an account
          </Badge>
          <h1 className="rise-slide font-display text-5xl font-bold leading-[0.95] tracking-tight text-white sm:text-6xl md:text-7xl">
            Live your trip{' '}
            <span className="bg-gradient-to-r from-saffron to-ember bg-clip-text text-transparent">
              before you take it.
            </span>
          </h1>
          <p className="rise-slide mt-5 max-w-lg text-lg text-ink-200">
            Watch everyone&apos;s journey play out on the map. Change one thing — a late train, a
            friend who drops out, rain — and see exactly what breaks, what it costs and the smallest
            fix.
          </p>

          <form
            className="rise mt-7 rounded-card border border-white/10 bg-ink-900/85 p-3 shadow-float backdrop-blur"
            onSubmit={(e) => {
              e.preventDefault();
              router.push(`/plan/new?prompt=${encodeURIComponent(prompt.trim() || GROUP_PROMPT)}`);
            }}
          >
            <label htmlFor="prompt" className="px-1 text-sm font-semibold text-ink-200">
              Describe your trip
            </label>
            <textarea
              id="prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="Five friends from Delhi, Lucknow and Jaipur, four days in February, ₹8,000 each, mountains and good food…"
              className="mt-1 w-full resize-none rounded-2xl bg-transparent px-1 py-1 text-base text-white placeholder:text-ink-400 focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                size="md"
                icon={<ArrowRight className="size-4" />}
              >
                Build my trip
              </Button>
              <Button
                type="button"
                variant="light"
                size="md"
                icon={<Play className="size-4" />}
                onClick={() => router.push('/play/jaipur')}
              >
                Try a simulation
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="md"
                icon={<Compass className="size-4" />}
                onClick={() => router.push('/explore')}
              >
                Explore trips
              </Button>
            </div>
            {!prompt && (
              <button
                type="button"
                className="mt-2 text-left text-xs text-ink-400 underline decoration-dotted underline-offset-4 hover:text-ink-200"
                onClick={() => setPrompt(GROUP_PROMPT)}
              >
                Use the example: five college friends, three origins, ₹8,000 each →
              </button>
            )}
          </form>

          <ol
            className="rise mt-6 flex flex-wrap items-center gap-2 text-xs font-semibold text-ink-300"
            aria-label="How it works"
          >
            {[
              'Play',
              'Change something',
              'See the consequences',
              'Compare a repair',
              'Decide together',
            ].map((s, i) => (
              <li key={s} className="flex items-center gap-2">
                <span className="grid size-6 place-items-center rounded-full bg-white/10 text-[11px] text-white">
                  {i + 1}
                </span>
                {s}
                {i < 4 && <ChevronRight className="size-3 text-ink-500" aria-hidden />}
              </li>
            ))}
          </ol>
        </section>

        <section
          aria-labelledby="dest-h"
          className="pointer-events-auto self-end md:justify-self-end"
        >
          <div className="glass w-full max-w-sm rounded-card p-3 shadow-float">
            <h2
              id="dest-h"
              className="px-1 text-xs font-semibold uppercase tracking-wider text-ink-300"
            >
              Explore on the globe
            </h2>
            <ul className="mt-2 space-y-1">
              {DESTS.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => pick(d.id)}
                    aria-pressed={active === d.id}
                    className={`tactile flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left ${active === d.id ? 'bg-white text-ink-950' : 'hover:bg-white/8'}`}
                  >
                    <MapPin
                      className={`size-4 shrink-0 ${active === d.id ? 'text-ember-600' : 'text-ember'}`}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">
                        {d.name}{' '}
                        {d.sample && (
                          <span className="ml-1 rounded-pill bg-violet/25 px-1.5 text-[10px] font-bold uppercase text-violet">
                            sample
                          </span>
                        )}
                      </span>
                      <span
                        className={`block truncate text-xs ${active === d.id ? 'text-ink-700' : 'text-ink-400'}`}
                      >
                        {d.blurb}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {activeDest && (
              <div className="mt-2 flex items-center gap-2 border-t border-white/10 px-1 pt-3">
                <Link
                  href={activeDest.href}
                  className="tactile inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-pill bg-ember text-sm font-semibold text-ink-950"
                >
                  {activeDest.cta} <ArrowRight className="size-4" />
                </Link>
                <button
                  type="button"
                  className="h-10 rounded-pill px-3 text-sm text-ink-300 hover:bg-white/10"
                  onClick={() => {
                    setActive(null);
                    globe.current?.home();
                  }}
                >
                  Back
                </button>
              </div>
            )}
            <p className="mt-3 px-1 text-[11px] leading-relaxed text-ink-400">
              Coverage today: sample corridors from Delhi, Agra, Lucknow and Jaipur, with
              street-level detail in Jaipur. Elsewhere you can still plan with your own quotes.{' '}
              {Object.keys(SAMPLE_TRIPS).length} playable samples; all sample data is synthetic.
            </p>
          </div>
        </section>
      </main>
      {failed && (
        <p className="relative z-10 mx-auto max-w-7xl px-4 pb-4 text-xs text-ink-400">
          The 3D globe is unavailable on this device ({failed}). Everything else works — use the
          list above.
        </p>
      )}
    </div>
  );
}
