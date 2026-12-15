import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { compactBoxes, type Box } from '../review-model';

/* A text selection inside one PDF page, waiting for the user to highlight it or cancel. */
export type PendingSelection = {
  page: number;
  text: string;
  boxes: Box[];
  /* Popover position inside the scrollable viewer content, in pixels. */
  anchor: { top: number; left: number };
  /* Selections made with the keyboard move focus to the popover. */
  viaKeyboard: boolean;
};

type Caret = { node: Node; offset: number };

const caretAt = (x: number, y: number): Caret | null => {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
};

/*
 * Caret for a point in a text layer. Points between text items (margins, line gaps)
 * are moved onto the nearest text item, so a drag that starts or passes over empty
 * space still selects the text the user is aiming at.
 */
const caretInLayer = (layer: Element, x: number, y: number): Caret | null => {
  let best: DOMRect | null = null;
  let bestDistance = Infinity;
  layer.querySelectorAll(':scope > span').forEach((span) => {
    const rect = span.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    // Vertical distance counts more, so the nearest line is chosen before the nearest column.
    const distance = dy * 4 + dx;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = rect;
    }
  });
  if (!best) return null;
  const rect = best as DOMRect;
  const clampedX = Math.min(Math.max(x, rect.left + 1), rect.right - 1);
  const clampedY = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
  const caret = caretAt(clampedX, clampedY);
  return caret && layer.contains(caret.node) ? caret : null;
};

const pageOf = (node: Node | null) =>
  (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('.pdf-review-page') ?? null;

/* Reads the current selection when it lies within the text of a single page. */
const readSelection = (viewer: HTMLElement, viaKeyboard: boolean): PendingSelection | null => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  const page = pageOf(selection.anchorNode);
  if (!text || !page || page !== pageOf(selection.focusNode) || !viewer.contains(page)) return null;
  const range = selection.getRangeAt(0);
  const pageRect = page.getBoundingClientRect();
  if (!pageRect.width || !pageRect.height) return null;
  const boxes = compactBoxes(
    Array.from(range.getClientRects()).map((rect) => ({
      left: (rect.left - pageRect.left) / pageRect.width,
      top: (rect.top - pageRect.top) / pageRect.height,
      width: rect.width / pageRect.width,
      height: rect.height / pageRect.height,
    })),
  ).filter((box) => box.left < 1 && box.top < 1 && box.left + box.width > 0 && box.top + box.height > 0);
  if (!boxes.length) return null;
  const bounds = range.getBoundingClientRect();
  const viewerRect = viewer.getBoundingClientRect();
  return {
    page: Number(page.dataset.page),
    text,
    boxes,
    anchor: {
      top: bounds.bottom - viewerRect.top + viewer.scrollTop + 8,
      left: Math.max(8, bounds.left + bounds.width / 2 - viewerRect.left + viewer.scrollLeft),
    },
    viaKeyboard,
  };
};

/*
 * Watches text selection in the PDF viewer for mouse, touch and keyboard (caret browsing).
 * The selection is offered as a pending selection; nothing is created until the user confirms.
 */
export const useTextSelection = (viewerRef: RefObject<HTMLElement | null>, enabled: boolean) => {
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const pointerDownRef = useRef(false);
  const lastInputWasKeyboardRef = useRef(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const clear = useCallback(() => {
    setPending(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!enabled || !viewer) {
      setPending(null);
      return undefined;
    }
    let timer = 0;
    const evaluate = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Keep the popover while the user works in it (focus moved there with the keyboard).
        if (popoverRef.current?.contains(document.activeElement)) return;
        setPending(readSelection(viewer, lastInputWasKeyboardRef.current));
      }, 120);
    };
    const onSelectionChange = () => {
      if (!pointerDownRef.current) evaluate();
    };

    // Mouse drags are anchored to the nearest text, including drags that start in a margin.
    let dragLayer: Element | null = null;
    let anchor: Caret | null = null;
    const onMouseDown = (event: MouseEvent) => {
      lastInputWasKeyboardRef.current = false;
      const layer = (event.target as Element | null)?.closest?.('.textLayer');
      if (event.button !== 0 || event.detail > 1 || !layer || !viewer.contains(layer)) return;
      anchor = caretInLayer(layer, event.clientX, event.clientY);
      if (!anchor) return;
      event.preventDefault();
      dragLayer = layer;
      pointerDownRef.current = true;
      window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, anchor.node, anchor.offset);
    };
    const onMouseMove = (event: MouseEvent) => {
      if (!dragLayer || !anchor) return;
      const focus = caretInLayer(dragLayer, event.clientX, event.clientY);
      if (focus) window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    };
    const onMouseUp = () => {
      if (!dragLayer) return;
      dragLayer = null;
      anchor = null;
      pointerDownRef.current = false;
      evaluate();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') pointerDownRef.current = true;
      lastInputWasKeyboardRef.current = false;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      pointerDownRef.current = false;
      evaluate();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === 'Shift') {
        lastInputWasKeyboardRef.current = true;
        evaluate();
      }
    };

    document.addEventListener('selectionchange', onSelectionChange);
    viewer.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    viewer.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('keyup', onKeyUp);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
      viewer.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      viewer.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('keyup', onKeyUp);
    };
  }, [enabled, viewerRef]);

  return { pending, clear, popoverRef };
};
