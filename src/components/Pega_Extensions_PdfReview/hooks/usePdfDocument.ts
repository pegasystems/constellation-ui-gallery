import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Highlight } from '../review-model';

export type PdfEngine = typeof import('../pdf-engine');

type PdfDocumentState = {
  document: PDFDocumentProxy | null;
  engine: PdfEngine | null;
  error: string;
  /* Highlights stored in the PDF, or null when its annotations cannot be read or changed. */
  embedded: Highlight[] | null;
};
const EMPTY: PdfDocumentState = { document: null, engine: null, error: '', embedded: null };

const readEmbedded = async (bytes: Uint8Array) => {
  try {
    const { readAnnotations } = await import('../pdf-annotations');
    return await readAnnotations(bytes);
  } catch (error) {
    console.info('[PdfReview] PDF annotations are not available:', error instanceof Error ? error.message : error);
    return null;
  }
};

/*
 * Opens PDF bytes with PDF.js and destroys the document when the bytes change or on
 * unmount. PDF.js is imported on demand, so its code is downloaded only when a PDF exists.
 */
export const usePdfDocument = (bytes: Uint8Array | null) => {
  const [state, setState] = useState<PdfDocumentState>(EMPTY);

  useEffect(() => {
    setState(EMPTY);
    if (!bytes) return undefined;
    let active = true;
    let destroy: (() => unknown) | null = null;
    import('../pdf-engine')
      .then((engine) => {
        if (!active) return undefined;
        // PDF.js may transfer (detach) the buffer it is given; keep the cached bytes intact.
        const loading = engine.loadDocument(bytes.slice());
        destroy = loading.destroy;
        return loading.promise.then(async (document) => {
          const embedded = await readEmbedded(bytes);
          if (active) setState({ document, engine, error: '', embedded });
        });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({ ...EMPTY, error: error instanceof Error ? error.message : String(error) });
        }
      });
    return () => {
      active = false;
      void destroy?.();
    };
  }, [bytes]);

  return state;
};
