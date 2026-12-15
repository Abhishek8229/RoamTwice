import { Worker } from 'node:worker_threads';

/**
 * Extract the text layer of a PDF in an isolated worker thread (memory-capped, time-limited).
 * Scanned PDFs without a text layer return empty text; the traveler then types the details.
 */
export function extractPdfText(
  bytes: Buffer,
  opts: { timeoutMs?: number; maxPages?: number } = {},
): Promise<{ text: string; pages: number }> {
  // Built output has dist/workers/pdf-text.worker.js next to dist/index.js; tsx runs the .ts source.
  const url = import.meta.url.endsWith('.ts')
    ? new URL('../workers/pdf-text.worker.ts', import.meta.url)
    : new URL('./workers/pdf-text.worker.js', import.meta.url);
  return new Promise((resolve, reject) => {
    const worker = new Worker(url, {
      workerData: { bytes: new Uint8Array(bytes), maxPages: opts.maxPages ?? 10 },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('PDF text extraction timed out'));
    }, opts.timeoutMs ?? 8000);
    worker.once('message', (m: { ok: boolean; text?: string; pages?: number; error?: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (m.ok) resolve({ text: m.text ?? '', pages: m.pages ?? 0 });
      else reject(new Error(m.error ?? 'PDF could not be read'));
    });
    worker.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
