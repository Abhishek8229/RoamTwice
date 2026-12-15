import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { GlobalFonts, createCanvas, loadImage } from '@napi-rs/canvas';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  drawFrame,
  isReducedMotion,
  totalFrames,
  withoutLegacyRoute,
  type Ctx2D,
  type Story,
} from '@roamtwice/story';

const require = createRequire(import.meta.url);
const FONT_DIR = resolve(import.meta.dirname, '../assets/fonts');
let fontsReady = false;

function ensureFonts() {
  if (fontsReady) return;
  GlobalFonts.registerFromPath(resolve(FONT_DIR, 'NotoSans-Regular.ttf'), 'Noto Sans');
  GlobalFonts.registerFromPath(resolve(FONT_DIR, 'NotoSans-Bold.ttf'), 'Noto Sans');
  fontsReady = true;
}

export function s3FromEnv() {
  return new S3Client({
    region: process.env.S3_REGION ?? 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: process.env.S3_ACCESS_KEY_ID
      ? {
          accessKeyId: process.env.S3_ACCESS_KEY_ID,
          secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
        }
      : undefined,
  });
}

export interface RenderJob {
  readonly story: Story;
  readonly photoKeys: Readonly<Record<string, string>>;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
}

/**
 * Deterministic vertical video: frames drawn with the shared renderer and piped as raw RGBA
 * into ffmpeg (H.264, yuv420p, faststart). Photos are re-encoded through the canvas, which
 * drops EXIF and location metadata.
 */
export async function renderVideo(
  job: RenderJob,
  opts: {
    s3: S3Client;
    bucket: string;
    onProgress: (pct: number) => Promise<void> | void;
    isCancelled: () => Promise<boolean>;
  },
): Promise<{ bytes: Buffer; frames: number; ms: number }> {
  ensureFonts();
  const W = job.width ?? 720;
  const H = job.height ?? 1280;
  const fps = job.fps ?? 30;
  const images: Record<string, { width: number; height: number; image: unknown }> = {};
  for (const [id, key] of Object.entries(job.photoKeys)) {
    const obj = await opts.s3.send(new GetObjectCommand({ Bucket: opts.bucket, Key: key }));
    const img = await loadImage(Buffer.from(await obj.Body!.transformToByteArray()));
    images[id] = { width: img.width, height: img.height, image: img };
  }
  // Stories saved before the private-place filter lose their unfiltered route legs.
  const story = withoutLegacyRoute(job.story);
  const frames = totalFrames(story, fps);
  const reducedMotion = isReducedMotion(story);
  const ffmpegPath: string = require('ffmpeg-static');
  // MP4 with faststart needs a seekable output, so ffmpeg writes a temp file.
  const outFile = join(tmpdir(), `roamtwice-render-${randomUUID()}.mp4`);
  const started = Date.now();
  const ff = spawn(
    ffmpegPath,
    [
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${W}x${H}`,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-y',
      outFile,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let stderr = '';
  let exited = false;
  ff.on('exit', () => (exited = true));
  // If ffmpeg dies, writes fail with EPIPE/EOF; surface the ffmpeg error instead of crashing.
  ff.stdin.on('error', () => undefined);
  ff.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const done = new Promise<void>((res, rej) =>
    ff.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}: ${stderr.slice(0, 300)}`)),
    ),
  );
  done.catch(() => undefined); // observed below; avoid an unhandled rejection on cancel
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d') as unknown as Ctx2D;
  for (let f = 0; f < frames; f++) {
    if (exited) break;
    if (f % fps === 0) {
      if (await opts.isCancelled()) {
        ff.kill('SIGKILL');
        await rm(outFile, { force: true }).catch(() => undefined);
        throw new Error('cancelled');
      }
      await opts.onProgress(Math.round((f / frames) * 95));
    }
    drawFrame(ctx, story, f, {
      width: W,
      height: H,
      fps,
      fontFamily: 'Noto Sans',
      images,
      // The owner's reduced-motion choice is stored with the story; crops are applied per slide.
      reducedMotion,
    });
    const px = canvas.getContext('2d').getImageData(0, 0, W, H).data;
    const raw = Buffer.from(px.buffer, px.byteOffset, px.byteLength);
    if (!ff.stdin.write(raw)) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  try {
    await done;
    return { bytes: await readFile(outFile), frames, ms: Date.now() - started };
  } finally {
    await rm(outFile, { force: true });
  }
}

export async function upload(s3: S3Client, bucket: string, key: string, body: Buffer) {
  await s3.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'video/mp4' }),
  );
}
