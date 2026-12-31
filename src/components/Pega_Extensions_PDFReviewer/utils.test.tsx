/* PDF names of annotation entries. cspell:words Annot Annots */
import { createRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { degrees, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import {
  applyOperation,
  applyOperations,
  buildSearchPage,
  canRemoveHighlight,
  compactBoxes,
  computeTextLines,
  createHighlightCache,
  createTranslate,
  emptyReview,
  findDuplicate,
  findMatches,
  getArchive,
  getCurrentOperator,
  getHighlights,
  type Highlight,
  loadSearchPage,
  locateBoxes,
  locateHighlight,
  mergeEmbedded,
  parseReview,
  readOperations,
  type ReviewComment,
  ReviewConflictError,
  type ReviewDocument,
  type SearchItem,
  serializeReview,
  shareGroupComments,
  threadComments,
} from './utils';
import { formatLocation } from './ReviewPanel';
import { MAX_SCALE, MIN_SCALE, type PdfEngine, useTextSelection, zoomStep } from './hooks';
import {
  buildChangeSet,
  type CaseAttachment,
  caseContextName,
  createCasePersistence,
  createFormPersistence,
  downloadPdf,
  isCurrentAssignee,
  isReviewersTurn,
  listCaseAttachments,
  NotLinkedError,
  selectAttachment,
  syncCaseEtag,
  toBytes,
  toPropertyKey,
  uploadPdf,
} from './case-api';
import { readAnnotations, writeAnnotations } from './pdf-annotations';
import { PdfViewer, ViewerToolbar } from './PdfViewer';

const mockWorkerCode = { WorkerMessageHandler: {} };
let mockWorkerCodeFails = false;
/* The worker code PDF.js finds when a worker is created. */
const mockSeen: unknown[] = [];

jest.mock('pdfjs-dist', () => ({
  AnnotationMode: {},
  TextLayer: class {},
  PDFWorker: jest.fn(() => {
    mockSeen.push((globalThis as any).pdfjsWorker);
    return { promise: Promise.resolve() };
  }),
  getDocument: jest.fn(() => ({ promise: Promise.resolve('document'), destroy: jest.fn() })),
}));
jest.mock('pdfjs-dist/build/pdf.worker.min.mjs', () => ({
  get WorkerMessageHandler() {
    if (mockWorkerCodeFails) throw new Error('chunk not loaded');
    return mockWorkerCode.WorkerMessageHandler;
  },
}));

describe('review model', () => {
  const highlight = (id: string, comments: Highlight['comments'] = []): Highlight => ({
    id,
    page: 1,
    text: 'Text ' + id,
    boxes: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }],
    comments,
  });
  const comment = (id: string) => ({ id, body: 'Comment ' + id, createdAt: '2026-01-01T00:00:00.000Z' });
  const bound = (highlights: unknown[] = []): ReviewDocument => ({
    ...emptyReview(),
    attachmentId: 'A1',
    fileName: 'a.pdf',
    highlights,
  });

  describe('parseReview', () => {
    test.each([undefined, null, '', '   '])('treats %p as an empty review', (raw) => {
      expect(parseReview(raw).status).toBe('empty');
    });

    test('reports truncated JSON as invalid instead of starting a new review', () => {
      const raw = serializeReview(bound([highlight('h1')]));
      const parsed = parseReview(raw.slice(0, raw.length - 10));
      expect(parsed.status).toBe('invalid');
    });

    test('reports unsupported versions and shapes as invalid', () => {
      expect(parseReview('{"version":2,"highlights":[]}').status).toBe('invalid');
      expect(parseReview('{"version":1}').status).toBe('invalid');
      expect(parseReview('[1,2]').status).toBe('invalid');
      expect(parseReview('"text"').status).toBe('invalid');
    });

    test('reads reviews saved by the previous version unchanged', () => {
      const legacy = JSON.stringify({
        version: 1,
        attachmentId: 'A1',
        fileName: 'a.pdf',
        highlights: [highlight('h1', [comment('c1')])],
      });
      const parsed = parseReview(legacy);
      expect(parsed.status).toBe('valid');
      if (parsed.status !== 'valid') return;
      expect(serializeReview(parsed.document)).toBe(legacy);
      expect(getHighlights(parsed.document)[0].comments).toHaveLength(1);
    });

    test('keeps unreadable highlight entries and unknown fields when saving again', () => {
      const raw = JSON.stringify({
        version: 1,
        attachmentId: 'A1',
        fileName: 'a.pdf',
        owner: 'x',
        highlights: [{ id: 7 }],
      });
      const parsed = parseReview(raw);
      if (parsed.status !== 'valid') throw new Error('expected valid');
      expect(getHighlights(parsed.document)).toHaveLength(0);
      const next = applyOperation(parsed.document, {
        type: 'addHighlight',
        attachmentId: 'A1',
        highlight: highlight('h2'),
      });
      const saved = JSON.parse(serializeReview(next));
      expect(saved.owner).toBe('x');
      expect(saved.highlights).toEqual([{ id: 7 }, highlight('h2')]);
    });
  });

  describe('operations', () => {
    test('are idempotent, so a retried save does not duplicate data', () => {
      const add = { type: 'addHighlight', attachmentId: 'A1', highlight: highlight('h1') } as const;
      const addComment = { type: 'addComment', attachmentId: 'A1', highlightId: 'h1', comment: comment('c1') } as const;
      const once = applyOperations(bound(), [add, addComment]).document;
      const twice = applyOperations(once, [add, addComment]).document;
      expect(twice).toEqual(once);
      expect(getHighlights(twice)[0].comments).toHaveLength(1);
    });

    test('merge concurrent reviewers instead of overwriting each other', () => {
      // Both users loaded the same review; user B saved first.
      const server = applyOperations(bound([highlight('h1')]), [
        { type: 'addComment', attachmentId: 'A1', highlightId: 'h1', comment: comment('from-b') },
        { type: 'addHighlight', attachmentId: 'A1', highlight: highlight('hb') },
      ]).document;
      // User A's pending changes are re-applied to the server copy.
      const merged = applyOperations(server, [
        { type: 'addComment', attachmentId: 'A1', highlightId: 'h1', comment: comment('from-a') },
        { type: 'addHighlight', attachmentId: 'A1', highlight: highlight('ha') },
      ]).document;
      const result = getHighlights(merged);
      expect(result.map((item) => item.id)).toEqual(['h1', 'hb', 'ha']);
      expect(result[0].comments.map((item) => item.id)).toEqual(['from-b', 'from-a']);
    });

    test('reject changes made against a different PDF', () => {
      expect(() =>
        applyOperation(bound(), { type: 'addHighlight', attachmentId: 'OTHER', highlight: highlight('h1') }),
      ).toThrow(ReviewConflictError);
      expect(() =>
        applyOperation(bound(), {
          type: 'addComment',
          attachmentId: 'A1',
          highlightId: 'missing',
          comment: comment('c'),
        }),
      ).toThrow(ReviewConflictError);
      const { rejected, document } = applyOperations(bound(), [
        { type: 'addHighlight', attachmentId: 'OTHER', highlight: highlight('h1') },
        { type: 'addHighlight', attachmentId: 'A1', highlight: highlight('h2') },
      ]);
      expect(rejected).toHaveLength(1);
      expect(getHighlights(document).map((item) => item.id)).toEqual(['h2']);
    });

    test('bind only an unbound review', () => {
      const bind = { type: 'bindDocument', attachmentId: 'A2', fileName: 'b.pdf' } as const;
      expect(applyOperation(emptyReview(), bind).attachmentId).toBe('A2');
      expect(() => applyOperation(bound(), bind)).toThrow(ReviewConflictError);
    });

    test('replacing the PDF archives the previous review instead of deleting it', () => {
      const replace = {
        type: 'replaceDocument',
        previousAttachmentId: 'A1',
        attachmentId: 'A2',
        fileName: 'b.pdf',
        at: '2026-02-01T00:00:00.000Z',
      } as const;
      const next = applyOperation(bound([highlight('h1', [comment('c1')])]), replace);
      expect(next.attachmentId).toBe('A2');
      expect(next.highlights).toEqual([]);
      expect(next.archive).toEqual([
        {
          attachmentId: 'A1',
          fileName: 'a.pdf',
          archivedAt: '2026-02-01T00:00:00.000Z',
          highlights: [highlight('h1', [comment('c1')])],
        },
      ]);
      expect(applyOperation(next, replace)).toBe(next);
      expect(() => applyOperation(bound(), { ...replace, previousAttachmentId: 'X' })).toThrow(ReviewConflictError);
    });

    test('replacing an empty review does not create an archive entry', () => {
      const next = applyOperation(emptyReview(), {
        type: 'replaceDocument',
        previousAttachmentId: '',
        attachmentId: 'A1',
        fileName: 'a.pdf',
        at: 'now',
      });
      expect(next.archive).toBeUndefined();
    });
  });

  describe('compactBoxes', () => {
    test('merges the rectangles of one line, drops empty ones and rounds', () => {
      const boxes = compactBoxes([
        { left: 0.1, top: 0.2, width: 0.1, height: 0.02 },
        { left: 0.1, top: 0.2, width: 0.1, height: 0.02 },
        { left: 0.2, top: 0.2001, width: 0.15, height: 0.02 },
        { left: 0.5, top: 0.5, width: 0, height: 0.02 },
        { left: 0.1, top: 0.23, width: 0.123456789, height: 0.02 },
      ]);
      expect(boxes).toEqual([
        { left: 0.1, top: 0.2, width: 0.25, height: 0.0201 },
        { left: 0.1, top: 0.23, width: 0.1235, height: 0.02 },
      ]);
    });

    test('keeps separate segments on the same line apart', () => {
      expect(
        compactBoxes([
          { left: 0.1, top: 0.2, width: 0.1, height: 0.02 },
          { left: 0.6, top: 0.2, width: 0.1, height: 0.02 },
        ]),
      ).toHaveLength(2);
    });
  });

  describe('permanent comments and removable highlights', () => {
    const alice = { id: 'alice@org', name: 'Alice' };
    const bob = { id: 'bob@org', name: 'Bob' };
    const authored = (id: string, author = alice) => ({ ...comment(id), author });
    const owned = (comments: Highlight['comments'] = []) => ({ ...highlight('h1', comments), createdBy: alice });

    test('posting a comment again with the same ID does not change the posted text', () => {
      const base = bound([owned([authored('c1')])]);
      const next = applyOperation(base, {
        type: 'addComment',
        attachmentId: 'A1',
        highlightId: 'h1',
        comment: { ...authored('c1'), body: 'Changed' },
      });
      expect(next).toBe(base);
    });

    test('no operation edits or deletes a comment', () => {
      const base = bound([owned([authored('c1')])]);
      ['editComment', 'setCommentDeleted'].forEach((type) => {
        const operation = { type, attachmentId: 'A1', highlightId: 'h1', commentId: 'c1', body: 'x', deleted: true };
        expect(applyOperation(base, { ...operation, by: alice, at: '2026-05-01T00:00:00Z' } as never)).toBe(base);
      });
    });

    test('stored edits and deletions are respected', () => {
      const stamp = { by: alice, at: '2026-05-01T00:00:00Z' };
      const [shown] = getHighlights(
        bound([
          owned([
            { ...authored('c1'), edited: stamp },
            { ...authored('c2'), deletion: { ...stamp, deleted: true } },
          ]),
        ]),
      );
      expect(shown.comments.map(({ id }) => id)).toEqual(['c1']);
      expect(shown.comments[0].edited).toEqual(stamp);
    });

    test('a highlight can be removed by its creator only while it has no comments', () => {
      const remove = {
        type: 'setHighlightDeleted',
        attachmentId: 'A1',
        highlightId: 'h1',
        deleted: true,
        by: alice,
        at: '2026-05-01T00:00:00Z',
      } as const;
      expect(getHighlights(applyOperation(bound([owned()]), remove))).toHaveLength(0);
      expect(() => applyOperation(bound([owned([authored('c1')])]), remove)).toThrow(ReviewConflictError);
      expect(() => applyOperation(bound([owned([authored('c1', bob)])]), remove)).toThrow(ReviewConflictError);
      expect(() => applyOperation(bound([owned()]), { ...remove, by: bob })).toThrow(ReviewConflictError);
      expect(() => applyOperation(bound([highlight('h1')]), remove)).toThrow(ReviewConflictError);
    });

    test('a comment added to a removed highlight brings the highlight back', () => {
      const removed = applyOperation(bound([owned()]), {
        type: 'setHighlightDeleted',
        attachmentId: 'A1',
        highlightId: 'h1',
        deleted: true,
        by: alice,
        at: '2026-05-01T00:00:00Z',
      });
      const operation = {
        type: 'addComment',
        attachmentId: 'A1',
        highlightId: 'h1',
        comment: authored('c9', bob),
      } as const;
      const restored = applyOperation(removed, operation);
      expect(getHighlights(restored)[0].comments.map(({ id }) => id)).toEqual(['c9']);
      expect(applyOperation(restored, operation)).toEqual(restored);
    });

    test('operations from a file are taken over only when they are complete and possible', () => {
      const good = { type: 'addComment', attachmentId: 'A1', highlightId: 'h1', comment: authored('c9', bob) };
      expect(
        readOperations(
          [
            good,
            null,
            'text',
            { type: 'addComment', attachmentId: 'A1', highlightId: 'h1' },
            { type: 'addHighlight', attachmentId: 'A1', highlight: { id: 'x' } },
            { type: 'addHighlight', attachmentId: 'A1', highlight: { ...highlight('h5'), page: 99 } },
            { type: 'addHighlights', attachmentId: 'A1', highlights: [highlight('h6'), null] },
            { type: 'setHighlightDeleted', attachmentId: 'A1', highlightId: 'h1', deleted: true, at: 'now' },
            { type: 'replaceDocument', attachmentId: 'EVIL', previousAttachmentId: 'A1', fileName: 'x', at: 'now' },
            {
              type: 'setAnnotatedFile',
              attachmentId: 'A1',
              annotated: { attachmentId: 'X', fingerprint: '', at: 'z' },
            },
          ],
          2,
        ),
      ).toEqual([good]);
      expect(readOperations({ length: 1 }, 2)).toEqual([]);
    });

    test('unchanged highlights keep their identity', () => {
      const reuse = createHighlightCache();
      const before = reuse([highlight('h1'), highlight('h2')]);
      const after = reuse([highlight('h1'), { ...highlight('h2'), comments: [comment('c1')] }]);
      expect(after[0]).toBe(before[0]);
      expect(after[1]).not.toBe(before[1]);
      expect(after[1].comments).toHaveLength(1);
    });

    test('permission helpers', () => {
      expect(canRemoveHighlight(getHighlights(bound([owned()]))[0], alice)).toBe(true);
      expect(canRemoveHighlight(getHighlights(bound([owned()]))[0], bob)).toBe(false);
      expect(canRemoveHighlight(getHighlights(bound([owned()]))[0], null)).toBe(false);
      expect(canRemoveHighlight(getHighlights(bound([owned([authored('c1')])]))[0], alice)).toBe(false);
      expect(canRemoveHighlight(getHighlights(bound([owned([authored('c1', bob)])]))[0], alice)).toBe(false);
    });

    test('legacy highlights are shown with merged boxes and without author details', () => {
      const legacy = {
        ...highlight('h1'),
        boxes: [
          { left: 0.1, top: 0.1, width: 0.1, height: 0.02 },
          { left: 0.1, top: 0.1, width: 0.1, height: 0.02 },
          { left: 0.2, top: 0.1, width: 0.1, height: 0.02 },
        ],
      };
      const [shown] = getHighlights(bound([legacy]));
      expect(shown.boxes).toEqual([{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }]);
      expect(shown.createdBy).toBeUndefined();
    });

    test('the archive lists previous reviews newest first without deleted entries', () => {
      const document = {
        ...bound(),
        archive: [
          { attachmentId: 'OLD1', fileName: 'one.pdf', archivedAt: '2026-01-01', highlights: [highlight('a')] },
          {
            attachmentId: 'OLD2',
            fileName: 'two.pdf',
            archivedAt: '2026-02-01',
            highlights: [{ ...highlight('b'), deletion: { deleted: true } }],
          },
        ],
      } as ReviewDocument;
      const archive = getArchive(document);
      expect(archive.map((entry) => entry.fileName)).toEqual(['two.pdf', 'one.pdf']);
      expect(archive[0].highlights).toHaveLength(0);
      expect(archive[1].highlights[0].id).toBe('a');
    });
  });

  describe('threadComments', () => {
    test('traverses a deep reply chain without exhausting the call stack', () => {
      const comments = Array.from({ length: 10000 }, (_, i) => ({
        id: String(i),
        replyTo: String(i - 1),
        body: 'Note',
        createdAt: '2026-01-01T00:00:00Z',
      }));
      expect(threadComments(comments)[9999].depth).toBe(9999);
    });
    const at = (id: string, minute: number, replyTo?: string) => ({
      ...comment(id),
      createdAt: '2026-01-01T00:0' + minute + ':00.000Z',
      replyTo,
    });
    const order = (comments: Highlight['comments']) =>
      threadComments(comments).map(({ comment: { id }, depth, parent }) => [id, depth, parent?.id]);

    test('lists comments by time, each followed by its replies at any depth', () => {
      expect(order([at('b', 3), at('a', 1), at('a2', 5, 'a'), at('a1', 2, 'a'), at('a1x', 6, 'a1')])).toEqual([
        ['a', 0, undefined],
        ['a1', 1, 'a'],
        ['a1x', 2, 'a1'],
        ['a2', 1, 'a'],
        ['b', 0, undefined],
      ]);
    });

    test('never leaves out a comment, whatever its parent or time', () => {
      const damaged = [
        at('orphan', 1, 'gone'),
        at('self', 2, 'self'),
        at('x', 3, 'y'),
        at('y', 4, 'x'),
        { ...comment('undated'), createdAt: '' },
      ];
      expect(
        order(damaged)
          .map(([id]) => id)
          .sort(),
      ).toEqual(['orphan', 'self', 'undated', 'x', 'y']);
    });
  });

  test('addHighlights adds all highlights once and only to the PDF they were made on', () => {
    const add = { type: 'addHighlights', attachmentId: 'A1', highlights: [highlight('h1'), highlight('h2')] } as const;
    const operation = { ...add, highlights: [...add.highlights] };
    const once = applyOperation(bound([highlight('h1', [comment('c1')])]), operation);
    expect(getHighlights(once).map(({ id, comments }) => [id, comments.length])).toEqual([
      ['h1', 1],
      ['h2', 0],
    ]);
    expect(applyOperation(once, operation)).toBe(once);
    expect(() => applyOperation(bound(), { ...operation, attachmentId: 'OTHER' })).toThrow(ReviewConflictError);
  });

  describe('mergeEmbedded', () => {
    const author = { id: 'olaf@example.com', name: 'Olaf Other' };

    test('does not duplicate highlights or comments when the same PDF is opened again', () => {
      const stored = bound([highlight('h1', [comment('c1')])]);
      const embedded = getHighlights(stored);
      expect(mergeEmbedded(stored, embedded)).toEqual(getHighlights(stored));
      expect(mergeEmbedded(stored, [...embedded, ...embedded])).toHaveLength(1);
      expect(mergeEmbedded(bound(), [...embedded, ...embedded])).toHaveLength(1);
    });

    test('adds what only the file contains and keeps its original author', () => {
      const inFile = [highlight('h1', [comment('c1'), { ...comment('c2'), author }]), highlight('h2', [comment('c3')])];
      const merged = mergeEmbedded(bound([highlight('h1', [comment('c1')])]), inFile);
      expect(merged.map((item) => item.comments.map(({ id }) => id))).toEqual([['c1', 'c2'], ['c3']]);
      expect(merged[0].comments[1].author).toEqual(author);
    });

    test('an older file does not bring back deleted content or revert an edit', () => {
      const deletion = { deleted: true, by: author, at: '2026-02-01T00:00:00.000Z' };
      const stored = bound([
        highlight('h1', [
          { ...comment('c1'), deletion },
          { ...comment('c2'), body: 'Edited' },
        ]),
        { ...highlight('h2'), deletion },
      ]);
      const merged = mergeEmbedded(stored, [highlight('h1', [comment('c1'), comment('c2')]), highlight('h2')]);
      expect(merged.map(({ id }) => id)).toEqual(['h1']);
      expect(merged[0].comments.map(({ body }) => body)).toEqual(['Edited']);
    });
  });

  test('findDuplicate matches the same passage but not partial overlaps', () => {
    const existing = { ...highlight('h1'), boxes: [{ left: 0.1, top: 0.1, width: 0.4, height: 0.02 }] };
    expect(findDuplicate([existing], 1, [{ left: 0.1, top: 0.1, width: 0.39, height: 0.02 }])?.id).toBe('h1');
    expect(findDuplicate([existing], 1, [{ left: 0.3, top: 0.1, width: 0.4, height: 0.02 }])).toBeUndefined();
    expect(findDuplicate([existing], 2, existing.boxes)).toBeUndefined();
  });

  describe('groups', () => {
    const alice = { id: 'alice@org', name: 'Alice' };
    const member = (id: string, comments: Highlight['comments'] = [], group = 'h1') => ({
      ...highlight(id, comments),
      createdBy: alice,
      group,
    });

    test('every highlight of a group shows the comments of the group', () => {
      const shared = shareGroupComments([member('h1', [comment('c1')]), member('h2'), highlight('h3')]);
      expect(shared.map(({ comments }) => comments.map(({ id }) => id))).toEqual([['c1'], ['c1'], []]);
      // Without its first highlight, the rest can still be used one by one.
      expect(shareGroupComments([member('h2', [comment('c2')])])[0]).toMatchObject({
        group: undefined,
        comments: [{ id: 'c2' }],
      });
    });

    test('no highlight of a group with comments can be removed', () => {
      const remove = {
        type: 'setHighlightDeleted',
        attachmentId: 'A1',
        deleted: true,
        by: alice,
        at: '2026-05-01',
      } as const;
      const commented = bound([member('h1', [comment('c1')]), member('h2')]);
      expect(() => applyOperation(commented, { ...remove, highlightId: 'h2' })).toThrow(ReviewConflictError);
      const { document } = applyOperations(bound([member('h1'), member('h2')]), [
        { ...remove, highlightId: 'h1' },
        { ...remove, highlightId: 'h2' },
      ]);
      expect(getHighlights(document)).toEqual([]);
    });
  });
});

