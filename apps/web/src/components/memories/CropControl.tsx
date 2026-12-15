'use client';

import { useEffect, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { cropRect, DEFAULT_CROP, MAX_ZOOM, MIN_ZOOM, type Crop } from '@roamtwice/story';
import { Button, Slider } from '@/components/ui/primitives';
import type { LoadedImages } from './usePhotoImages';

/** Video photo box is the full width by 70% of the height of a 9:16 frame. */
const BOX_W = 540;
const BOX_H = 960 * 0.7;
const THUMB_W = 120;
const THUMB_H = Math.round((THUMB_W * BOX_H) / BOX_W);

const pct = (v: number) => `${Math.round(v * 100)}%`;
const times = (v: number) => `${v.toFixed(1)}×`;

/**
 * Crop and focal point for one photo scene. Three labelled sliders (arrow keys, Page Up/Down,
 * Home/End) and a thumbnail drawn with the same `cropRect` the preview and video use.
 */
export function CropControl({
  sceneId,
  sceneName,
  photoId,
  crop,
  images,
  onChange,
}: {
  sceneId: string;
  sceneName: string;
  photoId: string;
  crop: Crop | undefined;
  images: LoadedImages;
  onChange: (c: Crop | null) => void;
}) {
  const c = crop ?? DEFAULT_CROP;
  const img = images[photoId];
  const thumb = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = thumb.current?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0b1222';
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
    if (!img) return;
    const r = cropRect(img.width, img.height, BOX_W, BOX_H, c);
    ctx.drawImage(img.image as CanvasImageSource, r.sx, r.sy, r.sw, r.sh, 0, 0, THUMB_W, THUMB_H);
  }, [img, c.x, c.y, c.zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Crop>) => onChange({ ...c, ...p });
  const description = `Showing ${pct(c.x)} from the left, ${pct(c.y)} from the top, zoom ${times(c.zoom)}`;
  return (
    <fieldset className="mt-3 rounded-2xl border border-white/10 p-3">
      <legend className="px-1 text-xs font-semibold text-ink-200">Crop {sceneName}</legend>
      <div className="flex gap-3">
        <canvas
          ref={thumb}
          width={THUMB_W}
          height={THUMB_H}
          role="img"
          aria-label={`Crop preview of ${sceneName}. ${description}`}
          className="shrink-0 rounded-xl"
          style={{ width: THUMB_W / 1.5, height: THUMB_H / 1.5 }}
        />
        <div className="min-w-0 flex-1">
          <Slider
            id={`crop-x-${sceneId}`}
            label="Horizontal focus"
            min={0}
            max={1}
            step={0.01}
            value={c.x}
            format={pct}
            onChange={(x) => set({ x })}
          />
          <Slider
            id={`crop-y-${sceneId}`}
            label="Vertical focus"
            min={0}
            max={1}
            step={0.01}
            value={c.y}
            format={pct}
            onChange={(y) => set({ y })}
          />
          <Slider
            id={`crop-zoom-${sceneId}`}
            label="Zoom"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.1}
            value={c.zoom}
            format={times}
            onChange={(zoom) => set({ zoom })}
          />
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <p className="text-xs text-ink-400">The video uses exactly this crop.</p>
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCcw className="size-3.5" />}
          onClick={() => onChange(null)}
          aria-label={`Reset crop of ${sceneName}`}
        >
          Reset
        </Button>
      </div>
    </fieldset>
  );
}
