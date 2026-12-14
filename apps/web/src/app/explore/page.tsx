'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bookmark, Play } from 'lucide-react';
import { AppShell, PageTitle } from '@/components/AppShell';
import { Badge, Card, EmptyState, ErrorNote, Spinner } from '@/components/ui/primitives';
import { api } from '@/lib/api';

interface Item {
  id: string;
  slug: string;
  title: string;
  region: string;
  season: string;
  priceBand: string;
  durationDays: number;
  interests: string[];
  bookmarks: number;
}

const PRICE: Record<string, string> = {
  'under-5k': 'Under ₹5k',
  '5k-10k': '₹5k–10k',
  '10k-20k': '₹10k–20k',
  '20k-plus': '₹20k+',
};

export default function ExplorePage() {
  const [region, setRegion] = useState('');
  const [season, setSeason] = useState('');
  const [price, setPrice] = useState('');
  const [days, setDays] = useState('');
  const [interest, setInterest] = useState('');
  const qs = new URLSearchParams(
    Object.entries({ region, season, price, days, interest }).filter(([, v]) => v),
  );
  const q = useQuery({
    queryKey: ['explore', qs.toString()],
    queryFn: () => api<{ items: Item[] }>(`/api/v1/public/plans?${qs}`),
  });
  const sel = 'h-10 rounded-pill border border-white/10 bg-ink-800 px-3 text-sm';
  return (
    <AppShell wide>
      <PageTitle kicker="Community" title="Explore shared plans" />
      <div className="mb-5 flex flex-wrap gap-2" role="search">
        <label className="sr-only" htmlFor="f-region">
          Region
        </label>
        <input
          id="f-region"
          className={sel}
          placeholder="Region, e.g. Rajasthan"
          value={region}
          onChange={(e) => setRegion(e.target.value)}
        />
        <label className="sr-only" htmlFor="f-season">
          Season
        </label>
        <select
          id="f-season"
          className={sel}
          value={season}
          onChange={(e) => setSeason(e.target.value)}
        >
          <option value="">Any season</option>
          {['winter', 'spring', 'monsoon', 'autumn'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="f-price">
          Price
        </label>
        <select
          id="f-price"
          className={sel}
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        >
          <option value="">Any price</option>
          {Object.entries(PRICE).map(([k, v]) => (
            <option key={k} value={k}>
              {v} per person
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="f-days">
          Days
        </label>
        <select id="f-days" className={sel} value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="">Any length</option>
          {[1, 2, 3, 4, 5, 7].map((d) => (
            <option key={d} value={d}>
              {d} day{d > 1 ? 's' : ''}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="f-int">
          Interest
        </label>
        <input
          id="f-int"
          className={sel}
          placeholder="Interest, e.g. food"
          value={interest}
          onChange={(e) => setInterest(e.target.value.toLowerCase())}
        />
      </div>
      {q.isLoading && <Spinner />}
      {q.error && <ErrorNote error={q.error} onRetry={() => q.refetch()} />}
      {q.data && q.data.items.length === 0 && (
        <EmptyState
          title="No shared plans match"
          body="Shared plans are sanitised copies travelers chose to publish. Try fewer filters, or play a sample trip."
          action={
            <Link
              href="/play/jaipur"
              className="tactile inline-flex h-11 items-center gap-2 rounded-pill bg-white px-4 font-semibold text-ink-950"
            >
              <Play className="size-4" /> Play the Jaipur sample
            </Link>
          }
        />
      )}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {q.data?.items.map((p) => (
          <li key={p.id}>
            <Card className="h-full">
              <Link
                href={`/p/${p.slug}`}
                className="font-display text-lg font-semibold hover:text-saffron"
              >
                {p.title}
              </Link>
              <p className="mt-1 text-sm text-ink-300">
                {p.region} · {p.durationDays} day{p.durationDays > 1 ? 's' : ''} · {p.season}
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Badge>{PRICE[p.priceBand] ?? p.priceBand}</Badge>
                {p.interests.map((i) => (
                  <Badge key={i}>{i}</Badge>
                ))}
                <span className="ml-auto flex items-center gap-1 text-xs text-ink-400">
                  <Bookmark className="size-3.5" /> {p.bookmarks}
                </span>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </AppShell>
  );
}
