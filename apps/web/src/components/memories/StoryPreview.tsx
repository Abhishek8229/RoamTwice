'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import {
  drawFrame,
  isReducedMotion,
  locate,
  sceneTimeline,
  totalFrames,
  type Ctx2D,
  type Story,
} from '@roamtwice/story';
import { Button } from '@/components/ui/primitives';
import { useReducedMotion } from '@/lib/prefs';
import { sceneName } from './SceneList';
import type { LoadedImages } from './usePhotoImages';

export const FPS = 30;
const W = 540;
const H = 960;

/**
 * Deterministic browser preview: the same `drawFrame` the worker uses for the MP4. The current
 * scene's caption is shown under the canvas and announced when the scene changes.
 */
export function StoryPreview({
  story,
  images,
  seek,
}: {
  story: Story;
  images: LoadedImages;
  /** Jump to a scene (e.g. while its crop is edited). `n` changes on every request. */
  seek: { id: string; n: number } | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const viewerReduced = useReducedMotion();
  const reduced = isReducedMotion(story, viewerReduced);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(Math.round(FPS * 0.8)); // poster frame after the title fades in
  const n = useMemo(() => totalFrames(story, FPS), [story]);
  const last = Math.max(0, n - 1);
  const f = Math.min(frame, last);

  useEffect(() => {
    if (!seek) return;
    const sc = sceneTimeline(story, FPS).find((x) => x.id === seek.id);
    if (!sc) return;
    setPlaying(false);
    setFrame(sc.start + Math.floor(sc.frames / 2));
    // Only a new seek request moves the playhead, not every story edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seek?.n]);

  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (c)
      drawFrame(c as unknown as Ctx2D, story, f, {
        width: W,
        height: H,
        fps: FPS,
        fontFamily: 'Inter, sans-serif',
        reducedMotion: viewerReduced,
        images,
      });
  }, [f, story, viewerReduced, images]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const t0 = performance.now() - (f / FPS) * 1000;
    const loop = (now: number) => {
      const next = Math.floor(((now - t0) / 1000) * FPS);
      if (next >= n) {
        setPlaying(false);
        setFrame(last);
        return;
      }
      setFrame(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, n]);

  const included = story.slides.filter((s) => s.include);
  const at = n > 0 ? locate(story, f, FPS) : null;
  const scene = at?.slide;
  const note = scene?.kind === 'route' ? scene.items?.[0] : undefined;
  return (
    <div>
      <canvas
        ref={ref}
        width={W}
        height={H}
        className="aspect-[9/16] w-full rounded-2xl"
        role="img"
        aria-label={`Recap preview: ${included
          .map((s) => s.caption)
          .filter(Boolean)
          .join('. ')}`}
      />
      <p
        className="mt-2 min-h-10 rounded-xl bg-white/5 px-3 py-2 text-sm"
        aria-live="polite"
        aria-atomic="true"
        data-testid="scene-caption"
      >
        {scene ? (
          <>
            <span className="text-ink-400">
              Scene {at.index + 1} of {included.length} · {sceneName(story, scene)}:{' '}
            </span>
            <span className="text-white">{scene.caption || 'No caption'}</span>
            {note && <span className="block text-xs text-ink-300">{note}</span>}
          </>
        ) : (
          'All scenes are hidden.'
        )}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={n === 0}
          icon={playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          onClick={() => (f >= last ? (setFrame(0), setPlaying(true)) : setPlaying(!playing))}
        >
          {playing ? 'Pause' : 'Play'}
        </Button>
        <input
          type="range"
          min={0}
          max={last}
          value={f}
          onChange={(e) => setFrame(Number(e.target.value))}
          aria-label="Preview position"
          aria-valuetext={`${(f / FPS).toFixed(1)} seconds of ${(n / FPS).toFixed(0)}`}
          className="flex-1 accent-[#ff6b4a]"
        />
        <span className="font-mono text-xs text-ink-400">
          {(f / FPS).toFixed(1)}s / {(n / FPS).toFixed(0)}s
        </span>
      </div>
      {reduced && (
        <p className="mt-1 text-xs text-ink-400">
          Reduced motion: each scene is shown in its final state, without animation.
        </p>
      )}
    </div>
  );
}
