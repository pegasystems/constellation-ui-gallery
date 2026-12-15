import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Highlight } from '../review-model';
import type { PdfEngine } from '../hooks/usePdfDocument';
import { PdfPage, type Size } from './PdfPage';

/* Pages within one viewport height above or below the visible area are rendered in advance. */
const RENDER_MARGIN = '100% 0px';

export type PdfViewerHandle = {
  element: HTMLElement | null;
  scrollToHighlight: (highlight: Highlight) => void;
  scrollToPage: (page: number) => void;
};

type ViewerProps = {
  document: PDFDocumentProxy | null;
  engine: PdfEngine | null;
  scale: number;
  highlightsByPage: Map<number, Highlight[]>;
  /* True when highlightsByPage includes the highlights stored in the PDF itself. */
  ownsHighlights?: boolean;
  activeId: string;
  onActivate: (id: string) => void;
  /* Called with the size of page 1 at scale 1, used for fit-to-width. */
  onBaseSize?: (size: Size | null) => void;
  onCurrentPageChange?: (page: number) => void;
  /* Overlays positioned in the scrollable content, such as the selection popover. */
  children?: ReactNode;
  empty?: ReactNode;
  label: string;
};

const NO_HIGHLIGHTS: Highlight[] = [];

/*
 * Lays out every page as a placeholder of the right size (so scrolling, page navigation
 * and "go to highlight" work for the whole document) but renders only the pages near
 * the visible area.
 */
export const PdfViewer = forwardRef<PdfViewerHandle, ViewerProps>(
  (
    {
      document,
      engine,
      scale,
      highlightsByPage,
      ownsHighlights = false,
      activeId,
      onActivate,
      onBaseSize,
      onCurrentPageChange,
      children,
      empty,
      label,
    },
    ref,
  ) => {
    const sectionRef = useRef<HTMLElement>(null);
    const [defaultSize, setDefaultSize] = useState<Size | null>(null);
    const [sizes, setSizes] = useState<Record<number, Size>>({});
    const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set());

    // Placeholder size for pages that have not been rendered yet: the size of page 1.
    useEffect(() => {
      setDefaultSize(null);
      setSizes({});
      setVisible(new Set());
      onBaseSize?.(null);
      if (!document) return undefined;
      let active = true;
      void document.getPage(1).then((page) => {
        if (!active) return;
        const viewport = page.getViewport({ scale: 1 });
        const size = { width: viewport.width, height: viewport.height };
        setDefaultSize(size);
        onBaseSize?.(size);
      });
      return () => {
        active = false;
      };
    }, [document, onBaseSize]);

    const pageCount = document && defaultSize ? document.numPages : 0;

    useEffect(() => {
      const root = sectionRef.current;
      if (!root || !pageCount) return undefined;
      if (typeof IntersectionObserver === 'undefined') {
        setVisible(new Set(Array.from({ length: pageCount }, (_, index) => index + 1)));
        return undefined;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          setVisible((current) => {
            const next = new Set(current);
            entries.forEach((entry) => {
              const page = Number((entry.target as HTMLElement).dataset.page);
              if (entry.isIntersecting) next.add(page);
              else next.delete(page);
            });
            return next;
          });
        },
        { root, rootMargin: RENDER_MARGIN },
      );
      root.querySelectorAll('.pdf-review-page').forEach((element) => observer.observe(element));
      return () => observer.disconnect();
    }, [pageCount]);

    // Keep the same part of the document in view when the zoom level changes.
    const previousScaleRef = useRef(scale);
    useLayoutEffect(() => {
      const root = sectionRef.current;
      const ratio = scale / previousScaleRef.current;
      previousScaleRef.current = scale;
      if (root && ratio !== 1) {
        root.scrollTop *= ratio;
        root.scrollLeft *= ratio;
      }
    }, [scale]);

    // Report the page at the top third of the viewport as the current page.
    useEffect(() => {
      const root = sectionRef.current;
      if (!root || !pageCount || !onCurrentPageChange) return undefined;
      let frame = 0;
      let current = 0;
      const update = () => {
        frame = 0;
        const line = root.scrollTop + root.clientHeight / 3;
        const pages = root.querySelectorAll<HTMLElement>('.pdf-review-page');
        let low = 0;
        let high = pages.length - 1;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (pages[middle].offsetTop <= line) low = middle;
          else high = middle - 1;
        }
        const page = low + 1;
        if (page !== current) {
          current = page;
          onCurrentPageChange(page);
        }
      };
      const onScroll = () => {
        if (!frame) frame = window.requestAnimationFrame(update);
      };
      update();
      root.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        root.removeEventListener('scroll', onScroll);
        if (frame) window.cancelAnimationFrame(frame);
      };
    }, [onCurrentPageChange, pageCount, scale]);

    const pageElement = (page: number) =>
      sectionRef.current?.querySelector<HTMLElement>('.pdf-review-page[data-page="' + page + '"]') ?? null;

    useImperativeHandle(
      ref,
      () => ({
        element: sectionRef.current,
        scrollToHighlight: (highlight) => {
          const root = sectionRef.current;
          const element = pageElement(highlight.page);
          if (!root || !element) return;
          const box = highlight.boxes[0];
          root.scrollTo({
            top: Math.max(0, element.offsetTop + (box ? box.top * element.offsetHeight : 0) - root.clientHeight / 3),
            left: Math.max(0, element.offsetLeft + (box ? box.left * element.offsetWidth : 0) - root.clientWidth / 3),
            behavior: 'smooth',
          });
        },
        scrollToPage: (page) => {
          const root = sectionRef.current;
          const element = pageElement(page);
          if (root && element) root.scrollTo({ top: Math.max(0, element.offsetTop - 8), behavior: 'smooth' });
        },
      }),
      [],
    );

    const onMeasure = useCallback((page: number, size: Size) => {
      setSizes((current) => {
        const known = current[page];
        return known && known.width === size.width && known.height === size.height
          ? current
          : { ...current, [page]: size };
      });
    }, []);

    return (
      <section className='viewer' aria-label={label} ref={sectionRef}>
        {!pageCount && empty}
        {document &&
          engine &&
          defaultSize &&
          Array.from({ length: pageCount }, (_, index) => index + 1).map((number) => (
            <PdfPage
              key={number}
              document={document}
              engine={engine}
              number={number}
              baseSize={sizes[number] ?? defaultSize}
              scale={scale}
              active={visible.has(number)}
              highlights={highlightsByPage.get(number) ?? NO_HIGHLIGHTS}
              ownsHighlights={ownsHighlights}
              activeId={activeId}
              onMeasure={onMeasure}
              onActivate={onActivate}
            />
          ))}
        {children}
      </section>
    );
  },
);
