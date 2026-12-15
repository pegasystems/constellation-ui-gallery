import { memo, useEffect, useRef, type MouseEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { Highlight } from '../review-model';
import type { PdfEngine } from '../hooks/usePdfDocument';
import { useTranslate } from '../localization';

export type Size = { width: number; height: number };

/* Same limit PDF.js uses by default; caps the memory of one page canvas at about 64 MB. */
const MAX_CANVAS_PIXELS = 4096 * 4096;

type PageProps = {
  document: PDFDocumentProxy;
  engine: PdfEngine;
  number: number;
  /* Page size at scale 1. */
  baseSize: Size;
  scale: number;
  /* True while the page is near the visible area and should be rendered. */
  active: boolean;
  highlights: Highlight[];
  /* True when `highlights` includes those stored in the PDF, so PDF.js must not draw them too. */
  ownsHighlights: boolean;
  activeId: string;
  onMeasure: (number: number, baseSize: Size) => void;
  onActivate: (id: string) => void;
};

/*
 * Hides the highlights of the PDF (and the icons of their replies) on the page canvas. They
 * are drawn as interactive highlights instead, and the file may be older than the review.
 */
const hideEmbeddedHighlights = async (document: PDFDocumentProxy, page: PDFPageProxy) => {
  const annotations = await page.getAnnotations();
  const highlightIds = new Set(annotations.filter((item) => item.subtype === 'Highlight').map((item) => item.id));
  annotations
    .filter((item) => highlightIds.has(item.id) || highlightIds.has(item.inReplyTo))
    .forEach((item) => document.annotationStorage.setValue(item.id, { noView: true }));
};

/*
 * One page: canvas, transparent PDF.js text layer for selection, and highlights drawn
 * underneath the text layer so they never block selecting text. Renders only while
 * `active` and releases the canvas memory when it scrolls away.
 */
export const PdfPage = memo(
  ({
    document,
    engine,
    number,
    baseSize,
    scale,
    active,
    highlights,
    ownsHighlights,
    activeId,
    onMeasure,
    onActivate,
  }: PageProps) => {
    const t = useTranslate();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const textRef = useRef<HTMLDivElement>(null);
    const width = baseSize.width * scale;
    const height = baseSize.height * scale;

    useEffect(() => {
      const canvas = canvasRef.current;
      const textContainer = textRef.current;
      if (!active || !canvas || !textContainer) return undefined;
      let cancelled = false;
      let page: PDFPageProxy | null = null;
      let render: RenderTask | null = null;
      let textLayer: InstanceType<PdfEngine['TextLayer']> | null = null;

      void document
        .getPage(number)
        .then(async (loaded) => {
          if (cancelled) return undefined;
          page = loaded;
          if (ownsHighlights) {
            await hideEmbeddedHighlights(document, loaded);
            if (cancelled) return undefined;
          }
          const base = loaded.getViewport({ scale: 1 });
          onMeasure(number, { width: base.width, height: base.height });
          const viewport = loaded.getViewport({ scale });
          const context = canvas.getContext('2d');
          if (!context) return undefined;
          const ratio = Math.min(
            window.devicePixelRatio || 1,
            Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)),
          );
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          canvas.style.width = viewport.width + 'px';
          canvas.style.height = viewport.height + 'px';
          textContainer.style.setProperty('--scale-factor', String(scale));
          textContainer.replaceChildren();
          render = loaded.render({
            canvasContext: context,
            viewport,
            ...(ownsHighlights ? { annotationMode: engine.AnnotationMode.ENABLE_STORAGE } : {}),
            transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
          });
          textLayer = new engine.TextLayer({
            textContentSource: loaded.streamTextContent(),
            container: textContainer,
            viewport,
          });
          return Promise.all([render.promise, textLayer.render()]);
        })
        .catch(() => {
          if (!cancelled) textContainer.textContent = t('Unable to render this page.');
        });

      return () => {
        cancelled = true;
        render?.cancel();
        textLayer?.cancel();
        textContainer.replaceChildren();
        // Release the bitmap memory and the page's PDF.js resources.
        canvas.width = 0;
        canvas.height = 0;
        page?.cleanup();
      };
    }, [active, document, engine, number, onMeasure, ownsHighlights, scale, t]);

    // Highlights are below the text layer, so find the clicked one by position.
    const onClick = (event: MouseEvent<HTMLDivElement>) => {
      if (window.getSelection()?.isCollapsed === false) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      const hit = [...highlights]
        .reverse()
        .find((item) =>
          item.boxes.some(
            (box) => x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height,
          ),
        );
      if (hit) onActivate(hit.id);
    };

    return (
      // Mouse shortcut only; every highlight is also reachable with the keyboard in the review panel.
      <div className='pdf-review-page' data-page={number} style={{ width, height }} onClick={onClick}>
        <canvas ref={canvasRef} aria-label={t('PDF page {0}', number)} />
        <div className='highlight-layer' aria-hidden='true'>
          {highlights.flatMap((highlight) =>
            highlight.boxes.map((box) => (
              <div
                className={highlight.id === activeId ? 'highlight active' : 'highlight'}
                data-highlight-id={highlight.id}
                key={[highlight.id, box.left, box.top, box.width].join('-')}
                style={{
                  left: box.left * width,
                  top: box.top * height,
                  width: box.width * width,
                  height: box.height * height,
                }}
              />
            )),
          )}
        </div>
        <div className='textLayer' ref={textRef} />
      </div>
    );
  },
);
