import { createDecipheriv } from 'node:crypto';
import type { Job, JobType, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db, Prisma } from '@roamtwice/db';
import { major, type PlanDocument, type PrivateInputs } from '@roamtwice/domain';
import { defaultShocks, runStressAsync, type Shock } from '@roamtwice/simulation';
import type { Story } from '@roamtwice/story';
import type { RenderJob } from './render';

/**
 * Job processors, separated from process wiring (index.ts) so they can be driven in-process by
 * integration tests with a test database, Redis and queue names.
 */
export interface JobDeps {
  readonly db: Db;
  readonly redis: Redis;
  readonly key: Buffer;
  readonly log: {
    info: (o: object, m: string) => void;
    warn: (o: object, m: string) => void;
  };
  /** Encode the recap video and store it. Injected so the ffmpeg pipeline stays in render.ts. */
  readonly renderer: {
    render: (
      job: RenderJob,
      opts: {
        onProgress: (pct: number) => Promise<void> | void;
        isCancelled: () => Promise<boolean>;
      },
    ) => Promise<{ bytes: Buffer; frames: number; ms: number }>;
    store: (key: string, bytes: Buffer) => Promise<void>;
  };
  /** Queues inspected by stale-row recovery (simulation and render). */
  readonly queues?: { readonly simulation: Queue; readonly render: Queue };
}

const LIVE_STATES: JobType[] = ['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'];

export const STALE_RUN_ERROR =
  'The worker stopped before this run finished. Start the run again to retry.';
export const STALE_RENDER_ERROR =
  'The renderer stopped before this video finished. Render it again to retry.';

