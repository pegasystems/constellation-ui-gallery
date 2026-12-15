import {
  applyOperation,
  canModifyComment,
  canRemoveHighlight,
  findDuplicate,
  getArchive,
  applyOperations,
  compactBoxes,
  emptyReview,
  getHighlights,
  mergeEmbedded,
  parseReview,
  ReviewConflictError,
  serializeReview,
  type Highlight,
  type ReviewDocument,
} from './review-model';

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

describe('edit, delete and restore', () => {
  const alice = { id: 'alice@org', name: 'Alice' };
  const bob = { id: 'bob@org', name: 'Bob' };
  const authored = (id: string, author = alice) => ({ ...comment(id), author });
  const owned = (comments: Highlight['comments'] = []) => ({ ...highlight('h1', comments), createdBy: alice });
  const target = { attachmentId: 'A1', highlightId: 'h1', commentId: 'c1' };

  test('an edit keeps the original author and records who changed it', () => {
    const next = applyOperation(bound([owned([authored('c1')])]), {
      type: 'editComment',
      ...target,
      body: 'Changed',
      by: alice,
      at: '2026-05-01T00:00:00Z',
    });
    const [saved] = getHighlights(next)[0].comments;
    expect(saved).toMatchObject({ body: 'Changed', author: alice, edited: { by: alice, at: '2026-05-01T00:00:00Z' } });
    expect(saved.createdAt).toBe(comment('c1').createdAt);
  });

  test('only the author may edit or delete a comment, and legacy comments are read-only', () => {
    const edit = { type: 'editComment', ...target, body: 'x', by: bob, at: '2026-05-01T00:00:00Z' } as const;
    expect(() => applyOperation(bound([owned([authored('c1')])]), edit)).toThrow(ReviewConflictError);
    expect(() => applyOperation(bound([owned([comment('c1')])]), { ...edit, by: alice })).toThrow(ReviewConflictError);
  });

  test('the newest edit wins regardless of the order in which edits arrive', () => {
    const base = bound([owned([authored('c1')])]);
    const newer = { type: 'editComment', ...target, body: 'Newer', by: alice, at: '2026-05-02T00:00:00Z' } as const;
    const older = { ...newer, body: 'Older', at: '2026-05-01T00:00:00Z' };
    expect(getHighlights(applyOperations(base, [newer, older]).document)[0].comments[0].body).toBe('Newer');
    expect(getHighlights(applyOperations(base, [older, newer]).document)[0].comments[0].body).toBe('Newer');
  });

  test('deleting keeps the comment as a tombstone, and a later restore brings it back', () => {
    const base = bound([owned([authored('c1')])]);
    const remove = {
      type: 'setCommentDeleted',
      ...target,
      deleted: true,
      by: alice,
      at: '2026-05-01T00:00:00Z',
    } as const;
    const deleted = applyOperation(base, remove);
    expect(getHighlights(deleted)[0].comments).toHaveLength(0);
    expect(JSON.parse(serializeReview(deleted)).highlights[0].comments[0].body).toBe('Comment c1');
    // Replaying the deletion after a newer restore does not delete the comment again.
    const restored = applyOperations(deleted, [{ ...remove, deleted: false, at: '2026-05-02T00:00:00Z' }, remove]);
    expect(getHighlights(restored.document)[0].comments).toHaveLength(1);
  });

  test('a highlight can be removed by its creator unless others have commented', () => {
    const remove = {
      type: 'setHighlightDeleted',
      attachmentId: 'A1',
      highlightId: 'h1',
      deleted: true,
      by: alice,
      at: '2026-05-01T00:00:00Z',
    } as const;
    expect(getHighlights(applyOperation(bound([owned([authored('c1')])]), remove))).toHaveLength(0);
    expect(() => applyOperation(bound([owned([authored('c1', bob)])]), remove)).toThrow(ReviewConflictError);
    expect(() => applyOperation(bound([owned()]), { ...remove, by: bob })).toThrow(ReviewConflictError);
    expect(() => applyOperation(bound([highlight('h1')]), remove)).toThrow(ReviewConflictError);
  });

  test('a comment added to a removed highlight is rejected instead of being hidden', () => {
    const removed = applyOperation(bound([owned()]), {
      type: 'setHighlightDeleted',
      attachmentId: 'A1',
      highlightId: 'h1',
      deleted: true,
      by: alice,
      at: '2026-05-01T00:00:00Z',
    });
    expect(() =>
      applyOperation(removed, {
        type: 'addComment',
        attachmentId: 'A1',
        highlightId: 'h1',
        comment: authored('c9', bob),
      }),
    ).toThrow(ReviewConflictError);
  });

  test('permission helpers', () => {
    expect(canModifyComment(authored('c1'), alice)).toBe(true);
    expect(canModifyComment(authored('c1'), bob)).toBe(false);
    expect(canModifyComment(comment('c1'), alice)).toBe(false);
    expect(canModifyComment(authored('c1'), null)).toBe(false);
    expect(canRemoveHighlight(getHighlights(bound([owned([authored('c1')])]))[0], alice)).toBe(true);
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

describe('mergeEmbedded', () => {
  const author = { id: 'olaf@motorins', name: 'Olaf Other' };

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
