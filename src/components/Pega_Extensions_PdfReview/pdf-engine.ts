/*
 * PDF.js setup. This module is loaded on demand (see hooks/usePdfDocument.ts), so
 * PDF.js is only downloaded when a PDF is actually displayed.
 *
 * Worker strategy:
 * 1. Try a real Web Worker, so parsing and rendering preparation run off the main thread.
 *    The worker file is emitted by webpack as a separate asset. The ".js" copy produced by
 *    scripts/prepare-pdf-worker.mjs is used because Pega's library publisher only
 *    archives files ending in ".js".
 *    Browsers start workers only from the page's origin. When Pega serves component files
 *    from another origin, the worker is started through a same-origin blob module that
 *    imports it, which works only if that origin allows CORS and the page's
 *    Content-Security-Policy allows blob: workers.
 * 2. If the worker cannot be started or does not report ready in time, fall back to
 *    PDF.js's main-thread "fake worker" (the previous behavior). The fallback code is
 *    a separate chunk that is only downloaded when it is needed.
 */
import { AnnotationMode, getDocument, PDFWorker, TextLayer } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

export { AnnotationMode, TextLayer };

const WORKER_READY_TIMEOUT_MS = 5000;

export type EngineMode = 'worker' | 'main-thread';
let setup: Promise<{ mode: EngineMode; worker: PDFWorker | null }> | null = null;

const startWorker = () =>
  new Promise<Worker>((resolve, reject) => {
    const url = new URL('pdfjs-dist/build/pdf.worker.min.js', import.meta.url);
    const crossOrigin = url.origin !== window.location.origin;
    const source = crossOrigin
      ? URL.createObjectURL(new Blob(['await import(' + JSON.stringify(url.href) + ');'], { type: 'text/javascript' }))
      : url.href;
    let worker: Worker;
    try {
      worker = new Worker(source, { type: 'module' });
    } catch (error) {
      if (crossOrigin) URL.revokeObjectURL(source);
      reject(error);
      return;
    }
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      if (crossOrigin) URL.revokeObjectURL(source);
      if (error) {
        worker.terminate();
        reject(error);
      } else {
        resolve(worker);
      }
    };
    // The PDF.js worker announces itself with a "ready" message once its code has loaded.
    const onMessage = (event: MessageEvent) => {
      if (event.data?.action === 'ready') finish();
    };
    const onError = () => finish(new Error('the worker script could not be loaded'));
    const timer = window.setTimeout(
      () => finish(new Error('the worker did not start in time')),
      WORKER_READY_TIMEOUT_MS,
    );
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
  });

const loadMainThreadWorker = async () => {
  const { WorkerMessageHandler } = await import('pdfjs-dist/build/pdf.worker.min.mjs');
  (
    globalThis as typeof globalThis & { pdfjsWorker?: { WorkerMessageHandler: typeof WorkerMessageHandler } }
  ).pdfjsWorker = { WorkerMessageHandler };
};

/* Decided once per page load and shared by all documents. */
const getEngine = () => {
  setup ??= (async () => {
    try {
      if (typeof Worker === 'undefined') throw new Error('Web Workers are not available');
      const worker = await startWorker();
      return { mode: 'worker' as const, worker: PDFWorker.fromPort({ port: worker }) as PDFWorker };
    } catch (error) {
      // Kept as a single informational line so the mode can be checked in the browser console.
      console.info('[PdfReview] PDF.js runs on the main thread:', error instanceof Error ? error.message : error);
      await loadMainThreadWorker();
      return { mode: 'main-thread' as const, worker: null };
    }
  })();
  return setup;
};

export const getEngineMode = async () => (await getEngine()).mode;

/* Opens a PDF. destroy() cancels loading or releases the document. */
export const loadDocument = (data: Uint8Array) => {
  let task: PDFDocumentLoadingTask | null = null;
  let destroyed = false;
  const promise: Promise<PDFDocumentProxy> = getEngine().then(({ worker }) => {
    if (destroyed) throw new Error('Loading was cancelled.');
    task = worker ? getDocument({ data, worker }) : getDocument({ data });
    return task.promise;
  });
  return {
    promise,
    destroy: () => {
      destroyed = true;
      return task?.destroy();
    },
  };
};
