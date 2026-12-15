'use client';

import Link from 'next/link';
import { Suspense, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertOctagon, Clock, MapPin, Users } from 'lucide-react';
import {
  surpriseSeedFor,
  type BudgetFirstIntent,
  type CandidateAssessment,
  type Extracted,
  type JourneyOption,
  type Objective,
  type RankedDestination,
  type SurpriseOutcome,
} from '@roamtwice/domain';
import { AppShell, PageTitle } from '@/components/AppShell';
import { Badge, Card, EvidenceChip, ErrorNote, Spinner } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { dayClock, dur, inr } from '@/lib/format';
import { DiscoverMap, type DiscoverMapHandle } from './DiscoverMap';
import { LimitsCard, SurpriseCard, type DiscoveryWindow } from './modes';

interface DiscoverResponse {
  supported: boolean;
  message?: string;
  sample?: boolean;
  objective: Objective;
  party?: { canonical: boolean; size: number };
  travelers: {
    id: string;
    name: string;
    earliestDepart: number;
    returnDeadline: number;
    avoidOvernight: string[];
    prefersToAvoidOvernight?: string[];
    origin?: { city: string; lngLat: [number, number] } | null;
  }[];
  answers?: {
    returnBy: string | null;
    avoidOvernight: 'hard' | 'preference';
    budgetCovers: 'door_to_door' | 'local_only';
  };
  candidates: {
    id: string;
    name: string;
    region: string;
    lngLat: [number, number];
    tags: string[];
    weatherConfidence: string;
    provenance: { label: 'estimated'; source: string; note?: string };
    options: JourneyOption[];
  }[];
  results: RankedDestination[];
  alternates: { objective: Objective; top: string | null }[];
  coverage: { origins: string[]; dataset: string };
  discovery?: {
    budgetFirst: Extracted<BudgetFirstIntent> | null;
    budgetPerPersonMinor: number | null;
    window: DiscoveryWindow | null;
    rules: string[];
    order: string[];
    assessments: CandidateAssessment[];
    surprise: SurpriseOutcome | null;
  };
}

const OBJECTIVE_LABEL: Record<Objective, string> = {
  most_shared_time: 'Most time together',
  lowest_group_cost: 'Lowest group cost',
  lowest_max_personal: 'Fairest (lowest max per person)',
  least_fatigue: 'Least tiring',
  fewest_transfers: 'Fewest transfers',
  preference_match: 'Best match to interests',
};
const Z = 'Asia/Kolkata';