describe('operator', () => {
  test('reads the operator from the Pega environment', () => {
    window.PCore = {
      getEnvironmentInfo: () => ({
        getOperatorIdentifier: () => 'rev@example.com',
        getOperatorName: () => 'Rita Reviewer',
      }),
    } as unknown as typeof PCore;
    expect(getCurrentOperator()).toEqual({ id: 'rev@example.com', name: 'Rita Reviewer' });
  });

  test('uses the ID as name when Pega provides no name, and nothing without an ID', () => {
    window.PCore = {
      getEnvironmentInfo: () => ({ getOperatorIdentifier: () => 'rev@example.com', getOperatorName: () => undefined }),
    } as unknown as typeof PCore;
    expect(getCurrentOperator()).toEqual({ id: 'rev@example.com', name: 'rev@example.com' });
    window.PCore = {
      getEnvironmentInfo: () => ({ getOperatorIdentifier: () => undefined }),
    } as unknown as typeof PCore;
    expect(getCurrentOperator()).toBeNull();
  });
});

describe('text lines', () => {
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
});

describe('search', () => {
  /* A page of 600 x 800 points; PDF coordinates start at the bottom left. */
  const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
  const item = (str: string, x: number, y: number, extra: Partial<SearchItem> = {}): SearchItem => ({
    str,
    transform: [10, 0, 0, 10, x, y],
    width: str.length * 10,
    ...extra,
  });
  const find = (items: SearchItem[], query: string) => findMatches(buildSearchPage(items, viewport), query, 1);

  test('finds every occurrence, ignoring case, with boxes over the matched characters', () => {
    const matches = find([item('Claim and claim', 60, 700, { hasEOL: true }), item('no CLAIM', 60, 680)], 'claim');
    expect(matches.map(({ text }) => text)).toEqual(['Claim', 'claim', 'CLAIM']);
    const [first, second] = matches.map(({ boxes }) => boxes);
    expect(first).toHaveLength(1);
    expect(first[0].left).toBeCloseTo(60 / 600, 3);
    expect(first[0].width).toBeCloseTo(50 / 600, 3);
    expect(second[0].left).toBeCloseTo((60 + 100) / 600, 3);
    // The box is one font size high and contains the baseline (y = 700 is 100 from the top).
    expect(first[0].height).toBeCloseTo(10 / 800, 3);
    expect(first[0].top).toBeLessThan(100 / 800);
    expect(first[0].top + first[0].height).toBeGreaterThanOrEqual(100 / 800);
  });

  test('finds a phrase that is split over text items and lines', () => {
    const items = [item('the policy', 60, 700), item(' ', 160, 700), item('holder', 170, 700, { hasEOL: true })];
    const matches = find([...items, item('signed  here', 60, 680)], 'Policy   holder signed');
    expect(matches).toHaveLength(1);
    expect(matches[0].text).toBe('policy holder signed');
    expect(matches[0].boxes.map(({ top }) => Math.round(top * 800))).toEqual([expect.any(Number), expect.any(Number)]);
  });

  test('special characters are searched literally and curly quotes match straight ones', () => {
    expect(find([item('cost (a.b)* 5', 60, 700), item('axb', 60, 680)], '(a.b)*')).toHaveLength(1);
    expect(find([item('insurer’s duty', 60, 700)], "insurer's")).toHaveLength(1);
  });

  test('returns nothing for an empty query or text that does not occur', () => {
    expect(find([item('text', 60, 700)], '   ')).toEqual([]);
    expect(find([item('text', 60, 700)], 'other')).toEqual([]);
  });

  test('places boxes on rotated text and rotated pages', () => {
    const vertical = { str: 'claim', transform: [0, 10, -10, 0, 100, 400], width: 50 };
    const [{ boxes }] = find([vertical], 'claim');
    expect(boxes[0].height).toBeCloseTo(50 / 800, 3);
    expect(boxes[0].width).toBeCloseTo(10 / 600, 3);
    const rotated = { width: 800, height: 600, transform: [0, 1, 1, 0, 0, 0] };
    const [match] = findMatches(buildSearchPage([item('claim', 60, 700)], rotated), 'claim', 1);
    expect(match.boxes[0].height).toBeCloseTo(50 / 600, 3);
  });

  test('reads the text of a page once and tries again after a failure', async () => {
    const getTextContent = jest
      .fn()
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValue({ items: [item('claim', 60, 700)], styles: { f1: { fontFamily: 'serif' } } });
    const pdf = {
      getPage: async () => ({ getViewport: () => viewport, getTextContent }),
    } as unknown as PDFDocumentProxy;
    await expect(loadSearchPage(pdf, 1)).rejects.toThrow('broken');
    const page = await loadSearchPage(pdf, 1);
    expect(page.families).toEqual({ f1: 'serif' });
    await loadSearchPage(pdf, 1);
    expect(getTextContent).toHaveBeenCalledTimes(2);
  });
});

