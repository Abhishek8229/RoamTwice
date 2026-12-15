import { normalizeCrop, type Crop } from './crop';
import type { Slide, Story } from './recap';

/**
 * Owner edits to a stored story (F11): scene order, include/exclude, captions, photo crops and
 * the reduced-motion presentation. Content (stats, routes, photos) always comes from the trip,
 * so an edit can never add data the recap did not already contain.
 */
export interface StoryEdits {
  readonly order: readonly string[];
  readonly slides: readonly {
    readonly id: string;
    readonly include: boolean;
    readonly caption: string;
    /** Photo scenes only; `null` resets to the default centred crop. */
    readonly crop?: Partial<Crop> | null;
  }[];
  readonly presentation?: { readonly reducedMotion: boolean };
}

/**
 * Stories saved before route legs carried a `basis` were built without the private-place
 * filter, so their legs may start or end at a home. Drop those legs (regenerating rebuilds the
 * replay safely); a route scene left with no legs is hidden.
 */
export function withoutLegacyRoute(story: Story): Story {
  if (!story.slides.some((s) => s.kind === 'route' && s.lines?.some((l) => !l.basis))) return story;
  return {
    ...story,
    slides: story.slides.map((s) => {
      if (s.kind !== 'route' || !s.lines) return s;
      const lines = s.lines.filter((l) => l.basis);
      return { ...s, lines, include: s.include && lines.length > 0 };
    }),
  };
}

export function applyStoryEdits(story: Story, edits: StoryEdits): Story {
  const byId = new Map(withoutLegacyRoute(story).slides.map((s) => [s.id, s]));
  const known = edits.order.filter((id, i) => byId.has(id) && edits.order.indexOf(id) === i);
  const order = [...known, ...story.slides.map((s) => s.id).filter((id) => !known.includes(id))];
  const slides: Slide[] = order.map((id) => {
    const s = byId.get(id)!;
    const e = edits.slides.find((x) => x.id === id);
    if (!e) return s;
    const next: Slide = { ...s, include: e.include, caption: e.caption };
    if (!s.photoId || e.crop === undefined) return next;
    if (e.crop === null) {
      const { crop: _drop, ...rest } = next;
      return rest;
    }
    return { ...next, crop: normalizeCrop(e.crop) };
  });
  return {
    ...story,
    slides,
    ...(edits.presentation
      ? { presentation: { reducedMotion: edits.presentation.reducedMotion } }
      : {}),
  };
}
