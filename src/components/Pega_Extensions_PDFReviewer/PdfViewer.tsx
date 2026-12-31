import {
  type CSSProperties,
  type FormEvent,
  forwardRef,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, DateTimeDisplay, Flex, Icon, Input, Text } from '@pega/cosmos-react-core';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { type Box, type Highlight, type SearchMatch, threadComments, threadId, useTranslate } from './utils';
import {
  StyledComment,
  StyledCommentBody,
  StyledCommentList,
  StyledEmptyViewer,
  StyledHighlight,
  StyledHighlightLayer,
  StyledMarkComments,
  StyledMarkCommentsHeader,
  StyledMarkCommentsHint,
  StyledMarkThread,
  StyledPage,
  StyledPageInput,
  StyledSearchCount,
  StyledSearchField,
  StyledSearchMatch,
  StyledTextLayer,
  StyledToolbar,
  StyledViewer,
  StyledZoomValue,
} from './styles';
import { MAX_SCALE, MIN_SCALE, type PdfEngine, type PdfSearch, type Size, zoomStep } from './hooks';

type MarkCommentsProps = {
  /* The highlights at one position, each with at least one comment. */
  highlights: Highlight[];
  /* Opened with a click: stays until it is closed and can be scrolled. */
  pinned: boolean;
  style: CSSProperties;
  popoverRef: RefObject<HTMLDivElement>;
  onClose: () => void;
};

/*
 * Every comment and reply of the highlights under the pointer, shown next to them on the page. The
 * review panel shows the same threads for keyboard and screen reader users.
 */
export const MarkComments = ({ highlights, pinned, style, popoverRef, onClose }: MarkCommentsProps) => {
  const t = useTranslate();

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Pinned comments also close with a click elsewhere on the PDF. The review panel can be used
  // while they are open.
  useEffect(() => {
    if (!pinned) return undefined;
    const previous = document.activeElement;
    // Focus makes the arrow and page keys scroll the comments.
    popoverRef.current?.focus({ preventScroll: true });
    const onMouseDown = (event: globalThis.MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('[data-page]') && !popoverRef.current?.contains(target)) onClose();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      // The focus was in the comments: give it back.
      if (document.activeElement === document.body && previous instanceof HTMLElement) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [onClose, pinned, popoverRef]);

  const [cutOff, setCutOff] = useState(false);
  useLayoutEffect(() => {
    const element = popoverRef.current;
    setCutOff(element !== null && element.scrollHeight > element.clientHeight);
  }, [highlights, popoverRef, style]);

  return (
    <StyledMarkComments
      ref={popoverRef}
      $pinned={pinned}
      role={pinned ? 'dialog' : 'tooltip'}
      aria-label={pinned ? t('Comments') : undefined}
      tabIndex={-1}
      style={style}
    >
      {pinned && (
        <StyledMarkCommentsHeader>
          <Text variant='h4'>{t('Comments')}</Text>
          <Button variant='simple' icon compact label={t('Close comments')} onClick={onClose}>
            <Icon name='times' />
          </Button>
        </StyledMarkCommentsHeader>
      )}
      {highlights.map((highlight) => (
        <StyledMarkThread key={highlight.id}>
          {highlight.createdBy && <Text variant='secondary'>{t('Highlighted by {0}', highlight.createdBy.name)}</Text>}
          <StyledCommentList>
            {threadComments(highlight.comments).map(({ comment, depth, parent }) => (
              <StyledComment key={comment.id} $depth={depth}>
                <Flex container={{ wrap: 'wrap', alignItems: 'baseline', colGap: 0.5 }}>
                  <Text as='strong'>{comment.author?.name || t('Unknown reviewer')}</Text>
                  {parent && (
                    <Text variant='secondary'>{t('Reply to {0}', parent.author?.name || t('Unknown reviewer'))}</Text>
                  )}
                  {comment.createdAt && (
                    <Text variant='secondary'>
                      <DateTimeDisplay variant='datetime' value={comment.createdAt} />
                    </Text>
                  )}
                </Flex>
                <StyledCommentBody>{comment.body}</StyledCommentBody>
              </StyledComment>
            ))}
          </StyledCommentList>
        </StyledMarkThread>
      ))}
      {!pinned && cutOff && (
        <StyledMarkCommentsHint>
          <Text variant='secondary'>{t('Click the highlight to keep the comments open and scroll.')}</Text>
        </StyledMarkCommentsHint>
      )}
    </StyledMarkComments>
  );
};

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
  /* Temporary matches of the current search. */
  matches: SearchMatch[];
  currentMatchId: string;
  viewerRef: RefObject<HTMLElement>;
  onMeasure: (number: number, baseSize: Size) => void;
  onActivate: (id: string) => void;
};

