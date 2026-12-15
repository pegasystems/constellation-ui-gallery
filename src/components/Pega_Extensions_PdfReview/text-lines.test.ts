import { computeTextLines, locateBoxes, locateHighlight } from './text-lines';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/* A US Letter page (612 x 792) at scale 1: PDF y grows upwards, viewport y downwards. */
const viewportTransform = [1, 0, 0, -1, 0, 792];
const item = (str: string, x: number, baseline: number, size = 12) => ({
  str,
  transform: [size, 0, 0, size, x, baseline],
});
const items = [
  item('Title', 72, 720, 18),
  item('First line, part one', 72, 690),
  item('part two', 300, 690.5),
  item('Second line', 72, 672),
  item('   ', 72, 660),
  item('Third line', 72, 654),
];

test('groups text items into lines numbered from the top of the page', () => {
  const lines = computeTextLines(items, viewportTransform, 792);
  expect(lines).toHaveLength(4);
  // Line 2 covers baseline 102 from the top (792 - 690), 12pt high.
  expect(lines[1].top).toBeCloseTo((792 - 690.5 - 12) / 792, 4);
  expect(lines[1].bottom).toBeCloseTo((792 - 690 + 3) / 792, 4);
});

test('maps highlight boxes to start and end lines', () => {
  const lines = computeTextLines(items, viewportTransform, 792);
  const box = (lineTop: number) => ({ left: 0.1, top: (792 - lineTop - 10) / 792, width: 0.3, height: 11 / 792 });
  expect(locateBoxes(lines, [box(690)], 3)).toEqual({ page: 3, startLine: 2, endLine: 2 });
  expect(locateBoxes(lines, [box(690), box(672), box(654)], 3)).toEqual({ page: 3, startLine: 2, endLine: 4 });
  expect(locateBoxes([], [box(690)], 3)).toEqual({ page: 3 });
});

test('reports only the page when a box is not on a detected line', () => {
  const lines = computeTextLines(items, viewportTransform, 792);
  const onLine = { left: 0.1, top: (792 - 700) / 792, width: 0.3, height: 11 / 792 };
  const belowText = { left: 0.1, top: 0.9, width: 0.3, height: 0.01 };
  expect(locateBoxes(lines, [onLine, belowText], 3)).toEqual({ page: 3 });
  // A tall, narrow box (vertical text) crosses several lines and belongs to none of them.
  expect(locateBoxes(lines, [{ left: 0.02, top: 0.05, width: 0.02, height: 0.2 }], 3)).toEqual({ page: 3 });
});

test('ignores rotated text when counting lines', () => {
  const rotated = { str: 'DRAFT', transform: [0, 12, -12, 0, 20, 680] };
  expect(computeTextLines([...items, rotated], viewportTransform, 792)).toEqual(
    computeTextLines(items, viewportTransform, 792),
  );
});

test('line numbers do not depend on the zoom level', () => {
  const zoomed = [2, 0, 0, -2, 0, 1584];
  const atScale1 = computeTextLines(items, viewportTransform, 792);
  const atScale2 = computeTextLines(items, zoomed, 1584);
  atScale1.forEach((line, index) => {
    expect(atScale2[index].top).toBeCloseTo(line.top, 6);
    expect(atScale2[index].bottom).toBeCloseTo(line.bottom, 6);
  });
});

test('reads lines through PDF.js and falls back to the page alone on failure', async () => {
  const document = {
    getPage: jest.fn(async () => ({
      getViewport: () => ({ transform: viewportTransform, height: 792 }),
      getTextContent: async () => ({ items }),
    })),
  } as unknown as PDFDocumentProxy;
  const box = { left: 0.1, top: (792 - 672 - 10) / 792, width: 0.3, height: 11 / 792 };
  await expect(locateHighlight(document, 1, [box])).resolves.toEqual({ page: 1, startLine: 3, endLine: 3 });
  await locateHighlight(document, 1, [box]);
  expect(document.getPage).toHaveBeenCalledTimes(1);
  const failing = { getPage: jest.fn().mockRejectedValue(new Error('x')) } as unknown as PDFDocumentProxy;
  await expect(locateHighlight(failing, 2, [box])).resolves.toEqual({ page: 2 });
});
