'use client';

import Link from 'next/link';
import { use, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Download,
  Film,
  ImagePlus,
  Pause,
  Play,
  Share2,
  Square,
} from 'lucide-react';
import { drawFrame, totalFrames, type Ctx2D, type Story } from '@roamtwice/story';
import { AppShell, PageTitle, inputClass } from '@/components/AppShell';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Spinner,
  Switch,
} from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { useReducedMotion } from '@/lib/prefs';
import { canOrganize, useBranch, useTrip } from '@/lib/trip';
import { useRequireUser } from '@/lib/useRequireUser';

interface Recap {
  id: string;
  story: Story;
  renderState: string;
  progress: number;
  renderError: string | null;
  expiresAt: string | null;
}

const FPS = 30;

/** F11: private recap, story editor, deterministic preview, async video render and controlled sharing. */
export default function MemoriesPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = use(params);
  const { user } = useRequireUser();
  const qc = useQueryClient();
  const trip = useTrip(tripId);
  const branchId = trip.data?.trip.finalBranchId ?? trip.data?.trip.lastBranchId ?? null;
  const head = useBranch(tripId, branchId);
  const recap = useQuery({
    queryKey: ['recap', tripId],
    queryFn: () => api<{ recap: Recap | null }>(`/api/v1/trips/${tripId}/recap`),
    enabled: !!user,
    refetchInterval: (q) =>
      ['queued', 'rendering'].includes(q.state.data?.recap?.renderState ?? '') ? 1000 : false,
  });
  const [draft, setDraft] = useState<Story | null>(null);
  useEffect(() => {
    if (recap.data?.recap) setDraft(recap.data.recap.story);
  }, [recap.data?.recap?.story]); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = useMutation({
    mutationFn: () => api<{ recap: Recap }>(`/api/v1/trips/${tripId}/recap`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['recap', tripId] }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${tripId}/recap`, {
        method: 'PUT',
        json: {
          order: draft!.slides.map((s) => s.id),
          slides: draft!.slides.map((s) => ({ id: s.id, include: s.include, caption: s.caption })),
        },
      }),
    onSuccess: () => {
      toast('Story saved', 'ok');
      void qc.invalidateQueries({ queryKey: ['recap', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const renderMut = useMutation({
    mutationFn: () => api(`/api/v1/trips/${tripId}/recap/render`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['recap', tripId] }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const video = useQuery({
    queryKey: ['recap-video', tripId, recap.data?.recap?.renderState],
    queryFn: () => api<{ url: string }>(`/api/v1/trips/${tripId}/recap/video`),
    enabled: recap.data?.recap?.renderState === 'ready',
  });

  const [uploading, setUploading] = useState(false);
  const uploadPhoto = async (file: File) => {
    setUploading(true);
    try {
      const intent = await api<{ uploadId: string }>(`/api/v1/trips/${tripId}/uploads/intent`, {
        method: 'POST',
        json: { mime: file.type, bytes: file.size, purpose: 'photo' },
      });
      await api(`/api/v1/uploads/${intent.uploadId}/content`, {
        method: 'PUT',
        body: file,
        headers: { 'content-type': file.type },
      });
      await api(`/api/v1/uploads/${intent.uploadId}/confirm`, { method: 'POST' });
      toast('Photo added privately. Regenerate the story to include it.', 'ok');
    } catch (e) {
      toast((e as Error).message, 'risk');
    } finally {
      setUploading(false);
    }
  };

  const r = recap.data?.recap;
  const move = (i: number, d: -1 | 1) => {
    if (!draft) return;
    const s = [...draft.slides];
    const j = i + d;
    if (j < 0 || j >= s.length) return;
    [s[i], s[j]] = [s[j]!, s[i]!];
    setDraft({ ...draft, slides: s });
  };

  if (!user || recap.isLoading)
    return (
      <AppShell>
        <Spinner />
      </AppShell>
    );
  return (
    <AppShell wide>
      <Link
        href={`/trips/${tripId}`}
        className="mb-3 inline-flex items-center gap-1 text-sm text-ink-300 hover:text-white"
      >
        <ArrowLeft className="size-4" /> Back to Trip Studio
      </Link>
      <PageTitle
        kicker="Travel Wrapped"
        title={trip.data?.trip.title ?? 'Your recap'}
        actions={
          <Button variant="primary" busy={generate.isPending} onClick={() => generate.mutate()}>
            {r ? 'Regenerate from trip' : 'Create my recap'}
          </Button>
        }
      />
      {recap.error && <ErrorNote error={recap.error} onRetry={() => recap.refetch()} />}
      {!r && (
        <EmptyState
          title="No recap yet"
          body="Your recap is private. It uses your check-ins and payments where recorded and labels everything else as planned or estimated. It works without photos or GPS."
        />
      )}
      {r && draft && (
        <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
          <div className="space-y-4">
            <Card>
              <Preview story={draft} tripId={tripId} />
            </Card>
            <Card>
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
                <Film className="size-5 text-saffron" /> Video
              </h2>
              <p className="mt-1 text-xs text-ink-400">
                Vertical 720×1280 MP4, rendered on the server from the same frames as the preview.
                Private link, expires after 30 days.
              </p>
              {(r.renderState === 'queued' || r.renderState === 'rendering') && (
                <div className="mt-3" aria-live="polite">
                  <div className="flex items-center justify-between text-sm">
                    <span>
                      {r.renderState === 'queued' ? 'Queued…' : `Rendering ${r.progress}%`}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Square className="size-3.5" />}
                      onClick={() =>
                        api(`/api/v1/trips/${tripId}/recap/render/cancel`, { method: 'POST' }).then(
                          () => recap.refetch(),
                        )
                      }
                    >
                      Cancel
                    </Button>
                  </div>
                  <div className="mt-2 h-2 rounded-pill bg-ink-700">
                    <div
                      className="h-2 rounded-pill bg-saffron transition-all"
                      style={{ width: `${r.progress}%` }}
                    />
                  </div>
                </div>
              )}
              {r.renderState === 'failed' && (
                <p className="mt-2 text-sm text-[#ffb3a8]">
                  Render failed: {r.renderError}. You can retry.
                </p>
              )}
              {r.renderState === 'expired' && (
                <p className="mt-2 text-sm text-ink-300">
                  The last video expired. Render again to get a new link.
                </p>
              )}
              {r.renderState === 'ready' && video.data && (
                <div className="mt-3 space-y-2">
                  <video
                    src={video.data.url}
                    controls
                    playsInline
                    className="aspect-[9/16] w-full rounded-2xl bg-black"
                    aria-label="Rendered recap video"
                  />
                  <a
                    href={`/api/v1/trips/${tripId}/recap/video?download=1`}
                    onClick={async (e) => {
                      e.preventDefault();
                      const d = await api<{ url: string }>(
                        `/api/v1/trips/${tripId}/recap/video?download=1`,
                      );
                      window.location.href = d.url;
                    }}
                    className="tactile inline-flex h-10 items-center gap-2 rounded-pill bg-white px-4 text-sm font-semibold text-ink-950"
                  >
                    <Download className="size-4" /> Download MP4
                  </a>
                </div>
              )}
              {!['queued', 'rendering'].includes(r.renderState) && (
                <Button
                  className="mt-3"
                  variant="secondary"
                  busy={renderMut.isPending}
                  onClick={() => renderMut.mutate()}
                >
                  {r.renderState === 'ready' ? 'Render again' : 'Render video'}
                </Button>
              )}
            </Card>
          </div>
          <div className="space-y-4">
            <Card>
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold">Story</h2>
                <Button
                  size="sm"
                  variant="primary"
                  busy={save.isPending}
                  onClick={() => save.mutate()}
                >
                  Save story
                </Button>
              </div>
              <ol className="mt-3 space-y-2">
                {draft.slides.map((s, i) => (
                  <li key={s.id} className="rounded-2xl bg-white/5 p-3">
                    <div className="flex items-center gap-2">
                      <Badge>{s.kind.replace(/_/g, ' ')}</Badge>
                      <span className="flex-1" />
                      <button
                        aria-label={`Move ${s.kind} up`}
                        onClick={() => move(i, -1)}
                        className="grid size-8 place-items-center rounded-full hover:bg-white/10"
                      >
                        <ArrowUp className="size-4" />
                      </button>
                      <button
                        aria-label={`Move ${s.kind} down`}
                        onClick={() => move(i, 1)}
                        className="grid size-8 place-items-center rounded-full hover:bg-white/10"
                      >
                        <ArrowDown className="size-4" />
                      </button>
                    </div>
                    <Switch
                      id={`inc-${s.id}`}
                      label="Include"
                      checked={s.include}
                      onChange={(v) =>
                        setDraft({
                          ...draft,
                          slides: draft.slides.map((x) =>
                            x.id === s.id ? { ...x, include: v } : x,
                          ),
                        })
                      }
                    />
                    <label className="block text-xs text-ink-300" htmlFor={`cap-${s.id}`}>
                      Caption (also the accessible text)
                    </label>
                    <input
                      id={`cap-${s.id}`}
                      className={`${inputClass} mt-1 h-10 text-sm`}
                      maxLength={200}
                      value={s.caption}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          slides: draft.slides.map((x) =>
                            x.id === s.id ? { ...x, caption: e.target.value } : x,
                          ),
                        })
                      }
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
                    {s.items && s.items.length > 0 && (
                      <p className="mt-2 text-xs text-ink-300">{s.items.join(' · ')}</p>
                    )}
                  </li>
                ))}
              </ol>
              <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-pill bg-white/10 px-4 py-2 text-sm font-semibold hover:bg-white/20">
                <ImagePlus className="size-4" />{' '}
                {uploading ? 'Uploading…' : 'Add a photo (private)'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  disabled={uploading}
                  onChange={(e) => e.target.files?.[0] && uploadPhoto(e.target.files[0])}
                />
              </label>
              <p className="mt-1 text-xs text-ink-400">
                Only your own photos are used. Location and camera metadata are removed when the
                video is rendered.
              </p>
            </Card>
            {trip.data && canOrganize(trip.data.me.role) && head.data && (
              <SharePanel tripId={tripId} revisionId={head.data.revision.id} />
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}

function Preview({ story, tripId }: { story: Story; tripId: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(Math.round(FPS * 0.8)); // poster frame after the title fades in
  const [images, setImages] = useState<
    Record<string, { width: number; height: number; image: unknown }>
  >({});
  const n = useMemo(() => totalFrames(story, FPS), [story]);
  useEffect(() => {
    const ids = story.slides.filter((s) => s.kind === 'photo' && s.photoId).map((s) => s.photoId!);
    void Promise.all(
      ids.map(async (id) => {
        const { url } = await api<{ url: string }>(`/api/v1/uploads/${id}`);
        const img = new Image();
        img.src = url;
        await img.decode();
        return [id, { width: img.naturalWidth, height: img.naturalHeight, image: img }] as const;
      }),
    )
      .then((pairs) => setImages(Object.fromEntries(pairs)))
      .catch(() => undefined);
  }, [story, tripId]);
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (c)
      drawFrame(c as unknown as Ctx2D, story, frame, {
        width: 540,
        height: 960,
        fps: FPS,
        fontFamily: 'Inter, sans-serif',
        reducedMotion: reduced,
        images,
      });
  }, [frame, story, reduced, images]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const t0 = performance.now() - (frame / FPS) * 1000;
    const loop = (now: number) => {
      const f = Math.floor(((now - t0) / 1000) * FPS);
      if (f >= n) {
        setPlaying(false);
        setFrame(n - 1);
        return;
      }
      setFrame(f);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, n]);
  const included = story.slides.filter((s) => s.include);
  return (
    <div>
      <canvas
        ref={ref}
        width={540}
        height={960}
        className="aspect-[9/16] w-full rounded-2xl"
        role="img"
        aria-label={`Recap preview: ${included
          .map((s) => s.caption)
          .filter(Boolean)
          .join('. ')}`}
      />
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          icon={playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          onClick={() => (frame >= n - 1 ? (setFrame(0), setPlaying(true)) : setPlaying(!playing))}
        >
          {playing ? 'Pause' : 'Play'}
        </Button>
        <input
          type="range"
          min={0}
          max={n - 1}
          value={frame}
          onChange={(e) => setFrame(Number(e.target.value))}
          aria-label="Preview position"
          className="flex-1 accent-[#ff6b4a]"
        />
        <span className="font-mono text-xs text-ink-400">
          {(frame / FPS).toFixed(1)}s / {(n / FPS).toFixed(0)}s
        </span>
      </div>
    </div>
  );
}

function SharePanel({ tripId, revisionId }: { tripId: string; revisionId: string }) {
  const qc = useQueryClient();
  const [region, setRegion] = useState('Rajasthan');
  const [costs, setCosts] = useState(false);
  const [preview, setPreview] = useState<{
    snapshot: { events: unknown[]; travelers: { name: string }[] };
    excluded: string[];
  } | null>(null);
  const pubs = useQuery({
    queryKey: ['pubs', tripId],
    queryFn: () =>
      api<{ items: { id: string; slug: string; status: string; expiresAt: string | null }[] }>(
        `/api/v1/trips/${tripId}/publications`,
      ),
  });
  const body = {
    revisionId,
    region,
    include: { costs, routes: true, notes: false },
    interests: [],
  };
  return (
    <Card>
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
        <Share2 className="size-5 text-mint" /> Share a sanitised itinerary
      </h2>
      <p className="mt-1 text-xs text-ink-400">
        Private by default. Preview exactly what becomes public before publishing.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-ink-300">
          Region
          <input
            className={`${inputClass} mt-1 h-10 text-sm`}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            maxLength={60}
          />
        </label>
        <Switch
          id="pub-costs"
          label="Include estimated costs"
          checked={costs}
          onChange={setCosts}
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            api<typeof preview>(`/api/v1/trips/${tripId}/publications/preview`, {
              method: 'POST',
              json: body,
            })
              .then(setPreview)
              .catch((e: Error) => toast(e.message, 'risk'))
          }
        >
          Preview what is shared
        </Button>
        {preview && (
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              api<{ url: string }>(`/api/v1/trips/${tripId}/publications`, {
                method: 'POST',
                json: body,
              })
                .then((r) => {
                  toast(`Published: ${r.url}`, 'ok');
                  void qc.invalidateQueries({ queryKey: ['pubs', tripId] });
                })
                .catch((e: Error) => toast(e.message, 'risk'))
            }
          >
            Publish
          </Button>
        )}
      </div>
      {preview && (
        <div className="mt-3 rounded-2xl bg-white/5 p-3 text-sm">
          <p>
            Shared: {preview.snapshot.events.length} stops, travelers shown as{' '}
            {preview.snapshot.travelers.map((t) => t.name).join(', ')}.
          </p>
          <p className="mt-1 text-xs text-ink-400">Never shared: {preview.excluded.join(', ')}.</p>
        </div>
      )}
      {pubs.data && pubs.data.items.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {pubs.data.items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <Link href={`/p/${p.slug}`} className="text-saffron hover:underline">
                /p/{p.slug}
              </Link>
              <Badge tone={p.status === 'published' ? 'ok' : 'neutral'}>{p.status}</Badge>
              {p.status === 'published' && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    api(`/api/v1/publications/${p.id}`, { method: 'DELETE' }).then(() =>
                      qc.invalidateQueries({ queryKey: ['pubs', tripId] }),
                    )
                  }
                >
                  Unpublish
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-ink-400">
        Unpublishing stops new access. Copies people already downloaded or forked are not affected.
      </p>
      {pubs.error && <ErrorNote error={pubs.error} />}
    </Card>
  );
}
