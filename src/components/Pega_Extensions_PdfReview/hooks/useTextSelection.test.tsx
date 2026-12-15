import { act, renderHook } from '@testing-library/react';
import { useTextSelection } from './useTextSelection';

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;

/* Two 600 x 800 pages with one line of text each, inside a scrollable viewer. */
const buildViewer = () => {
  const viewer = document.createElement('section');
  [1, 2].forEach((number) => {
    const page = document.createElement('div');
    page.className = 'pdf-review-page';
    page.dataset.page = String(number);
    page.getBoundingClientRect = () => rect(0, (number - 1) * 820, 600, 800);
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    const span = document.createElement('span');
    span.textContent = 'Line on page ' + number;
    layer.appendChild(span);
    page.appendChild(layer);
    viewer.appendChild(page);
  });
  viewer.getBoundingClientRect = () => rect(0, 0, 640, 600);
  document.body.appendChild(viewer);
  return viewer;
};

beforeAll(() => {
  Range.prototype.getClientRects = () => [rect(60, 80, 120, 16), rect(60, 80, 120, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect(60, 80, 120, 16);
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

const select = (start: Node, startOffset: number, end: Node, endOffset: number) => {
  window.getSelection()?.setBaseAndExtent(start, startOffset, end, endOffset);
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: true }));
    jest.advanceTimersByTime(200);
  });
};

test('offers a keyboard selection within one page, with merged page-relative boxes', () => {
  const viewer = buildViewer();
  const { result } = renderHook(() => useTextSelection({ current: viewer }, true));
  const text = viewer.querySelector('[data-page="1"] span')!.firstChild!;
  select(text, 0, text, 4);
  expect(result.current.pending).toMatchObject({
    page: 1,
    text: 'Line',
    boxes: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }],
    viaKeyboard: true,
  });
  expect(result.current.pending?.anchor).toEqual({ top: 104, left: 120 });
});

test('ignores selections that span pages or lie outside the viewer, and when disabled', () => {
  const viewer = buildViewer();
  const { result, rerender } = renderHook(({ enabled }) => useTextSelection({ current: viewer }, enabled), {
    initialProps: { enabled: true },
  });
  const first = viewer.querySelector('[data-page="1"] span')!.firstChild!;
  const second = viewer.querySelector('[data-page="2"] span')!.firstChild!;
  select(first, 0, second, 4);
  expect(result.current.pending).toBeNull();

  const outside = document.createElement('p');
  outside.textContent = 'Elsewhere';
  document.body.appendChild(outside);
  select(outside.firstChild!, 0, outside.firstChild!, 4);
  expect(result.current.pending).toBeNull();

  select(first, 0, first, 4);
  expect(result.current.pending).not.toBeNull();
  rerender({ enabled: false });
  expect(result.current.pending).toBeNull();
});

test('clear removes the pending selection and the browser selection', () => {
  const viewer = buildViewer();
  const { result } = renderHook(() => useTextSelection({ current: viewer }, true));
  const text = viewer.querySelector('[data-page="1"] span')!.firstChild!;
  select(text, 0, text, 4);
  act(() => result.current.clear());
  expect(result.current.pending).toBeNull();
  expect(window.getSelection()?.isCollapsed).toBe(true);
});
