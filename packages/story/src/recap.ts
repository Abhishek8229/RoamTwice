import {
  formatDuration,
  formatMoney,
  toLocal,
  type EngineResult,
  type LngLat,
  type PlanDocument,
} from '@roamtwice/domain';
import type { Crop } from './crop';
import { buildReplay, type ReplayStop, type SegmentBasis } from './replay';

/**
 * Travel Wrapped (F11). A recap distinguishes recorded facts (check-ins, payments) from planned
 * or estimated values, and works with no photos or GPS at all.
 */
export const STORY_VERSION = 1;

export type SlideKind =
  'title' | 'route' | 'stats' | 'highlights' | 'planned_vs_actual' | 'photo' | 'outro';

export interface Stat {
  readonly label: string;
  readonly value: string;
  readonly basis: 'recorded' | 'planned' | 'estimated';
}

export interface RouteLine {
  readonly coordinates: readonly LngLat[];
  readonly color: string;
  /** Path shape is approximate. Stories saved before `basis` existed dash on this instead. */
  readonly estimate: boolean;
  /** Recorded legs are drawn solid; planned legs dashed and labelled as planned. */
  readonly basis?: SegmentBasis;
  readonly label?: string;
}

export interface Slide {
  readonly id: string;
  readonly kind: SlideKind;
  readonly include: boolean;
  readonly caption: string;
  readonly title?: string;
  readonly stats?: readonly Stat[];
  readonly lines?: readonly RouteLine[];
  /** Route replay stops (never private places). */
  readonly stops?: readonly ReplayStop[];
  readonly items?: readonly string[];
  /** Upload ID of a user-approved photo (owner's own uploads only). */
  readonly photoId?: string;
  readonly alt?: string;
  /** Photo scenes only: focal point and zoom, applied identically in preview and video. */
  readonly crop?: Crop;
}

export interface Story {
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly slides: readonly Slide[];
  readonly durationsSec: Readonly<Record<SlideKind, number>>;
  /** Owner's presentation choices, stored with the story so the video matches the preview. */
  readonly presentation?: { readonly reducedMotion: boolean };
}

export interface ActualRecord {
  readonly type: string;
  readonly eventId: string | null;
  readonly observedAt: string;
  readonly travelerId: string;
}

export interface RecapInput {
  readonly doc: PlanDocument;
  readonly result: EngineResult;
  readonly travelerId: string;
  readonly actuals: readonly ActualRecord[];
  /** Recorded payments this traveler shares in (minor units), if any. */
  readonly recordedShareMinor?: number | null;
  readonly photos?: readonly { id: string; caption?: string }[];
  /** Whether to include companions' names (private recap: yes; public story: no). */
  readonly includeNames?: boolean;
}

export const DURATIONS: Record<SlideKind, number> = {
  title: 3,
  route: 6,
  stats: 4,
  highlights: 4,
  planned_vs_actual: 4,
  photo: 3,
  outro: 3,
};

