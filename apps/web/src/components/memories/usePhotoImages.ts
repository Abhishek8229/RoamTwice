'use client';

import { useEffect, useState } from 'react';
import type { Story } from '@roamtwice/story';
import { api } from '@/lib/api';

export type LoadedImages = Record<string, { width: number; height: number; image: unknown }>;

/**
 * Decoded photos for a story's photo scenes, keyed by upload ID. Reloads only when the set of
 * photos changes, not on every caption or crop edit.
 */
export function usePhotoImages(story: Story | null): LoadedImages {
  const ids = (story?.slides ?? [])
    .filter((s) => s.kind === 'photo' && s.photoId)
    .map((s) => s.photoId!)
    .sort()
    .join(',');
  const [images, setImages] = useState<LoadedImages>({});
  useEffect(() => {
    if (!ids) return;
    let live = true;
    void Promise.all(
      ids.split(',').map(async (id) => {
        const { url } = await api<{ url: string }>(`/api/v1/uploads/${id}`);
        const img = new Image();
        img.src = url;
        await img.decode();
        return [id, { width: img.naturalWidth, height: img.naturalHeight, image: img }] as const;
      }),
    )
      .then((pairs) => live && setImages(Object.fromEntries(pairs)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ids]);
  return images;
}