describe('labels', () => {
  test('formats page and line references compactly, and says when the line is unavailable', () => {
    const t = createTranslate(null);
    expect(formatLocation(t, undefined, 4)).toBe('p. 4 · line number unavailable');
    expect(formatLocation(t, { page: 4 }, 4)).toBe('p. 4 · line number unavailable');
    expect(formatLocation(t, { page: 4, startLine: 9 }, 4)).toBe('p. 4 · line 9');
    expect(formatLocation(t, { page: 4, startLine: 9, endLine: 9 }, 4)).toBe('p. 4 · line 9');
    expect(formatLocation(t, { page: 4, startLine: 9, endLine: 12 }, 4)).toBe('p. 4 · lines 9–12');
  });

  test('uses the localized text from Pega and fills in the values', () => {
    const pConnect = { getLocalizedValue: (text: string) => (text === 'p. {0} · line {1}' ? 'S. {0}, Z. {1}' : text) };
    expect(formatLocation(createTranslate(pConnect as unknown as typeof PConnect), { page: 2, startLine: 5 }, 2)).toBe(
      'S. 2, Z. 5',
    );
  });

  test('zooms in fixed steps within the limits', () => {
    expect(zoomStep(1, 1)).toBe(1.1);
    expect(zoomStep(1, -1)).toBe(0.9);
    expect(zoomStep(1.33, 1)).toBe(1.5);
    expect(zoomStep(MAX_SCALE, 1)).toBe(MAX_SCALE);
    expect(zoomStep(MIN_SCALE, -1)).toBe(MIN_SCALE);
  });
});

