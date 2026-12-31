/*
 * PDF.js setup. This module is loaded on demand (see usePdfDocument in hooks.ts), so PDF.js is only
 * downloaded when a PDF is displayed.
 *
 * PDF.js can parse in a Web Worker that it starts from a URL. Pega does not serve the files of a
 * component library from a plain URL: its asset loader fetches them with the session of the user.
 * The worker code is therefore imported like any other chunk and runs on the main thread, which
 * also needs no worker-src rule in the Content-Security-Policy. Only the pages near the visible
 * area are parsed and rendered, see PdfViewer.tsx.
 */
import {
  AnnotationMode,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  PDFWorker,
  TextLayer,
} from 'pdfjs-dist';

export { AnnotationMode, TextLayer };

let mainThreadWorker: Promise<PDFWorker> | null = null;

/*
 * PDF.js looks for the worker code in globalThis.pdfjsWorker when its first worker is created. The
 * previous value is put back, because another PDF.js version on the page must not find this one.
 */
const createWorker = async () => {
  const scope = globalThis as typeof globalThis & { pdfjsWorker?: unknown };
  const previous = scope.pdfjsWorker;
  // @ts-expect-error PDF.js has no types for its worker file.
  const { WorkerMessageHandler } = await import('pdfjs-dist/build/pdf.worker.min.mjs');
  scope.pdfjsWorker = { WorkerMessageHandler };
  try {
    const worker = new PDFWorker();
    await worker.promise;
    return worker;
  } finally {
    scope.pdfjsWorker = previous;
  }
};

/* Created once and shared by all documents. */
const getWorker = () => {
  mainThreadWorker ??= createWorker().catch((error: unknown) => {
    // A chunk that could not be fetched must not prevent opening a PDF later.
    mainThreadWorker = null;
    throw error;
  });
  return mainThreadWorker;
};

/* Opens a PDF. destroy() cancels loading or releases the document. */
export const loadDocument = (data: Uint8Array) => {
  let task: PDFDocumentLoadingTask | null = null;
  let destroyed = false;
  const promise: Promise<PDFDocumentProxy> = getWorker().then((worker) => {
    if (destroyed) throw new Error('Loading was cancelled.');
    // PDF.js must not turn fonts of a PDF someone uploaded into JavaScript code.
    task = getDocument({ data, worker, isEvalSupported: false });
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