/* Comments of the highlights at one position. They show while the pointer is on a highlight. */
type OpenComments = {
  ids: string[];
  style: CSSProperties;
  /* A click pins them, so that they stay open until they are closed. */
  pinned: boolean;
  /* Closed with Escape; they show again when the pointer returns to the highlight. */
  dismissed?: boolean;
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

/* Tells whether the pointer is on a box of the page. */
const pointerTest = (event: MouseEvent<HTMLDivElement>) => {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  return (box: Box) => x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
};

const withComments = (highlights: Highlight[]) => highlights.filter((item) => item.comments.length > 0);

/*
 * One page: canvas, transparent PDF.js text layer for selection, and highlights drawn
 * underneath the text layer so they never block selecting text. Renders only while
 * `active` and releases the canvas memory when it scrolls away.
 */
export const PdfPage = memo(function PdfPage({
  document,
  engine,
  number,
  baseSize,
  scale,
  active,
  highlights,
  ownsHighlights,
  activeId,
  matches,
  currentMatchId,
  viewerRef,
  onMeasure,
  onActivate,
}: PageProps) {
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
        if (!context) throw new Error('Canvas unavailable.');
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

  const [comments, setComments] = useState<OpenComments | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Read from `highlights`, so that a comment added meanwhile is shown too.
  const shown =
    comments && !comments.dismissed
      ? withComments(comments.ids.flatMap((id) => highlights.find((item) => item.id === id) ?? []))
      : [];
  const pinned = comments?.pinned === true && shown.length > 0;
  const closeComments = useCallback(
    () => setComments((current) => (current && !current.pinned ? { ...current, dismissed: true } : null)),
    [],
  );
  const showComments = (event: MouseEvent<HTMLDivElement>, marks: Highlight[], pin: boolean) => {
    // Next to the line under the pointer: the end of a long highlight can be out of sight.
    const boxes = marks.flatMap((item) => item.boxes).filter(pointerTest(event));
    const viewer = viewerRef.current?.getBoundingClientRect();
    const above = viewer ? event.clientY > viewer.top + viewer.height / 2 : false;
    // At most 60% of the page wide (see styles.ts), so it starts in the first 40% to stay on the page.
    setComments({
      ids: marks.map((item) => item.id).reverse(),
      pinned: pin,
      style: {
        left: Math.min(0.4, ...boxes.map((box) => box.left)) * 100 + '%',
        ...(above
          ? { bottom: (1 - Math.min(...boxes.map((box) => box.top))) * 100 + '%' }
          : { top: Math.max(...boxes.map((box) => box.top + box.height)) * 100 + '%' }),
      },
    });
  };

  // Highlights are below the text layer, so find those under the pointer by position.
  // Reviewers may mark the same text, so there can be several; the topmost is first.
  const marksAt = (event: MouseEvent<HTMLDivElement>) => {
    const contains = pointerTest(event);
    return [...highlights].reverse().filter((item) => item.boxes.some(contains));
  };
  // Clicking again on marks that cover each other selects the next one.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (window.getSelection()?.isCollapsed === false || popoverRef.current?.contains(event.target as Node)) return;
    const marks = marksAt(event);
    const next = marks[(marks.findIndex((item) => threadId(item) === activeId) + 1) % marks.length];
    if (next) onActivate(threadId(next));
    const commented = withComments(marks);
    if (commented.length) showComments(event, commented, true);
  };
  const onMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (pinned) return;
    // Not while text is being selected.
    const marks = event.buttons ? [] : withComments(marksAt(event));
    const ids = marks.map((item) => item.id).reverse();
    if (ids.join() === (comments?.ids.join() ?? '')) return;
    if (marks.length) showComments(event, marks, false);
    else setComments(null);
  };
  const hideUnlessPinned = () => {
    if (!pinned) setComments(null);
  };

  const place = (box: Box) => ({
    left: box.left * width,
    top: box.top * height,
    width: box.width * width,
    height: box.height * height,
  });

  return (
    // Mouse shortcut only; every highlight is also reachable with the keyboard in the review panel.
    <StyledPage
      data-page={number}
      style={{ width, height }}
      onClick={onClick}
      onMouseDown={hideUnlessPinned}
      onMouseMove={onMouseMove}
      onMouseLeave={hideUnlessPinned}
    >
      <canvas ref={canvasRef} role='img' aria-label={t('PDF page {0}', number)} />
      <StyledHighlightLayer aria-hidden='true'>
        {highlights.flatMap((highlight) =>
          highlight.boxes.map((box) => (
            <StyledHighlight
              key={[highlight.id, box.left, box.top, box.width].join('-')}
              $active={threadId(highlight) === activeId}
              data-highlight-id={highlight.id}
              data-active={threadId(highlight) === activeId}
              style={place(box)}
            />
          )),
        )}
        {active &&
          matches.flatMap((match) =>
            match.boxes.map((box) => (
              <StyledSearchMatch
                key={[match.id, box.left, box.top].join('-')}
                $current={match.id === currentMatchId}
                data-match-id={match.id}
                data-current={match.id === currentMatchId}
                style={place(box)}
              />
            )),
          )}
      </StyledHighlightLayer>
      {/* The class name PDF.js uses for this layer. */}
      <StyledTextLayer className='textLayer' ref={textRef} />
      {comments && shown.length > 0 && (
        <MarkComments
          highlights={shown}
          pinned={pinned}
          style={comments.style}
          popoverRef={popoverRef}
          onClose={closeComments}
        />
      )}
    </StyledPage>
  );
});