export function createProcessors(deps: JobDeps) {
  const { db, redis, log, key } = deps;

  function decrypt(token: string): string {
    const [, iv, tag, ct] = token.split('.');
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv!, 'base64url'));
    d.setAuthTag(Buffer.from(tag!, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct!, 'base64url')), d.final()]).toString('utf8');
  }

  async function privateInputs(tripId: string): Promise<PrivateInputs> {
    const rows = await db.privateInput.findMany({
      where: { tripId },
      select: { travelerId: true, budgetCipher: true, currency: true },
    });
    return {
      budgets: Object.fromEntries(
        rows
          .filter((r) => r.budgetCipher)
          .map((r) => [
            r.travelerId,
            // Stress summaries are visible to every member: ceilings at ₹1,000 resolution (the
            // same rounding the API applies to other travelers' ceilings), never exact.
            {
              amountMinor: Math.floor(Number(decrypt(r.budgetCipher!)) / 100_000) * 100_000,
              currency: r.currency,
            },
          ]),
      ),
    };
  }

  function publishProgress(tripId: string, runId: string, progress: number, status: string) {
    const env = {
      v: 1,
      id: `job-${runId}-${progress}`,
      name: 'job.progress',
      tripId,
      at: new Date().toISOString(),
      payload: { runId, progress, status },
    };
    void redis
      .publish(`ephemeral:${tripId}`, JSON.stringify({ ...env, origin: 'worker' }))
      .catch(() => undefined);
  }

  /** F09: large stress jobs. The base revision and evidence are frozen by the run record. */
  async function stressJob(job: Job<{ runId: string }>) {
    const run = await db.stressRun.findUnique({ where: { id: job.data.runId } });
    if (!run) return { skipped: 'missing' };
    if (run.status === 'completed' || run.status === 'cancelled') return { skipped: run.status };
    const rev = await db.revision.findUnique({ where: { id: run.revisionId } });
    if (!rev) throw new Error('Revision missing');
    const doc = rev.document as unknown as PlanDocument;
    const cfg = run.config as { seed: number; runs: number; repair: boolean; preset: string };
    let priv = await privateInputs(run.tripId);
    if (Object.keys(priv.budgets).length === 0 && doc.sample)
      priv = { budgets: Object.fromEntries(doc.travelers.map((t) => [t.id, major(8000)])) };
    const shocks: Shock[] =
      cfg.preset === 'none'
        ? []
        : cfg.preset === 'late-start-90'
          ? [
              {
                id: 'late-start-90',
                kind: 'day_delay',
                dayId: doc.days[doc.days.length - 1]!.id,
                probability: 1,
                minutes: { type: 'fixed', value: 90 },
                source: 'Preset: last day starts 90 minutes late',
              },
            ]
          : defaultShocks(doc);
    await db.stressRun.update({
      where: { id: run.id },
      data: { status: 'running', startedAt: new Date(), progress: 0 },
    });
    const started = Date.now();
    let lastWrite = 0;
    const { summary, timedOut } = await runStressAsync(
      doc,
      priv,
      { seed: cfg.seed, runs: cfg.runs, shocks, repair: cfg.repair },
      {
        chunk: 50,
        deadlineMs: 120_000,
        isCancelled: async () => (await redis.get(`cancel:${run.id}`)) === '1',
        onProgress: async (done, total) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          if (Date.now() - lastWrite > 250 || done === total) {
            lastWrite = Date.now();
            publishProgress(run.tripId, run.id, pct, 'running');
            await db.stressRun.update({ where: { id: run.id }, data: { progress: pct } });
            await job.updateProgress(pct);
          }
        },
      },
    );
    const cancelled = summary.cancelled && !timedOut;
    const ms = Date.now() - started;
    await db.stressRun.update({
      where: { id: run.id },
      data: {
        status: cancelled ? 'cancelled' : timedOut ? 'failed' : 'completed',
        error: timedOut ? 'Timed out after 120 s; partial results kept' : null,
        progress:
          summary.completed === summary.requested
            ? 100
            : Math.round((summary.completed / Math.max(1, summary.requested)) * 100),
        finishedAt: new Date(),
        summary: {
          ...summary,
          computeMs: ms,
          queueDelayMs: run.startedAt ? 0 : started - run.createdAt.getTime(),
        } as unknown as Prisma.InputJsonValue,
      },
    });
    publishProgress(run.tripId, run.id, 100, cancelled ? 'cancelled' : 'completed');
    log.info({ runId: run.id, runs: summary.completed, ms }, 'stress run finished');
    return { completed: summary.completed, ms };
  }

  async function simulation(job: Job) {
    try {
      return await stressJob(job as Job<{ runId: string }>);
    } catch (err) {
      await db.stressRun
        .update({
          where: { id: (job.data as { runId: string }).runId },
          data: {
            status: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) ? 'failed' : 'queued',
            error: (err as Error).message.slice(0, 500),
          },
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async function ops(job: Job) {
    if (job.name === 'echo') {
      const result = {
        echoedAt: Date.now(),
        queuedAt: job.data.at,
        latencyMs: Date.now() - job.data.at,
      };
      await db.jobRecord
        .update({
          where: { id: String(job.id) },
          data: { status: 'completed', attempts: job.attemptsMade + 1, result },
        })
        .catch(() => undefined);
      return result;
    }
    if (job.name === 'purge') return purge();
    return null;
  }

  /** Retention: expire heavy transient data and stale guest drafts; recover orphaned job rows. */
  async function purge() {
    const now = new Date();
    const [drafts, runs, idem, grants] = await Promise.all([
      db.guestDraft.deleteMany({ where: { expiresAt: { lt: now } } }),
      db.stressRun.updateMany({
        where: { expiresAt: { lt: now }, summary: { not: undefined } },
        data: { summary: undefined },
      }),
      db.idempotencyRecord.deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - 7 * 864e5) } },
      }),
      db.locationGrant.updateMany({
        where: { expiresAt: { lt: now }, lastLat: { not: null } },
        data: { lastLat: null, lastLng: null },
      }),
    ]);
    const recovered = deps.queues ? await recoverStale() : { runs: 0, renders: 0 };
    const out = {
      drafts: drafts.count,
      runs: runs.count,
      idempotency: idem.count,
      grants: grants.count,
      recoveredRuns: recovered.runs,
      recoveredRenders: recovered.renders,
    };
    log.info(out, 'retention purge');
    return out;
  }

  /** F11: asynchronous, cancellable, retryable recap video renders. */
  async function render(job: Job) {
    const { recapId } = job.data as { recapId: string };
    const recap = await db.recap.findUnique({ where: { id: recapId } });
    if (!recap || recap.renderState === 'cancelled') return { skipped: true };
    const story = recap.story as unknown as Story;
    const photoIds = story.slides
      .filter((s) => s.kind === 'photo' && s.include && s.photoId)
      .map((s) => s.photoId!);
    // Only the recap owner's own, validated photos can be rendered.
    const uploads = await db.upload.findMany({
      where: {
        id: { in: photoIds },
        ownerId: recap.ownerId,
        status: 'ready',
        purpose: 'photo',
        deletedAt: null,
      },
    });
    await db.recap.update({
      where: { id: recapId },
      data: { renderState: 'rendering', progress: 0, renderError: null },
    });
    try {
      const out = await deps.renderer.render(
        { story, photoKeys: Object.fromEntries(uploads.map((u) => [u.id, u.objectKey])) },
        {
          onProgress: async (pct) => {
            await db.recap.update({ where: { id: recapId }, data: { progress: pct } });
            publishProgress(recap.tripId, recapId, pct, 'rendering');
          },
          isCancelled: async () => (await redis.get(`cancel:render:${recapId}`)) === '1',
        },
      );
      const objectKey = `renders/${recapId}.mp4`;
      await deps.renderer.store(objectKey, out.bytes);
      await db.recap.update({
        where: { id: recapId },
        data: {
          renderState: 'ready',
          progress: 100,
          renderKey: objectKey,
          expiresAt: new Date(Date.now() + 30 * 864e5),
        },
      });
      publishProgress(recap.tripId, recapId, 100, 'ready');
      log.info(
        { recapId, frames: out.frames, ms: out.ms, bytes: out.bytes.length },
        'recap rendered',
      );
      return { frames: out.frames, ms: out.ms };
    } catch (err) {
      const cancelled = (err as Error).message === 'cancelled';
      const final = cancelled || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await db.recap.update({
        where: { id: recapId },
        data: {
          renderState: cancelled ? 'cancelled' : final ? 'failed' : 'queued',
          renderError: cancelled ? null : (err as Error).message.slice(0, 300),
        },
      });
      if (cancelled) return { cancelled: true };
      throw err;
    }
  }

  /**
   * A job that BullMQ fails without running the processor (stalled more than the allowed limit
   * after a worker crash) never reaches the processor's catch block. Reconcile its row so it is
   * reported as failed instead of staying 'running'/'rendering' forever.
   */
  async function onFailed(queue: 'simulation' | 'render', job: Job | undefined, err: Error) {
    if (!job) return;
    const state = await job.getState().catch(() => 'unknown');
    if (state !== 'failed') return; // a retry is scheduled; the next attempt owns the row
    const reason = /stalled/i.test(err.message)
      ? queue === 'simulation'
        ? STALE_RUN_ERROR
        : STALE_RENDER_ERROR
      : err.message;
    if (queue === 'simulation') {
      const runId = (job.data as { runId?: string }).runId;
      if (!runId) return;
      await db.stressRun.updateMany({
        where: { id: runId, status: { in: ['queued', 'running'] } },
        data: { status: 'failed', error: reason.slice(0, 500), finishedAt: new Date() },
      });
    } else {
      const recapId = (job.data as { recapId?: string }).recapId;
      if (!recapId) return;
      await db.recap.updateMany({
        where: { id: recapId, renderState: { in: ['queued', 'rendering'] } },
        data: { renderState: 'failed', renderError: reason.slice(0, 300) },
      });
    }
  }

  /**
   * Mark rows whose queue job no longer exists (Redis data lost, job removed, worker crashed
   * after the job was dropped) as failed with a reason. Rows with a live job are left to BullMQ's
   * stalled-job handling. `graceMs` protects rows created moments before their job is enqueued.
   */
  async function recoverStale(graceMs = 60_000): Promise<{ runs: number; renders: number }> {
    if (!deps.queues) return { runs: 0, renders: 0 };
    const cutoff = new Date(Date.now() - graceMs);
    const liveIds = async (q: Queue, field: 'runId' | 'recapId') =>
      new Set(
        (await q.getJobs(LIVE_STATES))
          .map((j) => (j?.data as Record<string, string> | undefined)?.[field])
          .filter((id): id is string => !!id),
      );
    const liveRuns = await liveIds(deps.queues.simulation, 'runId');
    const liveRenders = await liveIds(deps.queues.render, 'recapId');
    const runs = await db.stressRun.updateMany({
      where: {
        status: { in: ['queued', 'running'] },
        createdAt: { lt: cutoff },
        id: { notIn: [...liveRuns] },
      },
      data: { status: 'failed', error: STALE_RUN_ERROR, finishedAt: new Date() },
    });
    const renders = await db.recap.updateMany({
      where: {
        renderState: { in: ['queued', 'rendering'] },
        updatedAt: { lt: cutoff },
        id: { notIn: [...liveRenders] },
      },
      data: { renderState: 'failed', renderError: STALE_RENDER_ERROR },
    });
    if (runs.count || renders.count)
      log.warn({ runs: runs.count, renders: renders.count }, 'recovered orphaned job rows');
    return { runs: runs.count, renders: renders.count };
  }

  return { simulation, ops, render, purge, onFailed, recoverStale };
}
export type Processors = ReturnType<typeof createProcessors>;