describe('case eTag', () => {
  const setup = (getCaseEditLock: jest.Mock) => {
    const updateCaseContextEtag = jest.fn();
    const updateRelatedContextEtag = jest.fn();
    (globalThis as any).PCore = {
      getCaseUtils: () => ({ getCaseEditLock }),
      getDataApiUtils: () => ({}),
      getContainerUtils: () => ({ updateCaseContextEtag, updateRelatedContextEtag }),
    } as unknown as typeof PCore;
    return { updateCaseContextEtag, updateRelatedContextEtag };
  };

  test('caseContextName keeps the case container', () => {
    expect(caseContextName('app/primary_1/workarea_1')).toBe('app/primary_1');
    expect(caseContextName('app/primary_1')).toBe('app/primary_1');
  });

  test('stores the eTag the case reports in the case and related contexts', async () => {
    const lock = jest.fn().mockResolvedValue({ headers: { etag: '"E2"' } });
    const containers = setup(lock);
    await syncCaseEtag('ORG-WORK C-1', 'app/primary_1');
    expect(lock).toHaveBeenCalledWith('ORG-WORK C-1', 'app/primary_1');
    expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"E2"');
    expect(containers.updateRelatedContextEtag).toHaveBeenCalledWith('app/primary_1', '"E2"');
  });

  test('uses a given eTag without reading the case', async () => {
    const lock = jest.fn();
    const containers = setup(lock);
    await syncCaseEtag('ORG-WORK C-1', 'app/primary_1/workarea_1', '"E3"');
    expect(lock).not.toHaveBeenCalled();
    expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"E3"');
  });

  test('an older request does not overwrite a newer eTag', async () => {
    let releaseOld: (value: unknown) => void = () => undefined;
    const lock = jest.fn().mockReturnValueOnce(new Promise((resolve) => (releaseOld = resolve)));
    const containers = setup(lock);
    const old = syncCaseEtag('ORG-WORK C-1', 'app/primary_1');
    await syncCaseEtag('ORG-WORK C-1', 'app/primary_1', '"NEW"');
    releaseOld({ headers: { etag: '"OLD"' } });
    await old;
    expect(containers.updateCaseContextEtag).toHaveBeenCalledTimes(1);
    expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"NEW"');
  });

  test('never throws', async () => {
    setup(jest.fn().mockRejectedValue(new Error('offline')));
    await expect(syncCaseEtag('ORG-WORK C-1', 'app/primary_1')).resolves.toBeUndefined();
  });
});

describe('review persistence', () => {
  const setupPCore = (caseUtils: Record<string, unknown>) => {
    window.PCore = {
      getCaseUtils: () => caseUtils,
      getDataApiUtils: () => ({}),
      getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
      getEnvironmentInfo: () => ({ getKeyMapping: () => '' }),
    } as unknown as typeof PCore;
  };

  const createPConnect = (value: unknown = '') => {
    const updateFieldValue = jest.fn();
    const pConnect = {
      getValue: jest.fn(() => value),
      getActionsApi: () => ({ updateFieldValue }),
    } as unknown as typeof PConnect;
    return { pConnect, updateFieldValue };
  };

  const conflict = () => Object.assign(new Error('Conflict'), { response: { status: 409 } });

  test('toPropertyKey accepts the configured property reference formats', () => {
    setupPCore({});
    expect(toPropertyKey('@P .PdfReviewData')).toBe('.PdfReviewData');
    expect(toPropertyKey('.PdfReviewData')).toBe('.PdfReviewData');
    expect(toPropertyKey('PdfReviewData')).toBe('PdfReviewData');
    expect(toPropertyKey('  ')).toBe('');
  });

  test('buildChangeSet nests embedded page properties and refuses list references', () => {
    expect(buildChangeSet('.PdfReviewData', 'x')).toEqual({ PdfReviewData: 'x' });
    expect(buildChangeSet('.Review.Data', 'x')).toEqual({ Review: { Data: 'x' } });
    expect(() => buildChangeSet('.Reviews(1).Data', 'x')).toThrow();
  });

  test('form mode only writes the client store with the merged value', async () => {
    const { pConnect, updateFieldValue } = createPConnect('stored');
    const persistence = createFormPersistence(pConnect, '.PdfReviewData');
    const transform = jest.fn(() => 'next');
    await expect(persistence.commit(transform)).resolves.toBe('next');
    expect(transform).toHaveBeenCalledWith('stored');
    expect(updateFieldValue).toHaveBeenCalledWith('.PdfReviewData', 'next');
  });

  test('case mode saves with the eTag and merges into the server copy of the property', async () => {
    const getCaseEditLock = jest.fn().mockResolvedValue({
      headers: { etag: 'E1' },
      data: { data: { caseInfo: { content: { PdfReviewData: 'server' } } } },
    });
    const updateCaseEditFieldsData = jest.fn().mockResolvedValue({});
    setupPCore({ getCaseEditLock, updateCaseEditFieldsData });
    const { pConnect, updateFieldValue } = createPConnect('stale client copy');
    const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'ORG-WORK C-1', 'app/primary_1');
    const transform = jest.fn((latest: unknown) => latest + '+mine');

    await expect(persistence.commit(transform)).resolves.toBe('server+mine');

    expect(getCaseEditLock).toHaveBeenCalledWith('ORG-WORK C-1', 'app/primary_1');
    expect(updateCaseEditFieldsData).toHaveBeenCalledWith(
      'ORG-WORK C-1',
      { 'ORG-WORK C-1': { PdfReviewData: 'server+mine' } },
      'E1',
      'app/primary_1',
    );
    expect(updateFieldValue).toHaveBeenCalledWith('.PdfReviewData', 'server+mine', {
      removePropertyFromChangedList: true,
      skipDirtyValidation: true,
    });
  });

  test('case mode falls back to the client copy when the edit action returns no content', async () => {
    setupPCore({
      getCaseEditLock: jest.fn().mockResolvedValue({ headers: { etag: 'E1' }, data: {} }),
      updateCaseEditFieldsData: jest.fn().mockResolvedValue({}),
    });
    const { pConnect } = createPConnect('client');
    const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');
    await expect(persistence.commit((latest) => latest + '!')).resolves.toBe('client!');
  });

  test('case mode retries a conflicting save against a fresh copy', async () => {
    const getCaseEditLock = jest
      .fn()
      .mockResolvedValueOnce({
        headers: { etag: 'E1' },
        data: { data: { caseInfo: { content: { PdfReviewData: 'v1' } } } },
      })
      .mockResolvedValueOnce({
        headers: { etag: 'E2' },
        data: { data: { caseInfo: { content: { PdfReviewData: 'v2' } } } },
      });
    const updateCaseEditFieldsData = jest.fn().mockRejectedValueOnce(conflict()).mockResolvedValueOnce({});
    setupPCore({ getCaseEditLock, updateCaseEditFieldsData });
    const { pConnect } = createPConnect('');
    const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');

    await expect(persistence.commit((latest) => latest + '+mine')).resolves.toBe('v2+mine');
    expect(updateCaseEditFieldsData).toHaveBeenLastCalledWith(
      'C-1',
      { 'C-1': { PdfReviewData: 'v2+mine' } },
      'E2',
      'ctx',
    );
  });

  test('case mode gives up after repeated conflicts and does not touch the client store', async () => {
    setupPCore({
      getCaseEditLock: jest.fn().mockResolvedValue({ headers: { etag: 'E' }, data: {} }),
      updateCaseEditFieldsData: jest.fn().mockRejectedValue(conflict()),
    });
    const { pConnect, updateFieldValue } = createPConnect('');
    const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');
    await expect(persistence.commit(() => 'x')).rejects.toMatchObject({ response: { status: 409 } });
    expect(updateFieldValue).not.toHaveBeenCalled();
  });

  test('case mode uses the deprecated data API utilities when case utilities are unavailable', async () => {
    const getCaseEditLock = jest.fn().mockResolvedValue({ headers: { etag: 'E' }, data: {} });
    const updateCaseEditFieldsData = jest.fn().mockResolvedValue({});
    window.PCore = {
      getDataApiUtils: () => ({ getCaseEditLock, updateCaseEditFieldsData }),
    } as unknown as typeof PCore;
    const { pConnect } = createPConnect('');
    await createCasePersistence(pConnect, '.P', 'C-1', 'ctx').commit(() => 'x');
    expect(updateCaseEditFieldsData).toHaveBeenCalled();
  });
});

