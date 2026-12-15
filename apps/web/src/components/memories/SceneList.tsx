'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Crop, Slide, Story } from '@roamtwice/story';
import { inputClass } from '@/components/AppShell';
import { Badge, Kbd, Switch } from '@/components/ui/primitives';
import { CropControl } from './CropControl';
import type { LoadedImages } from './usePhotoImages';

const KIND_NAME: Record<Slide['kind'], string> = {
  title: 'Title',
  route: 'Route replay',
  stats: 'By the numbers',
  highlights: 'Highlights',
  planned_vs_actual: 'Planned vs actual',
  photo: 'Photo',
  outro: 'Ending',
};

/** Human name for a scene, unique within the story (photos are numbered). */
export function sceneName(story: Story, slide: Slide): string {
  if (slide.kind !== 'photo') return KIND_NAME[slide.kind];
  const photos = story.slides.filter((s) => s.kind === 'photo');
  return `Photo ${photos.findIndex((s) => s.id === slide.id) + 1}`;
}

/**
 * Story editor (F11): order (buttons or Alt+Arrow keys), include, caption and, for photo scenes
 * only, crop. Moves are announced and keep keyboard focus on the moved scene.
 */
export function SceneList({
  story,
  images,
  onChange,
  onFocusScene,
}: {
  story: Story;
  images: LoadedImages;
  onChange: (s: Story) => void;
  /** Called when the owner adjusts a scene, so the preview can show it. */
  onFocusScene: (id: string) => void;
}) {
  const [announcement, setAnnouncement] = useState('');
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingFocus.current) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = null;
  });

  const patch = (id: string, p: Partial<Slide> & { crop?: Crop | undefined }) =>
    onChange({ ...story, slides: story.slides.map((x) => (x.id === id ? { ...x, ...p } : x)) });

  const move = (i: number, d: -1 | 1, focusId?: string) => {
    const j = i + d;
    const slide = story.slides[i]!;
    const name = sceneName(story, slide);
    if (j < 0 || j >= story.slides.length) {
      setAnnouncement(`${name} is already ${d < 0 ? 'first' : 'last'}`);
      return;
    }
    const s = [...story.slides];
    [s[i], s[j]] = [s[j]!, s[i]!];
    onChange({ ...story, slides: s });
    setAnnouncement(`${name} moved to position ${j + 1} of ${s.length}`);
    // At the new edge the same button no longer moves; keep focus on the opposite one.
    const atEdge = j === 0 || j === s.length - 1;
    pendingFocus.current =
      focusId ?? `move-${atEdge ? (d < 0 ? 'down' : 'up') : d < 0 ? 'up' : 'down'}-${slide.id}`;
  };

  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number, id: string) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    move(i, e.key === 'ArrowUp' ? -1 : 1, `scene-${id}`);
  };

  return (
    <>
      <p className="mt-1 text-xs text-ink-400">
        Reorder with the arrow buttons, or focus a scene and press <Kbd>Alt</Kbd>+<Kbd>↑</Kbd> /{' '}
        <Kbd>↓</Kbd>.
      </p>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <ol className="mt-3 space-y-2" aria-label="Story scenes">
        {story.slides.map((s, i) => {
          const name = sceneName(story, s);
          const first = i === 0;
          const last = i === story.slides.length - 1;
          return (
            <li
              key={s.id}
              id={`scene-${s.id}`}
              tabIndex={-1}
              aria-label={`Scene ${i + 1} of ${story.slides.length}: ${name}`}
              onKeyDown={(e) => onKey(e, i, s.id)}
              className={clsx(
                'rounded-2xl bg-white/5 p-3 outline-none focus-visible:ring-2 focus-visible:ring-saffron',
                !s.include && 'opacity-60',
              )}
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-ink-400" aria-hidden>
                  {i + 1}
                </span>
                <Badge>{name}</Badge>
                {!s.include && <Badge tone="unknown">hidden</Badge>}
                <span className="flex-1" />
                <button
                  id={`move-up-${s.id}`}
                  aria-label={`Move ${name} up`}
                  aria-disabled={first || undefined}
                  onClick={() => move(i, -1)}
                  className={clsx(
                    'grid size-8 place-items-center rounded-full hover:bg-white/10',
                    first && 'opacity-40',
                  )}
                >
                  <ArrowUp className="size-4" />
                </button>
                <button
                  id={`move-down-${s.id}`}
                  aria-label={`Move ${name} down`}
                  aria-disabled={last || undefined}
                  onClick={() => move(i, 1)}
                  className={clsx(
                    'grid size-8 place-items-center rounded-full hover:bg-white/10',
                    last && 'opacity-40',
                  )}
                >
                  <ArrowDown className="size-4" />
                </button>
              </div>
              <Switch
                id={`inc-${s.id}`}
                label={`Include ${name}`}
                checked={s.include}
                onChange={(v) => patch(s.id, { include: v })}
              />
              <label className="block text-xs text-ink-300" htmlFor={`cap-${s.id}`}>
                Caption for {name} (shown in the video and read aloud in the preview)
              </label>
              <input
                id={`cap-${s.id}`}
                className={`${inputClass} mt-1 h-10 text-sm`}
                maxLength={200}
                value={s.caption}
                onFocus={() => onFocusScene(s.id)}
                onChange={(e) => patch(s.id, { caption: e.target.value })}
              />
              {s.stats && (
                <ul className="mt-2 grid grid-cols-2 gap-1 text-xs text-ink-300">
                  {s.stats.map((st) => (
                    <li key={st.label}>
                      {st.label}: <strong className="text-white">{st.value}</strong>{' '}
                      <span className="text-ink-400">({st.basis})</span>
                    </li>
                  ))}
                </ul>
              )}
              {s.kind === 'route' && s.lines && s.lines.length > 0 ? (
                <RouteLegs slide={s} />
              ) : (
                s.items &&
                s.items.length > 0 && (
                  <p className="mt-2 text-xs text-ink-300">{s.items.join(' · ')}</p>
                )
              )}
              {s.kind === 'photo' && s.photoId && (
                <CropControl
                  sceneId={s.id}
                  sceneName={name}
                  photoId={s.photoId}
                  crop={s.crop}
                  images={images}
                  onChange={(c) => {
                    patch(s.id, { crop: c ?? undefined });
                    onFocusScene(s.id);
                  }}
                />
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** Text version of the route replay: each leg and whether it was recorded or only planned. */
function RouteLegs({ slide }: { slide: Slide }) {
  const lines = slide.lines ?? [];
  return (
    <div className="mt-2 text-xs text-ink-300">
      {slide.items?.[0] && <p>{slide.items[0]}</p>}
      <ul className="mt-1 space-y-0.5" aria-label="Route legs">
        {lines.map((l, i) => {
          const recorded = l.basis ? l.basis === 'recorded' : !l.estimate;
          return (
            <li key={i} className="flex items-center gap-2">
              <span
                aria-hidden
                className="inline-block w-6 border-t-2"
                style={{ borderColor: l.color, borderStyle: recorded ? 'solid' : 'dashed' }}
              />
              <span>{l.label ?? (recorded ? 'Leg (recorded)' : 'Leg (planned)')}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
