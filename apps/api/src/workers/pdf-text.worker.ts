/**
 * Isolated PDF text extraction (F01 imports). Runs in a worker thread with its own memory limit;
 * the parent kills it on timeout. Receives the file bytes, returns plain text only (no rendering,
 * no scripts, no network).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';

const { bytes, maxPages } = workerData as { bytes: Uint8Array; maxPages: number };
try {
  // pdf.js in unpdf runs without eval and without rendering; only the text layer is read.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), {
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pages = Math.min(pdf.numPages, maxPages);
  const { text } = await extractText(pdf, { mergePages: false });
  const kept = (Array.isArray(text) ? text : [text]).slice(0, pages).join('\n');
  parentPort!.postMessage({ ok: true, text: kept.slice(0, 50_000), pages: pdf.numPages });
} catch (err) {
  parentPort!.postMessage({ ok: false, error: (err as Error).message.slice(0, 200) });
}