describe('attachments', () => {
  const pdf = (ID: string, createTime: string, category = 'PDFReview'): CaseAttachment => ({
    ID,
    category,
    fileName: ID + '.pdf',
    createTime,
  });
  const attachments = [
    pdf('OLD', '2026-01-01T00:00:00Z'),
    pdf('NEW', '2026-03-01T00:00:00Z'),
    pdf('OTHER', '2026-04-01T00:00:00Z', 'Other'),
    { ID: 'IMG', category: 'PDFReview', fileName: 'scan.png' },
  ];

  test('uses the attachment saved in the review', () => {
    expect(selectAttachment(attachments, { attachmentId: 'OLD', highlightCount: 3 }, 'PDFReview')).toEqual({
      kind: 'match',
      attachment: attachments[0],
    });
  });

  test('never falls back to another PDF when the reviewed one was removed', () => {
    expect(selectAttachment(attachments, { attachmentId: 'GONE', highlightCount: 3 }, 'PDFReview')).toEqual({
      kind: 'missing',
      attachmentId: 'GONE',
    });
  });

  test('chooses the newest PDF of the category for a review without an attachment', () => {
    const selection = selectAttachment(attachments, { attachmentId: '', highlightCount: 0 }, 'PDFReview');
    expect(selection).toEqual({ kind: 'unbound', attachment: attachments[1] });
  });

  test('does not guess when unbound highlights exist and several PDFs qualify', () => {
    expect(selectAttachment(attachments, { attachmentId: '', highlightCount: 2 }, 'PDFReview')).toEqual({
      kind: 'ambiguous',
      candidates: 2,
    });
    expect(selectAttachment([attachments[1]], { attachmentId: '', highlightCount: 2 }, 'PDFReview').kind).toBe(
      'unbound',
    );
    expect(selectAttachment([], { attachmentId: '', highlightCount: 0 }, 'PDFReview').kind).toBe('none');
  });

  test('rejects HTTP errors and HTML before parsing, then accepts a valid retry', async () => {
    const downloadAttachment = jest
      .fn()
      .mockResolvedValueOnce({ status: 403, data: '<html>Forbidden</html>' })
      .mockResolvedValueOnce({ data: new Uint8Array([60, 104, 116, 109, 108, 62]) })
      .mockResolvedValueOnce({ data: '%PDF-1.7', headers: { 'Content-Transfer-Encoding': 'Binary' } });
    window.PCore = { getAttachmentUtils: () => ({ downloadAttachment }) } as unknown as typeof PCore;
    await expect(downloadPdf('ID', 'ctx')).rejects.toMatchObject({ status: 403 });
    await expect(downloadPdf('ID', 'ctx')).rejects.toThrow('PDF header');
    await expect(downloadPdf('ID', 'ctx')).resolves.toHaveLength(8);
  });

  describe('case attachment list', () => {
    const answer = (value: unknown) => {
      window.PCore = {
        getAttachmentUtils: () => ({ getCaseAttachments: async () => value }),
      } as unknown as typeof PCore;
      return listCaseAttachments('C-1', 'ctx');
    };

    test('a new case without attachments has an empty list, not an error', async () => {
      // Pega resolves to undefined or null instead of [] when a case has no attachments.
      await expect(answer(undefined)).resolves.toEqual([]);
      await expect(answer(null)).resolves.toEqual([]);
      await expect(answer({})).resolves.toEqual([]);
      await expect(answer({ attachments: null })).resolves.toEqual([]);
      await expect(answer([])).resolves.toEqual([]);
    });

    test('accepts the list itself and the REST body that holds it', async () => {
      const item = { ID: 'LINK-1', fileName: 'a.pdf' };
      await expect(answer([item, null, 'x'])).resolves.toEqual([item]);
      await expect(answer({ attachments: [item] })).resolves.toEqual([item]);
      await expect(answer({ status: 200, data: { attachments: [item] } })).resolves.toEqual([item]);
    });

    test('never takes an error or a web page for an empty list', async () => {
      await expect(answer({ status: 403 })).rejects.toMatchObject({ status: 403 });
      await expect(answer({ status: 500, data: {} })).rejects.toMatchObject({ status: 500 });
      await expect(answer('<html>Blocked</html>')).rejects.toThrow('Invalid case attachment list.');
      await expect(answer({ data: '<html>Blocked</html>' })).rejects.toThrow('Invalid case attachment list.');
      await expect(answer({ attachments: 'x' })).rejects.toThrow('Invalid case attachment list.');
    });

    test('a new case without attachments accepts an upload', async () => {
      const getCaseAttachments = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce([{ ID: 'LINK-NEW', category: 'PDFReview', name: 'review.pdf' }]);
      window.PCore = {
        getAttachmentUtils: () => ({
          getCaseAttachments,
          uploadAttachment: jest.fn().mockResolvedValue({ ID: 'upload-1' }),
          linkAttachmentsToCase: jest.fn().mockResolvedValue({}),
        }),
      } as unknown as typeof PCore;
      const file = new File(['%PDF'], 'review.pdf', { type: 'application/pdf' });
      await expect(uploadPdf(file, 'C-1', 'PDFReview', 'ctx')).resolves.toBe('LINK-NEW');
    });
  });

  test('decodes base64, binary and buffer downloads', () => {
    // Raw PDF text without a transfer-encoding header is not base64.
    expect(Array.from(toBytes({ data: '%PDF-1' }))).toEqual([37, 80, 68, 70, 45, 49]);
    expect(Array.from(toBytes({ data: btoa('%PDF') }))).toEqual([37, 80, 68, 70]);
    expect(Array.from(toBytes({ data: '%PDF', headers: { 'content-transfer-encoding': 'binary' } }))).toEqual([
      37, 80, 68, 70,
    ]);
    expect(Array.from(toBytes({ data: new Uint8Array([1, 2]).buffer }))).toEqual([1, 2]);
  });

  describe('attachment IDs on the case', () => {
    const uploadId = '0f7bf2e8-777e-4d43-ad65-66fb8a7c9f98';
    const listed: CaseAttachment = {
      ID: 'LINK-ATTACHMENT ORG-WORK C-1!20260101T000000.000 GMT',
      category: 'File',
      name: 'review.pdf',
      fileName: 'review.pdf.pdf',
    };

    test('finds the PDF of a review that was saved with the temporary upload ID', () => {
      const review = { attachmentId: uploadId, highlightCount: 1, fileName: 'review.pdf' };
      expect(selectAttachment([listed, ...attachments], review, 'PDFReview')).toEqual({
        kind: 'match',
        attachment: listed,
      });
      // Two files with that name: the right one is unknown.
      expect(selectAttachment([listed, { ...listed, ID: 'OTHER' }], review, 'PDFReview').kind).toBe('missing');
      expect(selectAttachment([listed], { ...review, attachmentId: 'GONE' }, 'PDFReview').kind).toBe('missing');
    });

    test('returns the ID Pega lists for the new file, not the upload ID or an older file', async () => {
      const getCaseAttachments = jest
        .fn()
        .mockResolvedValueOnce([listed])
        .mockResolvedValueOnce([listed, { ...listed, ID: 'LINK-ATTACHMENT NEW' }]);
      const linkAttachmentsToCase = jest.fn().mockResolvedValue({});
      window.PCore = {
        getAttachmentUtils: () => ({
          getCaseAttachments,
          uploadAttachment: jest.fn().mockResolvedValue({ ID: uploadId }),
          linkAttachmentsToCase,
        }),
      } as unknown as typeof PCore;
      const file = new File(['%PDF'], 'review.pdf', { type: 'application/pdf' });
      await expect(uploadPdf(file, 'C-1', 'PDFReview', 'ctx')).resolves.toBe('LINK-ATTACHMENT NEW');
      expect(linkAttachmentsToCase.mock.calls[0][0]).toBe('C-1');
      expect(linkAttachmentsToCase.mock.calls[0][1][0]).toMatchObject({ type: 'File', name: 'review', ID: uploadId });
      // The type of attachment, as Pega expects it; the category is in the attachment itself.
      expect(linkAttachmentsToCase.mock.calls[0][2]).toBe('File');
    });

    test('does not start an untraceable upload when the case list is unavailable', async () => {
      const uploadAttachment = jest.fn();
      window.PCore = {
        getAttachmentUtils: () => ({ getCaseAttachments: async () => ({ status: 403 }), uploadAttachment }),
      } as unknown as typeof PCore;
      await expect(uploadPdf(new File(['%PDF'], 'review.pdf'), 'C-1', 'PDFReview', 'ctx')).rejects.toThrow(
        NotLinkedError,
      );
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    test('refuses two indistinguishable concurrent uploads', async () => {
      jest.useFakeTimers();
      try {
        const getCaseAttachments = jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValue([listed, { ...listed, ID: 'SECOND' }]);
        window.PCore = {
          getAttachmentUtils: () => ({
            getCaseAttachments,
            uploadAttachment: async () => ({ ID: uploadId }),
            linkAttachmentsToCase: async () => ({}),
          }),
        } as unknown as typeof PCore;
        const check = expect(uploadPdf(new File(['%PDF'], 'review.pdf'), 'C-1', 'File', 'ctx')).rejects.toThrow(
          NotLinkedError,
        );
        await jest.advanceTimersByTimeAsync(5000);
        await check;
      } finally {
        jest.useRealTimers();
      }
    });

    test('never passes off a temporary upload as a case attachment', async () => {
      jest.useFakeTimers();
      const getAttachmentCategories = jest.fn().mockResolvedValue([{ ID: 'File' }]);
      window.PCore = {
        getAttachmentUtils: () => ({
          // Pega does not list the file after linking it.
          getCaseAttachments: jest.fn().mockResolvedValue([listed]),
          uploadAttachment: jest.fn().mockResolvedValue({ ID: uploadId }),
          linkAttachmentsToCase: jest.fn().mockResolvedValue({ error: 'Invalid category' }),
          getAttachmentCategories,
        }),
      } as unknown as typeof PCore;
      const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
      const file = new File(['%PDF'], 'review.pdf', { type: 'application/pdf' });
      const result = expect(uploadPdf(file, 'C-1', 'PDFReview', 'ctx')).rejects.toThrow(NotLinkedError);
      await jest.advanceTimersByTimeAsync(5000);
      await result;
      expect(getAttachmentCategories).toHaveBeenCalledWith('C-1', 'File', 'ctx');
      expect(info).toHaveBeenCalledWith(expect.stringContaining('did not add'), expect.anything());
      info.mockRestore();
      jest.useRealTimers();
    });

    test('finds a linked file that Pega lists a moment later or under another name', async () => {
      jest.useFakeTimers();
      const later = { ID: 'LINK-ATTACHMENT NEW', category: 'pdfreview', fileName: 'review_1.pdf' };
      const getCaseAttachments = jest
        .fn()
        .mockResolvedValueOnce([listed])
        .mockResolvedValueOnce([listed, { ID: 'OTHER', fileName: 'unrelated.pdf', category: 'PDFReview' }])
        .mockResolvedValue([listed, later]);
      window.PCore = {
        getAttachmentUtils: () => ({
          getCaseAttachments,
          uploadAttachment: jest.fn().mockResolvedValue({ ID: uploadId }),
          linkAttachmentsToCase: jest.fn().mockResolvedValue({}),
        }),
      } as unknown as typeof PCore;
      const file = new File(['%PDF'], 'review.pdf', { type: 'application/pdf' });
      const result = expect(uploadPdf(file, 'C-1', 'PDFReview', 'ctx')).resolves.toBe('LINK-ATTACHMENT NEW');
      await jest.advanceTimersByTimeAsync(5000);
      await result;
    });
  });
});

describe('assignment', () => {
  const reviewer2 = { id: 'reviewer2@example.com', name: 'Reviewer 2' };
  const worklist = (ID: string, canPerform: boolean | string = 'true') => ({
    ID: 'ASSIGN-WORKLIST C-1!REVIEW',
    canPerform,
    assigneeInfo: { ID, name: ID, type: 'worklist' },
  });

  test('the owner of an open assignment, and whoever Pega lets perform it, can review', () => {
    expect(isCurrentAssignee([worklist('reviewer2@example.com')], reviewer2)).toBe(true);
    expect(isCurrentAssignee([worklist('reviewer2@example.com', 'false')], reviewer2)).toBe(true);
    expect(isCurrentAssignee([worklist('reviewer1@example.com', 'false')], reviewer2)).toBe(false);
    // For example a manager who may act for Reviewer 1.
    expect(isCurrentAssignee([worklist('reviewer1@example.com')], reviewer2)).toBe(true);
    expect(
      isCurrentAssignee([worklist('reviewer1@example.com', 'false'), worklist('reviewer2@example.com')], reviewer2),
    ).toBe(true);
  });

  test('for a work queue, Pega decides who can perform the assignment', () => {
    const queue = (canPerform: boolean | string) => [
      { canPerform, assigneeInfo: { ID: 'Reviewers', type: 'workbasket' } },
    ];
    expect(isCurrentAssignee(queue('true'), reviewer2)).toBe(true);
    expect(isCurrentAssignee(queue(true), reviewer2)).toBe(true);
    expect(isCurrentAssignee(queue('false'), reviewer2)).toBe(false);
  });

  test('nobody is the assignee without an open assignment or an operator', () => {
    expect(isCurrentAssignee([], reviewer2)).toBe(false);
    expect(isCurrentAssignee(undefined, reviewer2)).toBe(false);
    expect(isCurrentAssignee([null, {}], reviewer2)).toBe(false);
    expect(isCurrentAssignee([worklist('reviewer2@example.com')], null)).toBe(false);
  });

  test('everyone can review when no step is open, and only its owner while one is', () => {
    expect(isReviewersTurn([], reviewer2)).toBe(true);
    expect(isReviewersTurn(undefined, reviewer2)).toBe(true);
    expect(isReviewersTurn([worklist('reviewer2@example.com')], reviewer2)).toBe(true);
    expect(isReviewersTurn([worklist('reviewer1@example.com', 'false')], reviewer2)).toBe(false);
  });
});

describe('PDF annotations', () => {
  const rita = { id: 'rita@example.com', name: 'Rita Reviewer' };
  const olaf = { id: 'olaf@example.com', name: 'Olaf Other' };

  const comment = (id: string, author = rita, body = 'Comment ' + id): ReviewComment => ({
    id,
    body,
    createdAt: '2026-01-02T03:04:05.000Z',
    author,
    location: { page: 1, startLine: 3, endLine: 4 },
  });
  const highlight = (id: string, comments: ReviewComment[] = [], page = 1): Highlight => ({
    id,
    page,
    text: 'Text ' + id,
    boxes: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.02 }],
    comments,
    createdBy: rita,
    createdAt: '2026-01-02T03:04:00.000Z',
    location: { page, startLine: 3, endLine: 4 },
  });

  const createPdf = async (prepare?: (document: PDFDocument) => void) => {
    const document = await PDFDocument.create();
    document.addPage([600, 800]);
    document.addPage([600, 800]);
    prepare?.(document);
    return document.save();
  };

  /* The annotation dictionaries of one page, read without the code under test. */
  const annotationsOf = async (bytes: Uint8Array, pageIndex = 0) => {
    const document = await PDFDocument.load(bytes);
    const annotations = document.getPage(pageIndex).node.Annots()?.asArray() ?? [];
    return annotations.map((ref) => {
      const dict = document.context.lookup(ref, PDFDict);
      const text = (key: string) => {
        const value = dict.lookup(PDFName.of(key));
        return value instanceof PDFHexString || value instanceof PDFString ? value.decodeText() : undefined;
      };
      return {
        ref,
        dict,
        subtype: String(dict.get(PDFName.of('Subtype'))),
        parent: dict.get(PDFName.of('IRT')),
        text,
        numbers: (key: string) => JSON.parse(String(dict.lookup(PDFName.of(key))).replace(/(\d) (?=[\d-])/g, '$1, ')),
      };
    });
  };

  test('writes a standard highlight annotation with author, comment, page and lines', async () => {
    const bytes = await writeAnnotations(await createPdf(), [highlight('h1', [comment('c1')])]);
    const [annotation, ...rest] = await annotationsOf(bytes);
    expect(rest).toHaveLength(0);
    expect(annotation.subtype).toBe('/Highlight');
    expect(annotation.text('T')).toBe(rita.id);
    expect(annotation.text('Contents')).toBe('Comment c1');
    expect(annotation.text('Subj')).toBe('Page 1, lines 3-4');
    expect(annotation.text('NM')).toBe('h1');
    expect(annotation.numbers('QuadPoints')).toEqual([60, 640, 240, 640, 60, 624, 240, 624]);
    // An appearance stream lets viewers draw the highlight; the page content is not changed.
    expect(annotation.dict.has(PDFName.of('AP'))).toBe(true);
  });

  test('writes further comments as replies to the highlight with their own authors', async () => {
    const bytes = await writeAnnotations(await createPdf(), [
      highlight('h1', [comment('c1', rita), comment('c2', olaf), comment('c3', rita)]),
    ]);
    const [parent, ...replies] = await annotationsOf(bytes);
    expect(replies.map((reply) => [reply.subtype, reply.text('T'), reply.text('Contents')])).toEqual([
      ['/Text', olaf.id, 'Comment c2'],
      ['/Text', rita.id, 'Comment c3'],
    ]);
    replies.forEach((reply) => expect(reply.parent).toBe(parent.ref));
  });

  test('a first comment by someone else is not attributed to the creator of the highlight', async () => {
    const bytes = await writeAnnotations(await createPdf(), [highlight('h1', [comment('c1', olaf)])]);
    const [parent, reply] = await annotationsOf(bytes);
    expect(parent.text('T')).toBe(rita.id);
    expect(parent.text('Contents')).toBe('Olaf Other: Comment c1');
    expect(reply.text('T')).toBe(olaf.id);
  });

  test('the note shown on hover lists every comment on the text, also of other highlights on it', async () => {
    const hover = async (review: Highlight[]) => {
      const bytes = await writeAnnotations(await createPdf(), review);
      // The list is for PDF viewers only: the review itself is read back unchanged.
      expect(await readAnnotations(bytes)).toEqual(review);
      const pages = [...(await annotationsOf(bytes)), ...(await annotationsOf(bytes, 1))];
      return pages.filter(({ subtype }) => subtype === '/Highlight').map((item) => item.text('Contents'));
    };
    const at = (minute: number, item: ReviewComment) => ({
      ...item,
      createdAt: '2026-01-02T03:0' + minute + ':00.000Z',
    });
    const thread = [at(1, comment('c1')), at(3, { ...comment('c3', olaf), replyTo: 'c1' }), at(2, comment('c2', olaf))];
    const listed = 'Rita Reviewer: Comment c1\nOlaf Other (reply to Rita Reviewer): Comment c3\nOlaf Other: Comment c2';
    expect(await hover([highlight('h1', thread)])).toEqual([listed]);

    // Two reviewers marked the same word; a third mark is elsewhere.
    const theirs = { ...highlight('h2', [comment('c4', olaf)]), createdBy: olaf };
    const elsewhere = { ...highlight('h3'), boxes: [{ left: 0.1, top: 0.6, width: 0.3, height: 0.02 }] };
    expect(await hover([highlight('h1', thread), theirs, elsewhere])).toEqual([
      listed + '\nOlaf Other: Comment c4',
      'Olaf Other: Comment c4\n' + listed,
      undefined,
    ]);

    // All matches of a search share one thread, on every page.
    const matches = [highlight('g1', thread), highlight('g2', [], 2)].map((item) => ({ ...item, group: 'g1' }));
    expect(await hover(matches)).toEqual([listed, listed]);
  });

  test('reopening returns every highlight, comment, author and location unchanged', async () => {
    const edited = {
      ...comment('c2', olaf, 'Café – 日本 😀\n(second)'),
      edited: { by: olaf, at: '2026-02-01T00:00:00.000Z' },
    };
    const review = [
      highlight('h1', [comment('c1'), edited]),
      highlight('h2', [], 2),
      { ...highlight('h3', [comment('c3')], 2), location: { page: 2 } },
    ];
    const bytes = await writeAnnotations(await createPdf(), review);
    expect(await readAnnotations(bytes)).toEqual(review);
    const onPage2 = await annotationsOf(bytes, 1);
    expect(onPage2[1].text('Subj')).toBe('Page 2, line number unavailable');
  });

  test('saving again replaces the annotations instead of duplicating them', async () => {
    const review = [highlight('h1', [comment('c1'), comment('c2', olaf)]), highlight('h2')];
    const once = await writeAnnotations(await createPdf(), review);
    const twice = await writeAnnotations(once, review);
    expect(await annotationsOf(twice)).toHaveLength(3);
    expect(await readAnnotations(twice)).toEqual(review);

    const reduced = await writeAnnotations(twice, [highlight('h1', [comment('c1')])]);
    expect(await readAnnotations(reduced)).toEqual([highlight('h1', [comment('c1')])]);
    expect(await readAnnotations(await writeAnnotations(reduced, []))).toEqual([]);
  });

  test.each([0, 90, 180, 270])('places highlights correctly on a page rotated by %i degrees', async (angle) => {
    const source = await createPdf((document) => {
      document.getPage(0).setRotation(degrees(angle));
      document.getPage(0).setCropBox(50, 100, 400, 600);
    });
    const bytes = await writeAnnotations(source, [highlight('h1')]);
    // Without the private entry the position is calculated back from the QuadPoints.
    const document = await PDFDocument.load(bytes);
    const annotation = document.context.lookup(document.getPage(0).node.Annots()?.get(0), PDFDict);
    annotation.delete(PDFName.of('PegaReviewHighlight'));
    const [found] = await readAnnotations(await document.save());
    expect(found.boxes[0].left).toBeCloseTo(0.1, 5);
    expect(found.boxes[0].top).toBeCloseTo(0.2, 5);
    expect(found.boxes[0].width).toBeCloseTo(0.3, 5);
    expect(found.boxes[0].height).toBeCloseTo(0.02, 5);
  });

  describe('annotations of other PDF tools', () => {
    const createExternal = () =>
      createPdf((document) => {
        const { context } = document;
        const add = (entries: Record<string, unknown>) => {
          const ref = context.register(context.obj({ Type: 'Annot', ...entries } as never));
          document.getPage(0).node.addAnnot(ref);
          return ref;
        };
        const parent = add({
          Subtype: 'Highlight',
          Rect: [60, 624, 240, 640],
          QuadPoints: [60, 640, 240, 640, 60, 624, 240, 624],
          T: PDFString.of('Acrobat User'),
          Contents: PDFString.of('From Acrobat'),
        });
        add({
          Subtype: 'Text',
          Rect: [0, 0, 0, 0],
          IRT: parent,
          Contents: PDFString.of('A reply'),
          NM: PDFString.of('r1'),
        });
        add({ Subtype: 'Square', Rect: [10, 10, 50, 50], Contents: PDFString.of('Unrelated') });
      });

    test('are shown read-only with their own author', async () => {
      const [found, ...rest] = await readAnnotations(await createExternal());
      expect(rest).toHaveLength(0);
      expect(found).toMatchObject({ external: true, createdBy: { id: 'Acrobat User' }, page: 1 });
      expect(found.comments.map(({ body, external }) => [body, external])).toEqual([
        ['From Acrobat', true],
        ['A reply', true],
      ]);
    });

    test('are kept unchanged when review comments are added', async () => {
      const source = await createExternal();
      const [found] = await readAnnotations(source);
      const commented = { ...found, comments: [...found.comments, comment('c1', olaf)] };
      const bytes = await writeAnnotations(await writeAnnotations(source, [commented]), [commented]);
      expect((await annotationsOf(bytes)).map(({ subtype }) => subtype)).toEqual([
        '/Highlight',
        '/Text',
        '/Square',
        '/Text',
      ]);
      const [reopened] = await readAnnotations(bytes);
      expect(reopened.id).toBe(found.id);
      expect(reopened.comments.map(({ body }) => body)).toEqual(['From Acrobat', 'A reply', 'Comment c1']);
    });
  });

  test('fails instead of dropping a highlight on a page that does not exist', async () => {
    await expect(writeAnnotations(await createPdf(), [highlight('h1', [], 9)])).rejects.toThrow(/does not have/);
  });

  test('a reply points to the comment it answers and survives reopening and saving again', async () => {
    const review = [
      highlight('h1', [
        comment('c1', rita),
        comment('c2', olaf),
        { ...comment('c3', rita), replyTo: 'c2' },
        { ...comment('c4', olaf), replyTo: 'c1' },
      ]),
    ];
    const once = await writeAnnotations(await createPdf(), review);
    const bytes = await writeAnnotations(once, await readAnnotations(once));
    const annotations = await annotationsOf(bytes);
    const refOf = (id: string) => annotations.find((item) => item.text('NM') === id)?.ref;
    const parentOf = (id: string) => annotations.find((item) => item.text('NM') === id)?.parent;
    expect(annotations).toHaveLength(4);
    expect(parentOf('c2')).toBe(refOf('h1'));
    expect(parentOf('c3')).toBe(refOf('c2'));
    // c1 is the text of the highlight itself.
    expect(parentOf('c4')).toBe(refOf('h1'));
    const [read] = await readAnnotations(bytes);
    expect(Object.fromEntries(read.comments.map(({ id, replyTo }) => [id, replyTo]))).toEqual({
      c1: undefined,
      c2: undefined,
      c3: 'c2',
      c4: 'c1',
    });
  });

  test('the file does not grow when the same review is written again and again', async () => {
    const review = Array.from({ length: 30 }, (_, index) => highlight('h' + index, [], (index % 2) + 1));
    const first = await writeAnnotations(await createPdf(), review);
    let bytes = first;
    for (let visit = 0; visit < 10; visit += 1) bytes = await writeAnnotations(bytes, await readAnnotations(bytes));
    // pdf-lib itself adds two small objects per save, whatever the size of the review.
    expect(bytes.length - first.length).toBeLessThan(10 * 250);
    expect(await readAnnotations(bytes)).toEqual(await readAnnotations(first));
  });

  test('the annotated PDF keeps every object readable, so that network security scanners accept it', async () => {
    // The source PDF hides its objects in object streams, as many PDFs do.
    const source = await (await PDFDocument.load(await createPdf())).save({ useObjectStreams: true });
    const bytes = await writeAnnotations(source, [highlight('h1', [comment('c1')])], {
      reviewId: 'r1',
      operations: [],
    });
    const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
    expect(text).not.toMatch(/\/Type\s*\/ObjStm/);
    expect(text).not.toMatch(/\/Type\s*\/XRef/);
    expect(text).toMatch(/\nxref\n/);
    expect(text).toMatch(/\ntrailer\n/);
    expect(text).toMatch(/\/Type\s*\/Catalog/);
    expect(text).toMatch(/\/Subtype\s*\/Highlight/);
    expect(await readAnnotations(bytes)).toHaveLength(1);
  });
});