/* Pages within one viewport height above or below the visible area are rendered in advance. */
const RENDER_MARGIN = '100% 0px';
/* How long after a jump the viewer may correct its position, so it never moves unexpectedly later. */
const SCROLL_AGAIN_MS = 3000;

type Target = Pick<Highlight, 'page' | 'boxes'>;

export type PdfViewerHandle = {
  scrollToHighlight: (highlight: Target) => void;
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
  matchesByPage?: Map<number, SearchMatch[]>;
  currentMatchId?: string;
  /* Called with the size of page 1 at scale 1, used for fit-to-width. */
  onBaseSize?: (size: Size | null) => void;
  onCurrentPageChange?: (page: number) => void;
  /* The scrollable element. */
  viewerRef: RefObject<HTMLElement>;
  /* Overlays positioned in the scrollable content, such as the actions for a text selection. */
  children?: ReactNode;
  /* Shown while there is no document. */
  empty?: ReactNode;
  label: string;
};

const NO_HIGHLIGHTS: Highlight[] = [];
const NO_MATCHES: SearchMatch[] = [];

const pageNumbers = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

/*
 * Lays out every page as a placeholder of the right size (so scrolling, page navigation
 * and "go to highlight" work for the whole document) but renders only the pages near
 * the visible area.
 */
