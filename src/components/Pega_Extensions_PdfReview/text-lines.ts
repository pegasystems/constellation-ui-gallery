/*
 * Line numbers for highlighted text.
 *
 * PDFs have no line numbers, so lines are derived from the positions of the PDF.js text
 * items: items whose baselines are at the same height form one line, and lines are
 * numbered from the top of the page. The calculation uses the page at scale 1 in PDF
 * coordinates, so the numbers do not depend on zoom, window size or which pages are
 * rendered. Text in side-by-side columns at the same height counts as one line.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Box, TextLocation } from './review-model';

type Matrix = number[];
export type TextItemLike = { str?: string; transform?: Matrix };
/* Vertical extent of a line as a fraction of the page height. */
export type TextLine = { top: number; bottom: number };
/* A box taller than this many lines is not horizontal text, so no line number applies. */
const MAX_BOX_LINES = 2.5;

/* Same as PDF.js Util.transform: m1 x m2. */
const multiply = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

export const computeTextLines = (items: TextItemLike[], viewportTransform: Matrix, pageHeight: number) => {
  const glyphs = items
    .filter((item) => item.str && item.str.trim() && Array.isArray(item.transform))
    .map((item) => multiply(viewportTransform, item.transform as Matrix))
    // Rotated text (for example a margin stamp) does not form lines from top to bottom.
    .filter((matrix) => Math.abs(matrix[1]) <= 0.1 * Math.abs(matrix[0]))
    .map((matrix) => {
      const size = Math.hypot(matrix[2], matrix[3]) || 1;
      return { baseline: matrix[5], size };
    })
    .sort((a, b) => a.baseline - b.baseline);
  const lines: { baseline: number; top: number; bottom: number; size: number }[] = [];
  for (const glyph of glyphs) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(glyph.baseline - last.baseline) <= 0.5 * Math.min(glyph.size, last.size)) {
      last.top = Math.min(last.top, glyph.baseline - glyph.size);
      last.bottom = Math.max(last.bottom, glyph.baseline + 0.25 * glyph.size);
      continue;
    }
    lines.push({
      baseline: glyph.baseline,
      top: glyph.baseline - glyph.size,
      bottom: glyph.baseline + 0.25 * glyph.size,
      size: glyph.size,
    });
  }
  return lines.map((line): TextLine => ({ top: line.top / pageHeight, bottom: line.bottom / pageHeight }));
};

/*
 * Finds the first and last line covered by the highlight boxes (1-based). Returns only
 * the page when any box does not lie on a detected line: a line number is never guessed.
 */
export const locateBoxes = (lines: TextLine[], boxes: Box[], page: number): TextLocation => {
  if (!lines.length || !boxes.length) return { page };
  const indexes = boxes.map((box) => {
    const center = box.top + box.height / 2;
    return lines.findIndex(
      (line) => center >= line.top && center <= line.bottom && box.height <= MAX_BOX_LINES * (line.bottom - line.top),
    );
  });
  if (indexes.includes(-1)) return { page };
  return { page, startLine: Math.min(...indexes) + 1, endLine: Math.max(...indexes) + 1 };
};

const cache = new WeakMap<PDFDocumentProxy, Map<number, Promise<TextLine[]>>>();

/* Text lines of one page, computed once per document. */
export const loadPageLines = (document: PDFDocumentProxy, pageNumber: number): Promise<TextLine[]> => {
  let pages = cache.get(document);
  if (!pages) {
    pages = new Map();
    cache.set(document, pages);
  }
  let lines = pages.get(pageNumber);
  if (!lines) {
    lines = document.getPage(pageNumber).then(async (page) => {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      return computeTextLines(content.items as TextItemLike[], viewport.transform, viewport.height);
    });
    lines.catch(() => pages?.delete(pageNumber));
    pages.set(pageNumber, lines);
  }
  return lines;
};

/* Page and line location of a highlight; falls back to the page alone when lines cannot be read. */
export const locateHighlight = async (document: PDFDocumentProxy | null, page: number, boxes: Box[]) => {
  if (!document) return { page };
  try {
    return locateBoxes(await loadPageLines(document, page), boxes, page);
  } catch {
    return { page };
  }
};