describe('text selection', () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;

  /* Two 600 x 800 pages with one line of text each, inside a scrollable viewer. */
  const buildViewer = () => {
    const viewer = document.createElement('section');
    [1, 2].forEach((number) => {
      const page = document.createElement('div');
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

  test('a keyboard selection is offered only when the Shift key is released', () => {
    const viewer = buildViewer();
    const { result } = renderHook(() => useTextSelection({ current: viewer }, true));
    const text = viewer.querySelector('[data-page="1"] span')!.firstChild!;
    const key = (type: string, name: string) =>
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent(type, { key: name, shiftKey: name !== 'Shift' || type === 'keydown' }),
        );
        document.dispatchEvent(new Event('selectionchange'));
        jest.advanceTimersByTime(500);
      });
    // A check that was planned just before must not interrupt the selection.
    document.dispatchEvent(new Event('selectionchange'));
    key('keydown', 'Shift');
    window.getSelection()?.setBaseAndExtent(text, 0, text, 1);
    key('keyup', 'ArrowRight');
    expect(result.current.pending).toBeNull();
    window.getSelection()?.setBaseAndExtent(text, 0, text, 4);
    key('keyup', 'Shift');
    expect(result.current.pending).toMatchObject({ text: 'Line', viaKeyboard: true });
  });

  test('a touch that the browser takes over does not block later selections', () => {
    const viewer = buildViewer();
    const { result } = renderHook(() => useTextSelection({ current: viewer }, true));
    const touch = (target: EventTarget, type: string) =>
      target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerType: 'touch' }));
    const text = viewer.querySelector('[data-page="1"] span')!.firstChild!;
    act(() => {
      touch(viewer, 'pointerdown');
      touch(viewer, 'pointercancel');
      window.getSelection()?.setBaseAndExtent(text, 0, text, 4);
      document.dispatchEvent(new Event('selectionchange'));
      jest.advanceTimersByTime(500);
    });
    expect(result.current.pending).toMatchObject({ text: 'Line', viaKeyboard: false });
  });
});