export function buildRecap(input: RecapInput): Story {
  const { doc, result, travelerId } = input;
  const me = result.travelers[travelerId];
  const mine = result.events.filter(
    (e) => e.attendees.includes(travelerId) && e.status === 'scheduled',
  );
  const zone = doc.zone;
  const first = doc.days[0];
  const last = doc.days[doc.days.length - 1];
  // Route replay: private places (homes) and legs touching them are excluded here, at the source.
  const replay = buildReplay({ doc, result, travelerId, actuals: input.actuals });
  const meters = replay.meters;
  const routeLines: RouteLine[] = replay.segments.map((s) => ({
    coordinates: s.coordinates,
    color: s.color,
    estimate: s.estimate,
    basis: s.basis,
    label: s.label,
  }));
  const recordedLegs = replay.segments.filter((s) => s.basis === 'recorded').length;
  const cities = new Set(
    doc.places
      .filter((p) => !p.private && mine.some((e) => e.placeId === p.id || e.toPlaceId === p.id))
      .map((p) => p.name),
  );
  const checkins = input.actuals.filter((a) => a.travelerId === travelerId && a.type === 'checkin');
  const skipped = input.actuals.filter((a) => a.travelerId === travelerId && a.type === 'skip');
  const delays = input.actuals.filter((a) => a.travelerId === travelerId && a.type === 'delay');
  const planned = mine.filter((e) => e.experience);
  const hasActuals = checkins.length + skipped.length > 0;
  const spend = input.recordedShareMinor ?? null;
  const highlights = [...planned]
    .sort((a, b) => b.durationMin - a.durationMin)
    .slice(0, 3)
    .map((e) => e.title);
  const companions = doc.travelers.filter(
    (t) => t.id !== travelerId && !result.withdrawn.includes(t.id),
  );

  const slides: Slide[] = [
    {
      id: 'title',
      kind: 'title',
      include: true,
      title: doc.title.replace(' (sample)', ''),
      caption: `${first ? new Date(`${first.date}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''}${last && last !== first ? ` – ${new Date(`${last.date}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : ''}${companions.length ? ` · with ${input.includeNames ? companions.map((c) => c.name).join(', ') : `${companions.length} friend${companions.length > 1 ? 's' : ''}`}` : ''}`,
    },
    {
      id: 'route',
      kind: 'route',
      include: routeLines.length > 0,
      caption: `${(meters / 1000).toFixed(0)} km across ${cities.size} places`,
      lines: routeLines,
      stops: replay.stops,
      // Text alternative for the replay, read out in the editor and preview.
      items: [
        `${recordedLegs} of ${routeLines.length} legs recorded; the rest are planned`,
        ...routeLines.map((l) => l.label!),
      ],
    },
    {
      id: 'stats',
      kind: 'stats',
      include: true,
      caption: 'By the numbers',
      stats: [
        { label: 'Distance', value: `${(meters / 1000).toFixed(0)} km`, basis: 'estimated' },
        { label: 'Places', value: String(cities.size), basis: hasActuals ? 'recorded' : 'planned' },
        { label: 'On the move', value: formatDuration(me?.transitMin ?? 0), basis: 'planned' },
        { label: 'Experiences', value: formatDuration(me?.experienceMin ?? 0), basis: 'planned' },
        spend !== null
          ? {
              label: 'Spent',
              value: formatMoney({ amountMinor: spend, currency: doc.currency }, 'en-IN', {
                compact: true,
              }),
              basis: 'recorded',
            }
          : {
              label: 'Planned spend',
              value: formatMoney(
                { amountMinor: me?.costMinor ?? 0, currency: doc.currency },
                'en-IN',
                { compact: true },
              ),
              basis: 'planned',
            },
      ],
    },
    {
      id: 'highlights',
      kind: 'highlights',
      include: highlights.length > 0,
      caption: 'Highlights',
      items: highlights,
    },
    {
      id: 'pva',
      kind: 'planned_vs_actual',
      include: hasActuals,
      caption: hasActuals
        ? `Did ${checkins.length} of ${planned.length} planned stops`
        : 'No check-ins recorded',
      items: [
        ...(skipped.length
          ? [
              `Skipped: ${skipped.map((s) => doc.events.find((e) => e.id === s.eventId)?.title ?? 'a stop').join(', ')}`,
            ]
          : []),
        ...(delays.length
          ? [`${delays.length} delay${delays.length > 1 ? 's' : ''} reported`]
          : []),
        ...(checkins.length
          ? [`First check-in ${toLocal(Date.parse(checkins[0]!.observedAt), zone).time}`]
          : []),
      ],
    },
    ...(input.photos ?? []).map((p, i): Slide => ({
      id: `photo-${p.id}`,
      kind: 'photo',
      include: true,
      caption: p.caption ?? '',
      photoId: p.id,
      alt: p.caption || `Photo ${i + 1}`,
    })),
    { id: 'outro', kind: 'outro', include: true, caption: 'Lived it twice with RoamTwice' },
  ];
  return {
    version: STORY_VERSION,
    title: doc.title,
    subtitle: slides[0]!.caption,
    slides,
    durationsSec: DURATIONS,
  };
}

/** Public variant: no companion names, no photos unless explicitly approved for sharing. */
export function publicStory(story: Story, approvedPhotoIds: readonly string[] = []): Story {
  return {
    ...story,
    slides: story.slides
      .filter((s) => s.kind !== 'photo' || (s.photoId && approvedPhotoIds.includes(s.photoId)))
      .map((s) =>
        s.kind === 'title' ? { ...s, caption: s.caption.replace(/ · with .*$/, '') } : s,
      ),
  };
}

export function totalFrames(story: Story, fps: number): number {
  return story.slides
    .filter((s) => s.include)
    .reduce((a, s) => a + Math.round(story.durationsSec[s.kind] * fps), 0);
}