export const PdfViewer = forwardRef<PdfViewerHandle, ViewerProps>(function PdfViewer(
  {
    document,
    engine,
    scale,
    highlightsByPage,
    ownsHighlights = false,
    activeId,
    onActivate,
    matchesByPage,
    currentMatchId = '',
    onBaseSize,
    onCurrentPageChange,
    viewerRef,
    children,
    empty,
    label,
  },
  ref,
) {
  const t = useTranslate();
  const [sizeError, setSizeError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [defaultSize, setDefaultSize] = useState<Size | null>(null);
  const [sizes, setSizes] = useState<Record<number, Size>>({});
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set());

  // Placeholder size for pages that have not been rendered yet: the size of page 1.
  useEffect(() => {
    setDefaultSize(null);
    setSizeError(false);
    setSizes({});
    setVisible(new Set());
    onBaseSize?.(null);
    if (!document) return undefined;
    let active = true;
    void Promise.resolve()
      .then(() => document.getPage(1))
      .then((page) => {
        if (!active) return;
        const viewport = page.getViewport({ scale: 1 });
        const size = { width: viewport.width, height: viewport.height };
        setDefaultSize(size);
        onBaseSize?.(size);
      })
      .catch(() => {
        if (active) setSizeError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt, document, onBaseSize]);

  const pageCount = document && defaultSize ? document.numPages : 0;

  useEffect(() => {
    const root = viewerRef.current;
    if (!root || !pageCount) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(new Set(pageNumbers(pageCount)));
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
    root.querySelectorAll('[data-page]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [pageCount, viewerRef]);

  // Keep the same part of the document in view when the zoom level changes.
  const previousScaleRef = useRef(scale);
  useLayoutEffect(() => {
    const root = viewerRef.current;
    const ratio = scale / previousScaleRef.current;
    previousScaleRef.current = scale;
    if (root && ratio !== 1) {
      root.scrollTop *= ratio;
      root.scrollLeft *= ratio;
    }
  }, [scale, viewerRef]);

  // Report the page at the top third of the viewport as the current page.
  useEffect(() => {
    const root = viewerRef.current;
    if (!root || !pageCount || !onCurrentPageChange) return undefined;
    let frame = 0;
    let current = 0;
    const update = () => {
      frame = 0;
      const line = root.scrollTop + root.clientHeight / 3;
      const pages = root.querySelectorAll<HTMLElement>('[data-page]');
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
  }, [onCurrentPageChange, pageCount, scale, viewerRef]);

  const pageElement = useCallback(
    (page: number) => viewerRef.current?.querySelector<HTMLElement>('[data-page="' + page + '"]') ?? null,
    [viewerRef],
  );

  const scrollToBox = useCallback(
    ({ page, boxes }: Target) => {
      const root = viewerRef.current;
      const element = pageElement(page);
      if (!root || !element) return;
      const box = boxes[0];
      root.scrollTo({
        top: Math.max(0, element.offsetTop + (box ? box.top * element.offsetHeight : 0) - root.clientHeight / 3),
        left: Math.max(0, element.offsetLeft + (box ? box.left * element.offsetWidth : 0) - root.clientWidth / 3),
        behavior: 'smooth',
      });
    },
    [pageElement, viewerRef],
  );

  // A page that was not rendered yet has the size of page 1. If its real size is different,
  // the target has moved by the time it is rendered, so scroll to it once more.
  const targetRef = useRef<{ highlight: Target; until: number } | null>(null);
  useLayoutEffect(() => {
    const target = targetRef.current;
    if (!target || !sizes[target.highlight.page]) return;
    targetRef.current = null;
    if (Date.now() < target.until) scrollToBox(target.highlight);
  }, [scrollToBox, sizes]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToHighlight: (highlight) => {
        targetRef.current = { highlight, until: Date.now() + SCROLL_AGAIN_MS };
        scrollToBox(highlight);
      },
      scrollToPage: (page) => {
        targetRef.current = null;
        const element = pageElement(page);
        if (element) viewerRef.current?.scrollTo({ top: Math.max(0, element.offsetTop - 8), behavior: 'smooth' });
      },
    }),
    [pageElement, scrollToBox, viewerRef],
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
    <StyledViewer aria-label={label} ref={viewerRef} tabIndex={0}>
      {!pageCount && sizeError && (
        <StyledEmptyViewer role='alert'>
          <Text>{t('Unable to render this page.')}</Text>
          <Button onClick={() => setAttempt((value) => value + 1)}>{t('Retry')}</Button>
        </StyledEmptyViewer>
      )}
      {!pageCount && !sizeError && empty}
      {document &&
        engine &&
        defaultSize &&
        pageNumbers(pageCount).map((number) => (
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
            // Only pages that show them are told about changes, so that the others do not render again.
            activeId={highlightsByPage.get(number)?.some((item) => threadId(item) === activeId) ? activeId : ''}
            matches={matchesByPage?.get(number) ?? NO_MATCHES}
            currentMatchId={currentMatchId.startsWith(number + ':') ? currentMatchId : ''}
            viewerRef={viewerRef}
            onMeasure={onMeasure}
            onActivate={onActivate}
          />
        ))}
      {children}
    </StyledViewer>
  );
});

type SearchBarProps = {
  search: PdfSearch;
  /* False when the review is read-only: searching is possible, highlighting is not. */
  canHighlight: boolean;
  highlighting: boolean;
  onHighlightAll: () => void;
  onClose: () => void;
};

/* Finds a word or phrase in the whole PDF and highlights all matches on request. */
export const SearchBar = ({ search, canHighlight, highlighting, onHighlightAll, onClose }: SearchBarProps) => {
  const t = useTranslate();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const { status, matches, index, step } = search;
  const total = matches.length;
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  };
  const summary = {
    idle: search.isTooShort ? t('Type at least 2 characters') : '',
    searching: t('Searching…'),
    error: t('The text of this PDF could not be searched.'),
    done: total ? t('Match {0} of {1}', index + 1, total) : t('No matches'),
  }[status];
  return (
    <StyledToolbar role='search' aria-label={t('Search in PDF')}>
      <StyledSearchField>
        <Input
          ref={inputRef}
          type='search'
          label={t('Word or phrase')}
          labelHidden
          placeholder={t('Word or phrase')}
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </StyledSearchField>
      <StyledSearchCount role='status'>{summary}</StyledSearchCount>
      <Flex container={{ alignItems: 'center', gap: 0.25 }}>
        <Button variant='simple' icon compact label={t('Previous match')} disabled={!total} onClick={() => step(-1)}>
          <Icon name='caret-up' />
        </Button>
        <Button variant='simple' icon compact label={t('Next match')} disabled={!total} onClick={() => step(1)}>
          <Icon name='caret-down' />
        </Button>
      </Flex>
      {canHighlight && (
        <Button compact disabled={!total || highlighting} onClick={onHighlightAll}>
          {t('Highlight all matches')}
        </Button>
      )}
    </StyledToolbar>
  );
};

type ToolbarProps = {
  scale: number;
  fitWidth: boolean;
  page: number;
  pageCount: number;
  onScale: (scale: number) => void;
  onFitWidth: () => void;
  onPage: (page: number) => void;
  searchOpen: boolean;
  onToggleSearch: () => void;
};

/* Page navigation, search toggle, zoom and fit-to-width for the PDF viewer. */
export const ViewerToolbar = ({
  scale,
  fitWidth,
  page,
  pageCount,
  onScale,
  onFitWidth,
  onPage,
  searchOpen,
  onToggleSearch,
}: ToolbarProps) => {
  const t = useTranslate();
  const [typed, setTyped] = useState(String(page));
  useEffect(() => setTyped(String(page)), [page]);
  const goToTyped = () => {
    const target = Math.min(pageCount, Math.max(1, Math.round(Number(typed)) || page));
    setTyped(String(target));
    onPage(target);
  };
  // Closing the search from inside it would leave the keyboard focus nowhere.
  const searchRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const wasOpenRef = useRef(searchOpen);
  useEffect(() => {
    if (wasOpenRef.current && !searchOpen && document.activeElement === document.body) searchRef.current?.focus();
    wasOpenRef.current = searchOpen;
  }, [searchOpen]);
  const disabled = pageCount === 0;
  return (
    <StyledToolbar role='group' aria-label={t('PDF viewer controls')}>
      <Flex
        container={{ alignItems: 'center', gap: 0.25 }}
        as='form'
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          goToTyped();
        }}
      >
        <Button
          variant='simple'
          icon
          compact
          label={t('Previous page')}
          disabled={disabled || page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <Icon name='caret-left' />
        </Button>
        <StyledPageInput
          label={t('Page number')}
          labelHidden
          inputMode='numeric'
          value={disabled ? '' : typed}
          disabled={disabled}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={() => {
            if (typed !== String(page)) goToTyped();
          }}
        />
        <Text variant='secondary'>{t('of {0}', pageCount)}</Text>
        <Button
          variant='simple'
          icon
          compact
          label={t('Next page')}
          disabled={disabled || page >= pageCount}
          onClick={() => onPage(page + 1)}
        >
          <Icon name='caret-right' />
        </Button>
      </Flex>
      <Flex container={{ alignItems: 'center', gap: 0.25 }}>
        <Button
          ref={searchRef}
          variant='simple'
          icon
          compact
          label={t('Search in PDF')}
          aria-pressed={searchOpen}
          disabled={disabled}
          onClick={onToggleSearch}
        >
          <Icon name='search' />
        </Button>
        <Button
          variant='simple'
          icon
          compact
          label={t('Zoom out')}
          disabled={disabled || scale <= MIN_SCALE}
          onClick={() => onScale(zoomStep(scale, -1))}
        >
          <Icon name='minus' />
        </Button>
        <StyledZoomValue aria-live='polite'>{Math.round(scale * 100)}%</StyledZoomValue>
        <Button
          variant='simple'
          icon
          compact
          label={t('Zoom in')}
          disabled={disabled || scale >= MAX_SCALE}
          onClick={() => onScale(zoomStep(scale, 1))}
        >
          <Icon name='plus' />
        </Button>
        <Button
          variant='simple'
          icon
          compact
          label={t('Fit to width')}
          aria-pressed={fitWidth}
          disabled={disabled}
          onClick={onFitWidth}
        >
          <Icon name='arrow-left-right' />
        </Button>
      </Flex>
    </StyledToolbar>
  );
};