describe('PDF viewer', () => {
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

  const viewerRef = createRef<HTMLElement>();

  const renderViewer = (
    document: PDFDocumentProxy,
    highlightsByPage = new Map<number, Highlight[]>(),
    {
      scale = 1,
      activeId = '',
      onActivate = jest.fn(),
    }: { scale?: number; activeId?: string; onActivate?: jest.Mock } = {},
  ) =>
    render(
      <PdfViewer
        document={document}
        engine={engine}
        viewerRef={viewerRef}
        scale={scale}
        highlightsByPage={highlightsByPage}
        activeId={activeId}
        onActivate={onActivate}
        label='PDF document'
        empty='Empty'
      />,
    );

  test('recovers after the first page fails to load', async () => {
    const { document, getPage } = createDocument(2);
    getPage.mockRejectedValueOnce(new Error('Page unavailable'));
    renderViewer(document);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(observed).toHaveLength(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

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
        viewerRef={viewerRef}
        scale={2}
        highlightsByPage={new Map([[3, [passage]]])}
        activeId='h1'
        onActivate={jest.fn()}
        label='PDF document'
      />,
    );
    const zoomed = container.querySelector('[data-highlight-id="h1"]');
    expect(zoomed).toHaveStyle({ left: '600px', top: '400px', width: '120px' });
    expect(zoomed).toHaveAttribute('data-active', 'true');
  });

  test('highlights do not block text selection and are activated by clicking their area', async () => {
    const { document } = createDocument(3);
    const onActivate = jest.fn();
    const { container } = renderViewer(document, new Map([[3, [passage]]]), { onActivate });
    await waitFor(() => expect(container.querySelector('[data-highlight-id="h1"]')).not.toBeNull());
    // The text layer is above the highlights, so selection starts on the text.
    const page = container.querySelector<HTMLElement>('[data-page="3"]')!;
    const layers = Array.from(page.children);
    const highlightLayer = layers.findIndex((layer) => layer.querySelector('[data-highlight-id]'));
    expect(layers.findIndex((layer) => layer.matches('.textLayer'))).toBeGreaterThan(highlightLayer);
    jest.spyOn(page, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 800 } as DOMRect);
    fireEvent.click(page, { clientX: 320, clientY: 204 });
    expect(onActivate).toHaveBeenCalledWith('h1');
    fireEvent.click(page, { clientX: 10, clientY: 10 });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  describe('marks with comments', () => {
    const person = (name: string) => ({ id: name.toLowerCase(), name });
    const posted = (id: string, name: string, minute: number, replyTo?: string) => ({
      id,
      body: 'Text ' + id,
      createdAt: '2026-01-01T10:0' + minute + ':00.000Z',
      author: person(name),
      replyTo,
    });
    const first: Highlight = {
      ...passage,
      comments: [posted('c1', 'Rita', 1), posted('c2', 'Olaf', 2), posted('r1', 'Mia', 3, 'c1')],
    };
    const second: Highlight = { ...passage, id: 'h2', createdBy: person('Olaf'), comments: [posted('c3', 'Olaf', 4)] };

    const setup = async (marks: Highlight[], options: { activeId?: string; onActivate?: jest.Mock } = {}) => {
      const { document: pdf } = createDocument(3);
      const view = renderViewer(pdf, new Map([[3, marks]]), options);
      await waitFor(() => expect(view.container.querySelector('[data-highlight-id="h1"]')).not.toBeNull());
      const page = view.container.querySelector<HTMLElement>('[data-page="3"]')!;
      jest
        .spyOn(page, 'getBoundingClientRect')
        .mockReturnValue({ left: 0, top: 0, width: 600, height: 800 } as DOMRect);
      return page;
    };
    const shown = () =>
      Array.from(screen.getByRole('tooltip').querySelectorAll('li p')).map((item) => item.textContent);

    test('hovering shows every comment and reply of the mark in thread order', async () => {
      const page = await setup([first]);
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      expect(shown()).toEqual(['Text c1', 'Text r1', 'Text c2']);
      ['Rita', 'Olaf', 'Mia', 'Reply to Rita'].forEach((text) => expect(screen.getByText(text)).toBeVisible());
      fireEvent.mouseMove(page, { clientX: 10, clientY: 10 });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    test('clicking a mark keeps its comments open until they are closed', async () => {
      const page = await setup([first]);
      const at = { clientX: 320, clientY: 204 };
      const pin = () => {
        fireEvent.mouseMove(page, at);
        fireEvent.mouseDown(page, at);
        fireEvent.click(page, at);
        return screen.getByRole('dialog', { name: 'Comments' });
      };
      const dialog = pin();
      expect(dialog).toHaveFocus();
      // Moving or leaving the pointer, and using the comments themselves, does not close them.
      fireEvent.mouseMove(page, { clientX: 10, clientY: 10 });
      fireEvent.mouseLeave(page);
      fireEvent.mouseDown(screen.getByText('Text c2'));
      fireEvent.click(screen.getByText('Text c2'));
      fireEvent.mouseDown(document.body);
      expect(dialog).toBeVisible();
      expect(screen.getByText('Text r1')).toBeVisible();

      const closed = () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Close comments' }));
      closed();
      pin();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      closed();
      pin();
      fireEvent.mouseDown(page, { clientX: 10, clientY: 10 });
      closed();
    });

    test('Escape hides the comments under the pointer', async () => {
      const page = await setup([first]);
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      // They do not come back while the pointer moves on the same mark.
      fireEvent.mouseMove(page, { clientX: 322, clientY: 204 });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      fireEvent.mouseMove(page, { clientX: 10, clientY: 10 });
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      expect(screen.getByRole('tooltip')).toBeVisible();
    });

    test('the comments of a long highlight show next to the line under the pointer', async () => {
      const [box] = passage.boxes;
      const long = { ...first, boxes: [{ ...box, top: 0.01 }, box] };
      const page = await setup([long]);
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      // Without layout the viewer has no height, so the comments open above the line.
      expect(parseFloat(screen.getByRole('tooltip').style.bottom)).toBeCloseTo((1 - box.top) * 100, 3);
    });

    test('comments that are cut off while hovering say how to read them', async () => {
      const hint = 'Click the highlight to keep the comments open and scroll.';
      const page = await setup([first]);
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
      cleanup();
      const height = jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500);
      fireEvent.mouseMove(await setup([first]), { clientX: 320, clientY: 204 });
      expect(screen.getByText(hint)).toBeVisible();
      height.mockRestore();
    });

    test('hovering marks of several reviewers on the same text shows the comments of all of them', async () => {
      const page = await setup([first, second]);
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204 });
      expect(shown()).toEqual(['Text c1', 'Text r1', 'Text c2', 'Text c3']);
    });

    test('is not shown while text is being selected or for a mark without comments', async () => {
      const page = await setup([first]);
      fireEvent.mouseMove(page, { clientX: 320, clientY: 204, buttons: 1 });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      const empty = await setup([{ ...passage, comments: [] }]);
      fireEvent.mouseMove(empty, { clientX: 320, clientY: 204 });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    test('clicking marks that cover each other reaches every one of them', async () => {
      const onActivate = jest.fn();
      fireEvent.click(await setup([first, second], { onActivate }), { clientX: 320, clientY: 204 });
      expect(onActivate).toHaveBeenLastCalledWith('h2');
      cleanup();
      fireEvent.click(await setup([first, second], { onActivate, activeId: 'h2' }), { clientX: 320, clientY: 204 });
      expect(onActivate).toHaveBeenLastCalledWith('h1');
    });
  });
});

describe('viewer toolbar', () => {
  test('leaving the page field moves the PDF only when another page was typed', () => {
    const onPage = jest.fn();
    render(
      <ViewerToolbar
        scale={1}
        fitWidth
        page={3}
        pageCount={9}
        onScale={jest.fn()}
        onFitWidth={jest.fn()}
        onPage={onPage}
        searchOpen={false}
        onToggleSearch={jest.fn()}
      />,
    );
    const field = screen.getByLabelText('Page number');
    fireEvent.focus(field);
    fireEvent.blur(field);
    expect(onPage).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '7' } });
    fireEvent.blur(field);
    expect(onPage).toHaveBeenCalledWith(7);
  });
});