function Discover() {
  const params = useSearchParams();
  const router = useRouter();
  const mapRef = useRef<DiscoverMapHandle>(null);
  const pathname = usePathname();
  const prompt = params.get('prompt') ?? undefined;
  // Answers carried from the intake questions (/plan/new).
  const returnBy = params.get('returnBy') ?? undefined;
  const avoidParam = params.get('avoidHard');
  const avoidHard = avoidParam === null ? undefined : avoidParam === '1';
  const budgetCovers = (params.get('budgetCovers') ?? undefined) as
    'door_to_door' | 'local_only' | undefined;
  // The surprise seed lives in the URL so a refresh or a shared link reproduces the same pick.
  const seedParam = Number(params.get('surprise'));
  const seed = Number.isInteger(seedParam) && seedParam >= 1 ? seedParam : undefined;
  const [objective, setObjective] = useState<Objective>('most_shared_time');
  const [earlyDeadline, setEarlyDeadline] = useState(false);
  const q = useQuery({
    queryKey: [
      'discover',
      prompt,
      objective,
      earlyDeadline,
      returnBy,
      avoidHard,
      budgetCovers,
      seed,
    ],
    queryFn: () =>
      api<DiscoverResponse>('/api/v1/discover', {
        method: 'POST',
        json: {
          prompt,
          objective,
          overrides: earlyDeadline
            ? [{ travelerId: 'friend-1', returnDeadline: '2027-02-14T14:30:00.000Z' }]
            : [],
          returnBy,
          avoidHard,
          budgetCovers,
          surprise: seed,
        },
      }),
    placeholderData: keepPreviousData,
  });
  const setSeed = (next: number | null) => {
    const p = new URLSearchParams(params.toString());
    if (next === null) p.delete('surprise');
    else p.set('surprise', String(next));
    const qs = p.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const d = q.data;
  const nameOf = (id: string) => d?.travelers.find((t) => t.id === id)?.name ?? id;
  const optionOf = (cid: string, oid: string) =>
    d?.candidates.find((c) => c.id === cid)?.options.find((o) => o.id === oid);
  const canonical = d?.party?.canonical ?? true;
  const disc = d?.discovery;
  const assessmentOf = (id: string) => disc?.assessments.find((a) => a.candidateId === id);
  const budgetSet = disc?.budgetPerPersonMinor != null;
  const modeActive = budgetSet || !!disc?.window;
  const ordered =
    d && disc && modeActive
      ? disc.order.map((id) => d.results.find((r) => r.candidateId === id)!).filter(Boolean)
      : (d?.results ?? []);
  const nameOfCandidate = (id: string) => d?.candidates.find((c) => c.id === id)?.name ?? id;
  const planHref = (r: RankedDestination) => {
    const back = encodeURIComponent(`/discover?${params.toString()}`);
    if (canonical) return `/plan/generate?dest=${r.candidateId}&group=1&back=${back}`;
    const stay = assessmentOf(r.candidateId)?.stay;
    return `/plan/generate?${new URLSearchParams({
      dest: r.candidateId,
      ...(stay ? { start: stay.startDate, days: String(stay.days) } : {}),
    }).toString()}&back=${back}`;
  };

  return (
    <>
      <PageTitle
        kicker="Where can we realistically go?"
        title={
          d?.party && !d.party.canonical && d.party.size === 1
            ? 'Where can you go?'
            : 'Compare destinations for the group'
        }
      />
      {q.isLoading && <Spinner label="Comparing door-to-door options" />}
      {q.error && <ErrorNote error={q.error} onRetry={() => q.refetch()} />}
      {d && !d.supported && (
        <Card>
          <p>{d.message}</p>
          <p className="mt-2 text-sm text-ink-400">
            Supported origins: {d.coverage.origins.join(', ')}.
          </p>
          <Link href="/discover" className="mt-3 inline-block text-saffron underline">
            Try the sample group
          </Link>
        </Card>
      )}
      {d?.supported && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {d.sample && <Badge tone="sample">Sample corridors · synthetic fares and times</Badge>}
            <label htmlFor="obj" className="ml-auto text-sm text-ink-300">
              Rank by
            </label>
            <select
              id="obj"
              value={objective}
              onChange={(e) => setObjective(e.target.value as Objective)}
              className="h-10 rounded-pill border border-white/10 bg-ink-800 px-3 text-sm font-semibold"
            >
              {Object.entries(OBJECTIVE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          {disc && (
            <div className="grid gap-5 lg:grid-cols-2">
              <LimitsCard
                budgetFirst={disc.budgetFirst}
                budgetPerPersonMinor={disc.budgetPerPersonMinor}
                budgetCovers={d.answers?.budgetCovers ?? 'door_to_door'}
                window={disc.window}
                rules={disc.rules}
              />
              <SurpriseCard
                surprise={disc.surprise}
                busy={q.isFetching}
                nameOf={nameOfCandidate}
                assessmentOf={assessmentOf}
                onStart={() => setSeed(surpriseSeedFor(prompt ?? ''))}
                onReroll={(next) => setSeed(next)}
                onClear={() => setSeed(null)}
                planHref={(id) => {
                  const r = d.results.find((x) => x.candidateId === id);
                  return r ? planHref(r) : null;
                }}
              />
            </div>
          )}
          <Card className="text-sm">
            <h2 className="mb-2 flex items-center gap-2 font-semibold">
              <Users className="size-4" /> Travelers and limits
            </h2>
            {d.answers &&
              (d.answers.returnBy ||
                d.answers.avoidOvernight === 'preference' ||
                d.answers.budgetCovers === 'local_only') && (
                <p className="mb-2 rounded-xl bg-white/5 px-3 py-2 text-xs text-ink-300">
                  From your answers:
                  {d.answers.returnBy &&
                    ` everyone home by ${d.answers.returnBy} on their last day ·`}
                  {d.answers.avoidOvernight === 'preference'
                    ? ' avoiding overnight travel is a preference, not a rule ·'
                    : ' overnight limits are hard rules ·'}
                  {d.answers.budgetCovers === 'local_only'
                    ? ' budgets cover stay, food and activities (travel extra)'
                    : ' budgets cover everything door to door'}
                </p>
              )}
            <ul className="grid gap-1 sm:grid-cols-2">
              {d.travelers.map((t) => (
                <li key={t.id} className="text-ink-200">
                  <strong>{t.name}</strong> · free from {dayClock(t.earliestDepart, Z)} · back by{' '}
                  <span
                    className={t.id === 'friend-1' && earlyDeadline ? 'font-bold text-saffron' : ''}
                  >
                    {dayClock(t.returnDeadline, Z)}
                  </span>
                  {t.avoidOvernight.length > 0 &&
                    ` · avoids overnight ${t.avoidOvernight.join(', ')}`}
                  {!!t.prefersToAvoidOvernight?.length &&
                    ` · prefers no overnight ${t.prefersToAvoidOvernight.join(', ')} (allowed)`}
                </li>
              ))}
            </ul>
            {canonical && (
              <label className="mt-3 flex items-center gap-2 text-ink-200">
                <input
                  type="checkbox"
                  checked={earlyDeadline}
                  onChange={(e) => setEarlyDeadline(e.target.checked)}
                />
                What if Aditi must be home by <strong>Sunday 20:00</strong>?
              </label>
            )}
          </Card>
          <div id="discover-map" className="scroll-mt-24">
            <DiscoverMap
              ref={mapRef}
              travelers={d.travelers.map((t) => ({ id: t.id, origin: t.origin ?? null }))}
              candidates={d.candidates.map((c) => ({ id: c.id, name: c.name, lngLat: c.lngLat }))}
              feasibleIds={d.results.filter((r) => r.feasible).map((r) => r.candidateId)}
              rankedFirstId={ordered.find((r) => r.feasible)?.candidateId ?? null}
              onPick={(id) =>
                document
                  .getElementById(`result-${id}`)
                  ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }
            />
          </div>
          <ol className="space-y-3" aria-label="Destinations">
            {ordered.map((r) => {
              const c = d.candidates.find((x) => x.id === r.candidateId)!;
              const a = assessmentOf(r.candidateId);
              const marker = modeActive
                ? a?.passes
                  ? String(a.position)
                  : a?.budget === 'unknown'
                    ? '?'
                    : '×'
                : (r.rank ?? '×');
              const picked = disc?.surprise?.pickId === r.candidateId;
              const costUnknown = !!a?.missing.length;
              return (
                <li key={r.candidateId} id={`result-${r.candidateId}`} className="scroll-mt-24">
                  <Card
                    className={clsx(
                      (!r.feasible || (modeActive && a && !a.passes)) && 'border-risk/40',
                      picked && 'border-saffron/70 ring-1 ring-saffron/50',
                    )}
                  >
                    <div className="flex flex-wrap items-start gap-3">
                      <span
                        role="img"
                        aria-label={
                          marker === '?'
                            ? 'Cannot confirm it passes'
                            : marker === '×'
                              ? 'Does not pass'
                              : `Rank ${marker}`
                        }
                        className={clsx(
                          'grid size-10 shrink-0 place-items-center rounded-full font-display text-lg font-bold',
                          marker === '?'
                            ? 'bg-unknown/40 text-white'
                            : r.feasible && marker !== '×'
                              ? 'bg-ember text-ink-950'
                              : 'bg-risk/30 text-white',
                        )}
                      >
                        {marker}
                      </span>
                      <div className="min-w-0 flex-1">
                        <h3 className="font-display text-xl font-semibold">
                          {r.name}{' '}
                          <span className="text-sm font-normal text-ink-400">· {c.region}</span>
                        </h3>
                        <p className="text-xs text-ink-400">
                          {c.tags.join(' · ')} ·{' '}
                          <button
                            type="button"
                            className="text-saffron hover:underline"
                            onClick={() => {
                              mapRef.current?.focus(r.candidateId);
                              document
                                .getElementById('discover-map')
                                ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }}
                          >
                            Show on map
                          </button>
                        </p>
                        {(a?.budget || picked) && (
                          <p className="mt-1 flex flex-wrap gap-1.5">
                            {picked && <Badge tone="warn">Surprise pick</Badge>}
                            {a?.budget === 'fits' && <Badge tone="ok">Fits your budget</Badge>}
                            {a?.budget === 'unknown' && (
                              <Badge tone="unknown">Can’t confirm it fits</Badge>
                            )}
                            {a?.budget === 'over' && <Badge tone="risk">Over budget</Badge>}
                          </p>
                        )}
                      </div>
                      <EvidenceChip provenance={c.provenance} />
                      {r.feasible && (
                        <Link
                          href={planHref(r)}
                          className="tactile inline-flex h-9 items-center rounded-pill bg-ember px-4 text-sm font-semibold text-ink-950"
                        >
                          Plan {r.name}
                        </Link>
                      )}
                    </div>
                    {r.feasible ? (
                      <>
                        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
                          <Stat
                            label={disc?.window ? 'Usable there' : 'Together'}
                            value={
                              disc?.window
                                ? dur(a?.usableMin ?? r.sharedMin)
                                : `${Math.round(r.sharedMin / 60)} h`
                            }
                          />
                          <Stat
                            label="Group cost"
                            value={
                              costUnknown
                                ? a!.knownGroupMinor
                                  ? `≥ ${inr(a!.knownGroupMinor)}`
                                  : 'Unknown'
                                : inr(r.groupCostMinor ?? 0)
                            }
                          />
                          <Stat
                            label="Max per person"
                            value={
                              costUnknown
                                ? a!.knownMaxPerPersonMinor
                                  ? `≥ ${inr(a!.knownMaxPerPersonMinor)}`
                                  : 'Unknown'
                                : inr(r.maxPersonalMinor ?? 0)
                            }
                          />
                          {disc?.window ? (
                            <Stat label="Travelling" value={dur(a?.travelMin ?? 0)} />
                          ) : (
                            <Stat
                              label="Arrival spread"
                              value={`${Math.round(r.arrivalSpreadMin / 60)} h`}
                            />
                          )}
                          <Stat label="Fatigue score" value={String(r.fatigue)} />
                        </dl>
                        <ul className="mt-3 space-y-1 text-sm text-ink-200">
                          {a?.windowNote && <li>• {a.windowNote}</li>}
                          {a?.budgetNote && (
                            <li
                              className={clsx(
                                a.budget === 'fits' && 'text-[#9ff0d4]',
                                a.budget === 'over' && 'text-[#ffb3a8]',
                                a.budget === 'unknown' && 'text-[#c9c2ff]',
                              )}
                            >
                              • {a.budgetNote}
                            </li>
                          )}
                          {a?.fix && <li className="text-ink-300">• To make it fit: {a.fix}</li>}
                          {r.reasons.map((x) => (
                            <li key={x}>• {x}</li>
                          ))}
                          {!budgetSet && r.fitsAllBudgets === false && (
                            <li className="text-[#ffb3a8]">
                              • Over at least one traveler’s stated budget
                            </li>
                          )}
                          {!budgetSet && r.fitsAllBudgets === true && (
                            <li className="text-[#9ff0d4]">
                              • Within everyone’s stated budget
                              {d.answers?.budgetCovers === 'local_only'
                                ? ' (stay, food and activities)'
                                : ' (door to door)'}
                            </li>
                          )}
                          {r.unknowns.map((x) => (
                            <li key={x} className="text-unknown">
                              • {x}
                            </li>
                          ))}
                          <li className="text-ink-400">
                            • Weather confidence: {c.weatherConfidence}
                          </li>
                        </ul>
                        <details className="mt-3 text-sm">
                          <summary className="cursor-pointer font-semibold text-saffron">
                            Each traveler’s journey
                          </summary>
                          <div className="overflow-x-auto">
                            <table className="mt-2 w-full text-left text-xs">
                              <thead className="text-ink-400">
                                <tr>
                                  <th className="py-1">Traveler</th>
                                  <th>There</th>
                                  <th>Back</th>
                                  <th className="text-right">Transport</th>
                                </tr>
                              </thead>
                              <tbody>
                                {r.choices.map((ch) => {
                                  const o = optionOf(r.candidateId, ch.outId);
                                  const b = optionOf(r.candidateId, ch.backId);
                                  return (
                                    <tr
                                      key={ch.travelerId}
                                      className="border-t border-white/5 align-top"
                                    >
                                      <td className="py-1.5 font-semibold">
                                        {nameOf(ch.travelerId)}
                                      </td>
                                      <td>
                                        {o?.legs
                                          .map(
                                            (l) =>
                                              `${l.mode} ${dayClock(l.depart, Z)}→${dayClock(l.arrive, Z).split(' ').at(-1)}`,
                                          )
                                          .join(', ')}
                                      </td>
                                      <td>
                                        {b?.legs
                                          .map(
                                            (l) =>
                                              `${l.mode} ${dayClock(l.depart, Z)}→${dayClock(l.arrive, Z).split(' ').at(-1)}`,
                                          )
                                          .join(', ')}
                                      </td>
                                      <td className="text-right font-mono">
                                        {ch.transportCostMinor === null
                                          ? 'unknown'
                                          : inr(ch.transportCostMinor)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      </>
                    ) : (
                      <>
                        <ul className="mt-3 space-y-1 text-sm">
                          {r.blockers.map((b, i) => (
                            <li key={i} className="flex items-start gap-2 text-[#ffd0c9]">
                              <AlertOctagon className="mt-0.5 size-4 shrink-0" aria-hidden />{' '}
                              {b.reason}
                            </li>
                          ))}
                        </ul>
                        {a?.fix && (
                          <p className="mt-2 text-sm text-ink-300">To make it work: {a.fix}</p>
                        )}
                      </>
                    )}
                  </Card>
                </li>
              );
            })}
          </ol>
          <Card className="text-sm text-ink-300">
            <p className="flex items-center gap-2 font-semibold text-ink-100">
              <Clock className="size-4" /> Other ways to choose
            </p>
            <ul className="mt-1 grid gap-1 sm:grid-cols-2">
              {d.alternates.map((x) => (
                <li key={x.objective}>
                  {OBJECTIVE_LABEL[x.objective]}:{' '}
                  <strong>
                    {d.candidates.find((c) => c.id === x.top)?.name ?? 'nothing feasible'}
                  </strong>
                </li>
              ))}
            </ul>
            <p className="mt-3 flex items-center gap-2 text-xs">
              <MapPin className="size-3.5" /> {d.coverage.dataset}. Connections come only from
              listed journey options — nothing is inferred from distance.
            </p>
          </Card>
        </div>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/5 p-2">
      <dt className="text-xs text-ink-400">{label}</dt>
      <dd className="font-mono font-semibold">{value}</dd>
    </div>
  );
}

export default function DiscoverPage() {
  return (
    <AppShell>
      <Suspense>
        <Discover />
      </Suspense>
    </AppShell>
  );
}
