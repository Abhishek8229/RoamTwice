/**
 * Photo crop (F11). A crop is a focal point in normalised image coordinates plus a zoom factor.
 * The same pure function turns it into a source rectangle for the browser preview and the
 * server-side video, so both show exactly the same part of the photo.
 */
export interface Crop {
  /** Focal point, 0 = left edge, 1 = right edge. */
  readonly x: number;
  /** Focal point, 0 = top edge, 1 = bottom edge. */
  readonly y: number;
  /** 1 = the largest frame-shaped area of the photo; 3 = one third of that. */
  readonly zoom: number;
}

export const DEFAULT_CROP: Crop = { x: 0.5, y: 0.5, zoom: 1 };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Clamp to the valid range and round to 3 decimals so stored values are stable. */
export function normalizeCrop(c: Partial<Crop> | null | undefined): Crop {
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    x: round3(clamp(num(c?.x, DEFAULT_CROP.x), 0, 1)),
    y: round3(clamp(num(c?.y, DEFAULT_CROP.y), 0, 1)),
    zoom: round3(clamp(num(c?.zoom, DEFAULT_CROP.zoom), MIN_ZOOM, MAX_ZOOM)),
  };
}

export interface SourceRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

/**
 * Source rectangle of an `imageW x imageH` photo to draw into a `boxW x boxH` frame. The
 * rectangle always has the frame's aspect ratio (no distortion), lies fully inside the photo
 * (no empty bands) and is centred on the focal point as far as the photo's edges allow.
 * `extraZoom` (>= 1) is the gentle push-in used by the animation; reduced motion passes 1.
 */
export function cropRect(
  imageW: number,
  imageH: number,
  boxW: number,
  boxH: number,
  crop: Partial<Crop> | null | undefined,
  extraZoom = 1,
): SourceRect {
  const c = normalizeCrop(crop);
  const zoom = c.zoom * Math.max(1, extraZoom);
  const boxAspect = boxW / boxH;
  let sw: number;
  let sh: number;
  if (imageW / imageH > boxAspect) {
    sh = imageH;
    sw = imageH * boxAspect;
  } else {
    sw = imageW;
    sh = imageW / boxAspect;
  }
  sw /= zoom;
  sh /= zoom;
  const sx = clamp(c.x * imageW - sw / 2, 0, imageW - sw);
  const sy = clamp(c.y * imageH - sh / 2, 0, imageH - sh);
  return { sx, sy, sw, sh };
}