describe('PDF engine', () => {
  const bytes = new Uint8Array([1, 2, 3]);

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockSeen.length = 0;
    mockWorkerCodeFails = false;
    delete (globalThis as any).pdfjsWorker;
  });

  const loadEngine = () => import('./pdf-engine');

  test('PDF.js never evaluates code from a PDF and runs without a worker URL', async () => {
    const { loadDocument } = await loadEngine();
    const { getDocument: open, PDFWorker: worker } = await import('pdfjs-dist');
    await expect(loadDocument(bytes).promise).resolves.toBe('document');
    await loadDocument(bytes).promise;
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ data: bytes, isEvalSupported: false }));
    // One worker for all documents, made from the bundled code.
    expect(worker).toHaveBeenCalledTimes(1);
    expect(mockSeen).toEqual([{ WorkerMessageHandler: mockWorkerCode.WorkerMessageHandler }]);
  });

  test('the worker code of another PDF.js version on the page is left as it was', async () => {
    const other = { WorkerMessageHandler: 'other version' };
    (globalThis as any).pdfjsWorker = other;
    const { loadDocument } = await loadEngine();
    await loadDocument(bytes).promise;
    expect(mockSeen).toEqual([{ WorkerMessageHandler: mockWorkerCode.WorkerMessageHandler }]);
    expect((globalThis as any).pdfjsWorker).toBe(other);
  });

  test('a PDF can be opened after the PDF.js code failed to load once', async () => {
    const { loadDocument } = await loadEngine();
    mockWorkerCodeFails = true;
    await expect(loadDocument(bytes).promise).rejects.toThrow('chunk not loaded');
    mockWorkerCodeFails = false;
    await expect(loadDocument(bytes).promise).resolves.toBe('document');
  });

  test('a document that is closed while PDF.js is loading is never opened', async () => {
    const { loadDocument } = await loadEngine();
    const { getDocument: open } = await import('pdfjs-dist');
    const loading = loadDocument(bytes);
    void loading.destroy();
    await expect(loading.promise).rejects.toThrow('Loading was cancelled.');
    expect(open).not.toHaveBeenCalled();
  });
});
