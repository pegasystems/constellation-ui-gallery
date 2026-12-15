import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PdfViewer } from './PdfViewer';
import type { PdfEngine } from '../hooks/usePdfDocument';
import type { Highlight } from '../review-model';

/* IntersectionObserver stand-in whose visibility the test controls. */
let observerCallback: IntersectionObserverCallback = () => undefined;
const observed: Element[] = [];
class FakeIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    observerCallback = callback;
  }
  observe = (element: Element) => observed.push(element);
  disconnect = () => undefined;
}

const showPages = (pages: number[], visible: boolean) =>
  act(() => {
    observerCallback(
      observed
        .filter((element) => pages.includes(Number((element as HTMLElement).dataset.page)))
        .map((target) => ({ target, isIntersecting: visible }) as IntersectionObserverEntry),
      {} as IntersectionObserver,
    );
  });

const createDocument = (numPages: number) => {
  const pages = new Map<number, { render: jest.Mock; cleanup: jest.Mock }>();
  const getPage = jest.fn(async (number: number) => {
    const page = {
      getViewport: () => ({ width: 600, height: 800 }),
      render: jest.fn(() => ({ promise: Promise.resolve(), cancel: jest.fn() })),
      streamTextContent: jest.fn(),
      cleanup: jest.fn(),
    };
    pages.set(number, page);
    return page;
  });
  return { document: { numPages, getPage } as unknown as PDFDocumentProxy, pages, getPage };
};

const engine = {
  TextLayer: jest.fn(() => ({ render: () => Promise.resolve(), cancel: jest.fn() })),
} as unknown as PdfEngine;

beforeEach(() => {
  observed.length = 0;
  (window as any).IntersectionObserver = FakeIntersectionObserver;
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete (window as any).IntersectionObserver;
});

const renderViewer = (
  document: PDFDocumentProxy,
  highlightsByPage = new Map<number, Highlight[]>(),
  { scale = 1, activeId = '', onActivate = jest.fn() } = {},
) =>
  render(
    <PdfViewer
      document={document}
      engine={engine}
      scale={scale}
      highlightsByPage={highlightsByPage}
      activeId={activeId}
      onActivate={onActivate}
      label='PDF document'
      empty='Empty'
    />,
  );

const passage: Highlight = {
  id: 'h1',
  page: 3,
  text: 'Passage',
  boxes: [{ left: 0.5, top: 0.25, width: 0.1, height: 0.01 }],
  comments: [],
};

test('lays out every page but renders only the pages near the visible area', async () => {
  const { document, pages } = createDocument(200);
  renderViewer(document);
  await waitFor(() => expect(observed).toHaveLength(200));
  expect(screen.getByLabelText('PDF page 200')).toBeInTheDocument();

  showPages([1, 2], true);
  await waitFor(() => expect(pages.get(2)?.render).toHaveBeenCalledTimes(1));
  expect(pages.get(1)?.render).toHaveBeenCalledTimes(1);
  // Only page 1 (placeholder size) and the two visible pages were requested from PDF.js.
  expect(pages.size).toBe(2);
  expect(engine.TextLayer).toHaveBeenCalledTimes(2);
});

test('releases a page when it leaves the visible area', async () => {
  const { document, pages } = createDocument(5);
  renderViewer(document);
  await waitFor(() => expect(observed).toHaveLength(5));
  showPages([3], true);
  await waitFor(() => expect(pages.get(3)?.render).toHaveBeenCalled());
  const canvas = screen.getByLabelText('PDF page 3') as HTMLCanvasElement;
  expect(canvas.width).toBeGreaterThan(0);

  showPages([3], false);
  expect(pages.get(3)?.cleanup).toHaveBeenCalled();
  expect(canvas.width).toBe(0);
});

test('draws highlights on placeholders before the page is rendered, scaled with the zoom level', async () => {
  const { document } = createDocument(3);
  const { container, rerender } = renderViewer(document, new Map([[3, [passage]]]));
  await waitFor(() => expect(container.querySelector('[data-highlight-id="h1"]')).not.toBeNull());
  const box = container.querySelector('[data-highlight-id="h1"]');
  expect(box).toHaveStyle({ left: '300px', top: '200px', width: '60px' });
  rerender(
    <PdfViewer
      document={document}
      engine={engine}
      scale={2}
      highlightsByPage={new Map([[3, [passage]]])}
      activeId='h1'
      onActivate={jest.fn()}
      label='PDF document'
    />,
  );
  const zoomed = container.querySelector('[data-highlight-id="h1"]');
  expect(zoomed).toHaveStyle({ left: '600px', top: '400px', width: '120px' });
  expect(zoomed).toHaveClass('active');
});

test('highlights do not block text selection and are activated by clicking their area', async () => {
  const { document } = createDocument(3);
  const onActivate = jest.fn();
  const { container } = renderViewer(document, new Map([[3, [passage]]]), { onActivate });
  await waitFor(() => expect(container.querySelector('[data-highlight-id="h1"]')).not.toBeNull());
  // The text layer is above the highlights, so selection starts on the text.
  const page = container.querySelector<HTMLElement>('.pdf-review-page[data-page="3"]')!;
  const layers = Array.from(page.children).map((child) => child.className);
  expect(layers.indexOf('textLayer')).toBeGreaterThan(layers.indexOf('highlight-layer'));
  jest.spyOn(page, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 800 } as DOMRect);
  fireEvent.click(page, { clientX: 320, clientY: 204 });
  expect(onActivate).toHaveBeenCalledWith('h1');
  fireEvent.click(page, { clientX: 10, clientY: 10 });
  expect(onActivate).toHaveBeenCalledTimes(1);
});
