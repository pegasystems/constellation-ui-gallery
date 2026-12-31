import { createContext, useContext } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/*
 * Review data model: parsing, validation and change operations.
 *
 * The review is stored as JSON in one case property. Three rules protect that data:
 * 1. Data that cannot be read is never overwritten. parseReview reports it as
 *    'invalid' and the widget becomes read-only instead of starting over.
 * 2. Changes are recorded as operations and re-applied to the latest stored copy right
 *    before every save. Operations are idempotent and merge by ID, so retries and
 *    concurrent reviewers do not overwrite each other's highlights and comments.
 * 3. Posted comments and replies are permanent: no operation changes or removes one.
 *    A highlight can be removed only while it has no comments. Its removal is a timestamped
 *    deletion stamp (a "tombstone") and the latest stamp wins, so replaying an older
 *    operation never undoes a newer change.
 *
 * Reading is tolerant: a stored comment may lack its author or carry an edit or deletion stamp.
 */

export const REVIEW_VERSION = 1;

export type Box = { left: number; top: number; width: number; height: number };
export type Operator = { id: string; name: string };
/* Lines are counted from the top of the page using the PDF's text positions (see computeTextLines). */
export type TextLocation = { page: number; startLine?: number; endLine?: number };
export type ChangeStamp = { by: Operator; at: string };
export type DeletionState = ChangeStamp & { deleted: boolean };

export type ReviewComment = {
  id: string;
  body: string;
  createdAt: string;
  /* Absent when the author of the comment is not known. */
  author?: Operator;
  location?: TextLocation;
  /* ID of the comment or reply this one answers. Absent in comments on the highlight itself. */
  replyTo?: string;
  /* Read from an annotation that another PDF tool wrote; shown read-only. */
  external?: boolean;
  /* Only read, never written. The original author is kept in `author`. */
  edited?: ChangeStamp;
  deletion?: DeletionState;
  [extra: string]: unknown;
};
export type Highlight = {
  id: string;
  page: number;
  text: string;
  boxes: Box[];
  comments: ReviewComment[];
  createdBy?: Operator;
  createdAt?: string;
  location?: TextLocation;
  /* Highlights made in one action (all matches of a search) share one comment thread. This is
   * the ID of the first of them, which holds the comments. */
  group?: string;
  external?: boolean;
  deletion?: DeletionState;
  [extra: string]: unknown;
};
/* The case attachment that contains the highlights and comments as PDF annotations. */
export type AnnotatedFile = { attachmentId: string; fingerprint: string; at: string };
export type ArchivedReview = {
  attachmentId: string;
  fileName: string;
  archivedAt: string;
  highlights: unknown[];
  annotated?: AnnotatedFile;
};

/*
 * Stored shape. Highlight entries are kept as unknown so that entries this version
 * cannot interpret (or that were damaged) are written back unchanged rather than dropped.
 * Unknown top-level fields are preserved for the same reason.
 */
export type ReviewDocument = {
  version: typeof REVIEW_VERSION;
  /* The PDF the review was started on. It identifies the review and does not change when
   * a new annotated copy is saved. */
  attachmentId: string;
  fileName: string;
  highlights: unknown[];
  annotated?: AnnotatedFile;
  archive?: ArchivedReview[];
  [extra: string]: unknown;
};

export type ParsedReview =
  | { status: 'empty'; document: ReviewDocument }
  | { status: 'valid'; document: ReviewDocument }
  | { status: 'invalid'; reason: string };

export const emptyReview = (): ReviewDocument => ({
  version: REVIEW_VERSION,
  attachmentId: '',
  fileName: '',
  highlights: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isBox = (value: unknown): value is Box =>
  isRecord(value) &&
  isFiniteNumber(value.left) &&
  isFiniteNumber(value.top) &&
  isFiniteNumber(value.width) &&
  isFiniteNumber(value.height);

const isOperator = (value: unknown): value is Operator =>
  isRecord(value) && typeof value.id === 'string' && value.id !== '' && typeof value.name === 'string';

/* A highlight is usable when it can be identified, placed on a page and displayed. */
export const isHighlight = (value: unknown): value is Highlight =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id !== '' &&
  isFiniteNumber(value.page) &&
  typeof value.text === 'string' &&
  Array.isArray(value.boxes);

const isComment = (value: unknown): value is ReviewComment =>
  isRecord(value) && typeof value.id === 'string' && typeof value.body === 'string';

const isDeleted = (value: { deletion?: unknown }) => isRecord(value.deletion) && value.deletion.deleted === true;

const normalizeLocation = (value: unknown, page: number): TextLocation | undefined => {
  if (!isRecord(value)) return undefined;
  const location: TextLocation = { page: isFiniteNumber(value.page) ? value.page : page };
  if (isFiniteNumber(value.startLine) && value.startLine > 0) location.startLine = value.startLine;
  if (isFiniteNumber(value.endLine) && value.endLine > 0) location.endLine = value.endLine;
  return location;
};

const normalizeHighlight = (highlight: Highlight): Highlight => ({
  ...highlight,
  // A stored highlight can have one rectangle per text span; show them merged per line.
  boxes: compactBoxes(highlight.boxes.filter(isBox)),
  createdBy: isOperator(highlight.createdBy) ? highlight.createdBy : undefined,
  location: normalizeLocation(highlight.location, highlight.page),
  comments: (Array.isArray(highlight.comments) ? highlight.comments : [])
    .filter((comment) => isComment(comment) && !isDeleted(comment))
    .map((comment) => ({
      ...comment,
      author: isOperator(comment.author) ? comment.author : undefined,
      location: normalizeLocation(comment.location, highlight.page),
      edited: isRecord(comment.edited) && isOperator(comment.edited.by) ? (comment.edited as ChangeStamp) : undefined,
    })),
});

/* Read-only view of the visible (usable, not deleted) highlights, normalized for display. */
export const getHighlights = (document: ReviewDocument): Highlight[] =>
  document.highlights
    .filter((item) => isHighlight(item) && !isDeleted(item))
    .map((item) => normalizeHighlight(item as Highlight));

/*
 * Highlights to show for a PDF that contains embedded annotations: the stored highlights
 * plus those found only in the file. Entries are matched by ID, so nothing appears twice.
 * The stored copy wins, because it also records later edits and deletions; a highlight or
 * comment that was deleted in the review is not brought back by an older file.
 */
export const mergeEmbedded = (document: ReviewDocument, embedded: Highlight[]): Highlight[] => {
  const stored = new Map<string, Record<string, unknown>>();
  document.highlights.filter(isRecord).forEach((item) => stored.set(String(item.id), item));
  const additions = new Map<string, ReviewComment[]>();
  const onlyInFile: Highlight[] = [];
  embedded.filter(isHighlight).forEach((item) => {
    const known = stored.get(item.id);
    if (!known) {
      stored.set(item.id, item);
      onlyInFile.push(normalizeHighlight(item));
      return;
    }
    const knownComments = Array.isArray(known.comments) ? known.comments.filter(isRecord) : [];
    const ids = new Set(knownComments.map((comment) => comment.id));
    additions.set(
      item.id,
      normalizeHighlight(item).comments.filter((comment) => !ids.has(comment.id)),
    );
  });
  return [
    ...getHighlights(document).map((item) => {
      const extra = additions.get(item.id);
      return extra?.length ? { ...item, comments: [...item.comments, ...extra] } : item;
    }),
    ...onlyInFile,
  ];
};

/*
 * Gives every highlight of a group the comments of the whole group. A highlight whose group
 * no longer has its first highlight stands alone.
 */
export const shareGroupComments = (highlights: Highlight[]): Highlight[] => {
  const ids = new Set(highlights.map(({ id }) => id));
  const groups = new Map<string, ReviewComment[]>();
  highlights.forEach(({ group, comments }) => {
    if (group && ids.has(group)) groups.set(group, [...(groups.get(group) ?? []), ...comments]);
  });
  return highlights.map((item) => {
    if (!item.group) return item;
    const comments = groups.get(item.group);
    return comments ? { ...item, comments } : { ...item, group: undefined };
  });
};

/* ID of the highlight whose comment thread belongs to this one. Use after shareGroupComments(). */
export const threadId = ({ id, group }: Highlight) => group ?? id;

/* The latest annotated copy of the PDF, if one was saved. */
export const getAnnotatedFile = (document: ReviewDocument): AnnotatedFile | null => {
  const value: unknown = document.annotated;
  return isRecord(value) && typeof value.attachmentId === 'string' && value.attachmentId
    ? (value as AnnotatedFile)
    : null;
};

/* Increase when pdf-annotations.ts writes the same review differently, so existing copies are renewed. */
const ANNOTATION_FORMAT = 3;

/* Identifies the content of a list of highlights, to tell whether a PDF contains all of it. */
export const fingerprint = (highlights: Highlight[]): string => {
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  const content = JSON.stringify([
    ANNOTATION_FORMAT,
    ...[...highlights]
      .sort(byId)
      .map((item) => [
        item.id,
        item.page,
        item.text,
        item.boxes.map((box) => [box.left, box.top, box.width, box.height]),
        [...item.comments]
          .sort(byId)
          .map((comment) => [comment.id, comment.body, comment.author?.id, comment.edited?.at]),
      ]),
  ]);
  // A fast 53-bit hash. It only detects changes and is not a security measure.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '-' + content.length.toString(36);
};

/*
 * Changes that copy a highlight, or comments of it, from the PDF into the stored review.
 * Needed before such an entry can be commented on or removed.
 */
export const importOperations = (document: ReviewDocument, highlight: Highlight): ReviewOperation[] => {
  const { attachmentId } = document;
  const known = document.highlights.find((item) => isRecord(item) && item.id === highlight.id);
  if (!isRecord(known)) return [{ type: 'addHighlight', attachmentId, highlight }];
  const comments = Array.isArray(known.comments) ? known.comments.filter(isRecord) : [];
  return highlight.comments
    .filter((comment) => !comments.some((item) => item.id === comment.id))
    .map((comment) => ({ type: 'addComment', attachmentId, highlightId: highlight.id, comment }));
};

export type ArchiveEntry = { attachmentId: string; fileName: string; archivedAt: string; highlights: Highlight[] };

/* Previous reviews kept when the PDF was replaced, newest first. */
export const getArchive = (document: ReviewDocument): ArchiveEntry[] =>
  (document.archive ?? [])
    .filter(isRecord)
    .map((entry) => ({
      attachmentId: String(entry.attachmentId ?? ''),
      fileName: String(entry.fileName ?? ''),
      archivedAt: String(entry.archivedAt ?? ''),
      highlights: (Array.isArray(entry.highlights) ? entry.highlights : [])
        .filter((item) => isHighlight(item) && !isDeleted(item))
        .map((item) => normalizeHighlight(item as Highlight)),
    }))
    .reverse();

/* The creator may remove a highlight until someone comments on it: posted comments are permanent. */
export const canRemoveHighlight = (highlight: Highlight, operator: Operator | null) =>
  Boolean(
    operator && !highlight.external && highlight.createdBy?.id === operator.id && highlight.comments.length === 0,
  );

export type ThreadEntry = { comment: ReviewComment; depth: number; parent?: ReviewComment };

/*
 * Comments in reading order: oldest first, each followed by its replies. A comment whose
 * parent or creation time is not known is never left out: it is listed at the top level, or
 * where it was stored.
 */
export const threadComments = (comments: ReviewComment[]): ThreadEntry[] => {
  let latest = 0;
  const sorted = comments
    .map((comment) => {
      const time = Date.parse(comment.createdAt);
      latest = Number.isNaN(time) ? latest : time;
      return { comment, time: latest };
    })
    .sort((a, b) => a.time - b.time)
    .map(({ comment }) => comment);
  const byId = new Map(sorted.map((comment) => [comment.id, comment]));
  const parentOf = (comment: ReviewComment) =>
    comment.replyTo && comment.replyTo !== comment.id ? byId.get(comment.replyTo) : undefined;
  const replies = new Map<string, ReviewComment[]>();
  sorted.forEach((comment) => {
    const parent = parentOf(comment);
    if (!parent) return;
    const siblings = replies.get(parent.id);
    if (siblings) siblings.push(comment);
    else replies.set(parent.id, [comment]);
  });
  const result: ThreadEntry[] = [];
  const listed = new Set<ReviewComment>();
  const add = (root: ReviewComment, depth: number) => {
    if (listed.has(root)) return;
    const stack: ThreadEntry[] = [{ comment: root, depth }];
    while (stack.length) {
      const entry = stack.pop()!;
      if (listed.has(entry.comment)) continue;
      listed.add(entry.comment);
      result.push(entry);
      const children = replies.get(entry.comment.id) ?? [];
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ comment: children[i], depth: entry.depth + 1, parent: entry.comment });
      }
    }
  };
  sorted.filter((comment) => !parentOf(comment)).forEach((comment) => add(comment, 0));
  // Only damaged data (comments that answer each other in a circle) is left here.
  sorted.forEach((comment) => add(comment, 0));
  return result;
};

export const parseReview = (raw: unknown): ParsedReview => {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { status: 'empty', document: emptyReview() };
  }
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return {
        status: 'invalid',
        reason: 'The saved review is not valid JSON. It may have been cut off by the property length limit.',
      };
    }
  }
  if (!isRecord(value)) return { status: 'invalid', reason: 'The saved review has an unexpected format.' };
  if (value.version !== REVIEW_VERSION) {
    return {
      status: 'invalid',
      reason: 'The saved review uses an unsupported format version (' + String(value.version) + ').',
    };
  }
  if (!Array.isArray(value.highlights)) {
    return { status: 'invalid', reason: 'The saved review has no highlight list.' };
  }
  if (value.archive !== undefined && !Array.isArray(value.archive)) {
    return { status: 'invalid', reason: 'The saved review has an unreadable archive.' };
  }
  return {
    status: 'valid',
    document: {
      ...value,
      version: REVIEW_VERSION,
      attachmentId: typeof value.attachmentId === 'string' ? value.attachmentId : String(value.attachmentId ?? ''),
      fileName: typeof value.fileName === 'string' ? value.fileName : String(value.fileName ?? ''),
      highlights: value.highlights,
    } as ReviewDocument,
  };
};

export const serializeReview = (document: ReviewDocument): string => JSON.stringify(document);

export type ReviewOperation =
  /* Associates an unbound review with the PDF it is displayed on. */
  | { type: 'bindDocument'; attachmentId: string; fileName: string }
  /* Starts a review of a newly uploaded PDF; the previous review is archived, not deleted. */
  | { type: 'replaceDocument'; previousAttachmentId: string; attachmentId: string; fileName: string; at: string }
  /* Records the attachment that contains the review as PDF annotations. */
  | { type: 'setAnnotatedFile'; attachmentId: string; annotated: AnnotatedFile }
  | { type: 'addHighlight'; attachmentId: string; highlight: Highlight }
  /* One action that adds many highlights, for example all matches of a search. */
  | { type: 'addHighlights'; attachmentId: string; highlights: Highlight[] }
  | { type: 'addComment'; attachmentId: string; highlightId: string; comment: ReviewComment }
  | {
      type: 'setHighlightDeleted';
      attachmentId: string;
      highlightId: string;
      deleted: boolean;
      by: Operator;
      at: string;
    };

export class ReviewConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewConflictError';
  }
}

const requireDocument = (document: ReviewDocument, attachmentId: string) => {
  if (document.attachmentId !== attachmentId) {
    throw new ReviewConflictError('The PDF for this review was changed by someone else.');
  }
};

const findHighlight = (document: ReviewDocument, highlightId: string) => {
  const index = document.highlights.findIndex((item) => isHighlight(item) && item.id === highlightId);
  if (index < 0) throw new ReviewConflictError('The highlight for this change no longer exists.');
  return { index, highlight: document.highlights[index] as Highlight };
};

const replaceHighlight = (document: ReviewDocument, index: number, highlight: Highlight): ReviewDocument => {
  const highlights = [...document.highlights];
  highlights[index] = highlight;
  return { ...document, highlights };
};

/*
 * True when a removal would hide a comment: one on the highlight itself, or on another highlight
 * of its group, because the comments of a group belong to all of them.
 */
const hasComments = (document: ReviewDocument, highlight: Highlight): boolean => {
  const commented = ({ comments }: Highlight) =>
    Array.isArray(comments) && comments.some((comment) => isComment(comment) && !isDeleted(comment));
  if (commented(highlight)) return true;
  if (!highlight.group) return false;
  const group = document.highlights.filter(
    (item): item is Highlight => isHighlight(item) && item.group === highlight.group && !isDeleted(item),
  );
  return group.some(({ id }) => id === highlight.group) && group.some(commented);
};

/* Undoes the removal of a highlight and its group. The stamp is not older than the removal. */
const restoreHighlight = (document: ReviewDocument, highlight: Highlight, at: string): ReviewDocument => ({
  ...document,
  highlights: document.highlights.map((item) => {
    if (!isHighlight(item) || !isDeleted(item)) return item;
    if (item.id !== highlight.id && !(highlight.group && item.group === highlight.group)) return item;
    const deletion = item.deletion as DeletionState;
    return { ...item, deletion: { ...deletion, deleted: false, at: at > deletion.at ? at : deletion.at } };
  }),
});

/* Last-writer-wins: a stamp only replaces one that is not newer. */
const isNewer = (at: string, current: ChangeStamp | undefined) => !current || at >= current.at;

/*
 * Applies one operation and returns a new document. Applying the same operation twice
 * has no further effect. Throws ReviewConflictError when the operation no longer fits
 * the stored review, for example a comment on a highlight that was archived meanwhile.
 */
export const applyOperation = (document: ReviewDocument, operation: ReviewOperation): ReviewDocument => {
  switch (operation.type) {
    case 'bindDocument': {
      if (document.attachmentId === operation.attachmentId) return document;
      if (document.attachmentId) {
        throw new ReviewConflictError('This review already belongs to another PDF.');
      }
      return { ...document, attachmentId: operation.attachmentId, fileName: operation.fileName };
    }
    case 'replaceDocument': {
      if (document.attachmentId === operation.attachmentId) return document;
      if (document.attachmentId !== operation.previousAttachmentId) {
        throw new ReviewConflictError('The PDF for this review was replaced by someone else.');
      }
      const hasContent = document.attachmentId !== '' || document.highlights.length > 0;
      const archive = hasContent
        ? [
            ...(document.archive ?? []),
            {
              attachmentId: document.attachmentId,
              fileName: document.fileName,
              archivedAt: operation.at,
              highlights: document.highlights,
              ...(document.annotated ? { annotated: document.annotated } : {}),
            },
          ]
        : document.archive;
      return {
        ...document,
        attachmentId: operation.attachmentId,
        fileName: operation.fileName,
        highlights: [],
        annotated: undefined,
        ...(archive ? { archive } : {}),
      };
    }
    case 'setAnnotatedFile': {
      requireDocument(document, operation.attachmentId);
      const current = getAnnotatedFile(document);
      if (current && current.at >= operation.annotated.at) return document;
      return { ...document, annotated: operation.annotated };
    }
    case 'addHighlight': {
      requireDocument(document, operation.attachmentId);
      if (document.highlights.some((item) => isRecord(item) && item.id === operation.highlight.id)) return document;
      return { ...document, highlights: [...document.highlights, operation.highlight] };
    }
    case 'addHighlights': {
      requireDocument(document, operation.attachmentId);
      const known = new Set(document.highlights.filter(isRecord).map((item) => item.id));
      const added = operation.highlights.filter((item) => !known.has(item.id));
      return added.length ? { ...document, highlights: [...document.highlights, ...added] } : document;
    }
    case 'addComment': {
      requireDocument(document, operation.attachmentId);
      const { index, highlight } = findHighlight(document, operation.highlightId);
      const comments = Array.isArray(highlight.comments) ? highlight.comments : [];
      if (comments.some((comment) => isRecord(comment) && comment.id === operation.comment.id)) return document;
      // Posted comments are permanent, so a comment wins over a removal made at the same time.
      const current = isDeleted(highlight)
        ? restoreHighlight(document, highlight, String(operation.comment.createdAt))
        : document;
      return replaceHighlight(current, index, {
        ...(current.highlights[index] as Highlight),
        comments: [...comments, operation.comment],
      });
    }
    case 'setHighlightDeleted': {
      requireDocument(document, operation.attachmentId);
      const { index, highlight } = findHighlight(document, operation.highlightId);
      const current = isRecord(highlight.deletion) ? (highlight.deletion as DeletionState) : undefined;
      if (!isNewer(operation.at, current) || (current?.at === operation.at && current.deleted === operation.deleted)) {
        return document;
      }
      if (!isOperator(highlight.createdBy) || highlight.createdBy.id !== operation.by.id) {
        throw new ReviewConflictError('Only the reviewer who created a highlight can remove it.');
      }
      if (operation.deleted && !current?.deleted && (highlight.external || hasComments(document, highlight))) {
        throw new ReviewConflictError('The highlight has comments and was kept.');
      }
      return replaceHighlight(document, index, {
        ...highlight,
        deletion: { deleted: operation.deleted, by: operation.by, at: operation.at },
      });
    }
    default:
      return document;
  }
};

export type RejectedOperation = { operation: ReviewOperation; reason: string };

/* Applies operations in order, collecting the ones that conflict instead of failing all of them. */
export const applyOperations = (document: ReviewDocument, operations: ReviewOperation[]) => {
  const rejected: RejectedOperation[] = [];
  const result = operations.reduce((current, operation) => {
    try {
      return applyOperation(current, operation);
    } catch (error) {
      if (!(error instanceof ReviewConflictError)) throw error;
      rejected.push({ operation, reason: error.message });
      return current;
    }
  }, document);
  return { document: result, rejected };
};

/*
 * The operations among `value` that can be applied safely. Used for operations read from a PDF:
 * anyone who can attach a file can write them, so nothing about their shape is taken for granted.
 */
export const readOperations = (value: unknown, pageCount: number): ReviewOperation[] => {
  const isPlaced = (item: unknown) =>
    isHighlight(item) && Number.isInteger(item.page) && item.page >= 1 && item.page <= pageCount;
  const isValid = (item: unknown): item is ReviewOperation => {
    if (!isRecord(item) || typeof item.attachmentId !== 'string' || !item.attachmentId) return false;
    switch (item.type) {
      case 'bindDocument':
        return typeof item.fileName === 'string';
      case 'addHighlight':
        return isPlaced(item.highlight);
      case 'addHighlights':
        return Array.isArray(item.highlights) && item.highlights.every(isPlaced);
      case 'addComment':
        return typeof item.highlightId === 'string' && isComment(item.comment);
      case 'setHighlightDeleted':
        return (
          typeof item.highlightId === 'string' &&
          typeof item.deleted === 'boolean' &&
          typeof item.at === 'string' &&
          isOperator(item.by)
        );
      default:
        return false;
    }
  };
  return Array.isArray(value) ? value.filter(isValid) : [];
};

/*
 * Returns a function that gives back the previous object for every highlight whose content did
 * not change. Without it, one new comment would re-render every comment thread.
 */
export const createHighlightCache = () => {
  let known = new Map<string, { content: string; highlight: Highlight }>();
  return (highlights: Highlight[]): Highlight[] => {
    const next = new Map<string, { content: string; highlight: Highlight }>();
    const result = highlights.map((highlight) => {
      const content = JSON.stringify(highlight);
      const previous = known.get(highlight.id);
      const entry = previous?.content === content ? previous : { content, highlight };
      next.set(highlight.id, entry);
      return entry.highlight;
    });
    known = next;
    return result;
  };
};

export const createId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

const round = (value: number) => Math.round(value * 10000) / 10000;

/*
 * Reduces the rectangles of a text selection to one box per line segment.
 * Range.getClientRects() returns one rectangle per text span plus duplicates for
 * nested elements. Boxes on the same line that touch or overlap are merged; boxes
 * contained in another box are dropped. Coordinates are page fractions, rounded to
 * 4 decimals (0.01% of the page size).
 */
export const compactBoxes = (boxes: Box[]): Box[] => {
  const sorted = boxes
    .filter((box) => isBox(box) && box.width > 0.0005 && box.height > 0.0005)
    .map((box) => ({ ...box }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Box[] = [];
  for (const box of sorted) {
    const line = lines.find((candidate) => {
      const overlap =
        Math.min(candidate.top + candidate.height, box.top + box.height) - Math.max(candidate.top, box.top);
      const sameLine = overlap > 0.5 * Math.min(candidate.height, box.height);
      const gap = box.left - (candidate.left + candidate.width);
      const touching = gap <= 0.01 && box.left + box.width >= candidate.left - 0.01;
      return sameLine && touching;
    });
    if (!line) {
      lines.push(box);
      continue;
    }
    const right = Math.max(line.left + line.width, box.left + box.width);
    const bottom = Math.max(line.top + line.height, box.top + box.height);
    line.left = Math.min(line.left, box.left);
    line.top = Math.min(line.top, box.top);
    line.width = right - line.left;
    line.height = bottom - line.top;
  }
  return lines.map((box) => ({
    left: round(box.left),
    top: round(box.top),
    width: round(box.width),
    height: round(box.height),
  }));
};

const area = (box: Box) => box.width * box.height;
const intersection = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

/* True when two highlights mark the same text, or one lies (mostly) within the other. */
export const marksSameText = (a: Highlight, b: Highlight): boolean => {
  if (a.page !== b.page) return false;
  const size = ({ boxes }: Highlight) => boxes.reduce((sum, box) => sum + area(box), 0);
  const smaller = Math.min(size(a), size(b));
  const shared = a.boxes.reduce(
    (sum, box) => sum + b.boxes.reduce((inner, other) => inner + intersection(box, other), 0),
    0,
  );
  return smaller > 0 && shared >= 0.5 * smaller;
};

/*
 * Finds an existing highlight that already covers (almost) the same text, so the same
 * passage is not highlighted twice. Partial overlaps with other passages are allowed.
 */
export const findDuplicate = (highlights: Highlight[], page: number, boxes: Box[]): Highlight | undefined => {
  const total = boxes.reduce((sum, box) => sum + area(box), 0);
  if (!total) return undefined;
  return highlights.find((highlight) => {
    if (highlight.page !== page) return false;
    const own = highlight.boxes.reduce((sum, box) => sum + area(box), 0);
    const shared = boxes.reduce(
      (sum, box) => sum + highlight.boxes.reduce((inner, other) => inner + intersection(box, other), 0),
      0,
    );
    return shared >= 0.8 * total && shared >= 0.8 * own;
  });
};

/*
 * The signed-in Pega operator, read from PCore.getEnvironmentInfo(). Returns null when
 * Pega does not provide an operator ID; the widget then does not allow new comments,
 * because every comment must record who wrote it.
 */
export const getCurrentOperator = (): Operator | null => {
  const environment = PCore.getEnvironmentInfo?.();
  const id = environment?.getOperatorIdentifier?.();
  if (!id) return null;
  return { id, name: environment?.getOperatorName?.() || id };
};

/* Translates a text from localizations.json; {0}, {1}, ... are replaced by the values. */
export type Translate = (text: string, ...values: (string | number)[]) => string;

const format = (text: string, values: (string | number)[]) =>
  values.reduce<string>((result, value, index) => result.split('{' + index + '}').join(String(value)), text);

export const createTranslate =
  (pConnect: typeof PConnect | null): Translate =>
  (text, ...values) => {
    try {
      return format(pConnect?.getLocalizedValue?.(text) || text, values);
    } catch {
      return format(text, values);
    }
  };

export const LocalizationContext = createContext<Translate>(createTranslate(null));
export const useTranslate = () => useContext(LocalizationContext);

/*
 * Line numbers for highlighted text.
 *
 * PDFs have no line numbers, so lines are derived from the positions of the PDF.js text
 * items: items whose baselines are at the same height form one line, and lines are
 * numbered from the top of the page. The calculation uses the page at scale 1 in PDF
 * coordinates, so the numbers do not depend on zoom, window size or which pages are
 * rendered. Text in side-by-side columns at the same height counts as one line.
 */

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

const pageLines = new WeakMap<PDFDocumentProxy, Map<number, Promise<TextLine[]>>>();

/* Text lines of one page, computed once per document. */
export const loadPageLines = (document: PDFDocumentProxy, pageNumber: number): Promise<TextLine[]> => {
  let pages = pageLines.get(document);
  if (!pages) {
    pages = new Map();
    pageLines.set(document, pages);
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

/*
 * Text search in a PDF.
 *
 * The text items of a page are joined into one string, so a phrase is also found when it
 * continues in the next text item or on the next line. Upper and lower case, runs of white
 * space and curly or straight quotes are treated as equal. Every match gets the same kind of
 * page-relative boxes as a text selection, so it can be stored as a highlight.
 *
 * Not found: phrases that continue on the next page, words hyphenated at a line end, and text
 * in scanned images.
 */

export type SearchItem = {
  str?: string;
  dir?: string;
  transform?: Matrix;
  width?: number;
  fontName?: string;
  hasEOL?: boolean;
};
export type SearchViewport = { width: number; height: number; transform: Matrix };
export type SearchMatch = { id: string; page: number; text: string; boxes: Box[] };
export type SearchPage = {
  /* Folded text used for matching. */
  text: string;
  /* For every character of `text`: the original character, its item and its position in the item. */
  source: { raw: string; item: number; offset: number }[];
  items: SearchItem[];
  families: Record<string, string>;
  viewport: SearchViewport;
};

const fold = (character: string) =>
  character.replace(/­/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();

export const normalizeQuery = (query: string) =>
  query.normalize('NFC').split('').map(fold).join('').replace(/\s+/g, ' ').trim();

export const buildSearchPage = (
  items: SearchItem[],
  viewport: SearchViewport,
  families: Record<string, string> = {},
): SearchPage => {
  let text = '';
  const source: SearchPage['source'] = [];
  const append = (raw: string, item: number, offset: number) => {
    const folded = /\s/.test(raw) ? ' ' : fold(raw);
    if (folded === ' ' && (text === '' || text.endsWith(' '))) return;
    // One character can fold to several; only the first one carries the original.
    folded.split('').forEach((character, index) => {
      text += character;
      source.push({ raw: index ? '' : raw, item, offset });
    });
  };
  items.forEach((item, index) => {
    const value = item.str ?? '';
    for (let offset = 0; offset < value.length; offset += 1) append(value[offset], index, offset);
    if (item.hasEOL) append(' ', index, value.length);
  });
  return { text, source, items, families, viewport };
};

let canvasContext: CanvasRenderingContext2D | null | undefined;
const measure = (text: string, family: string) => {
  canvasContext ??= document.createElement('canvas').getContext('2d');
  if (!canvasContext?.measureText) return undefined;
  canvasContext.font = '100px ' + family;
  return canvasContext.measureText(text) as TextMetrics | undefined;
};

/*
 * Part of the item's width before a character. PDF.js does not report positions of single
 * characters, so they are measured with the font that its text layer uses, like a selection.
 */
const advance = (text: string, offset: number, family: string) => {
  if (offset <= 0) return 0;
  if (offset >= text.length) return 1;
  const total = measure(text, family)?.width ?? 0;
  const part = measure(text.slice(0, offset), family)?.width ?? 0;
  return total > 0 && part > 0 ? Math.min(1, part / total) : offset / text.length;
};

const itemBox = (page: SearchPage, item: SearchItem, start: number, end: number): Box | null => {
  const { transform, str = '', width = 0 } = item;
  if (!transform || !width) return null;
  const family = page.families[item.fontName ?? ''] || 'sans-serif';
  // (a, b) points along the text and (c, d) up from the baseline, one font size long.
  const [a, b, c, d, x, y] = transform;
  const along = Math.hypot(a, b) || 1;
  const metrics = measure('x', family);
  const ascent = metrics?.fontBoundingBoxAscent ?? 0;
  const descent = Math.abs(metrics?.fontBoundingBoxDescent ?? 0);
  const above = ascent > 0 ? ascent / (ascent + descent) : 0.8;
  let from = advance(str, start, family);
  let to = advance(str, end, family);
  if (item.dir === 'rtl') [from, to] = [1 - to, 1 - from];
  const [m0, m1, m2, m3, m4, m5] = page.viewport.transform;
  const corners = [from, to].flatMap((part) =>
    [above, above - 1].map((level) => {
      const px = x + (a / along) * part * width + c * level;
      const py = y + (b / along) * part * width + d * level;
      return [m0 * px + m2 * py + m4, m1 * px + m3 * py + m5];
    }),
  );
  const xs = corners.map(([value]) => value / page.viewport.width);
  const ys = corners.map(([, value]) => value / page.viewport.height);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};

/* Every occurrence of the query on one page, in reading order. */
export const findMatches = (page: SearchPage, query: string, pageNumber: number): SearchMatch[] => {
  const wanted = normalizeQuery(query);
  if (!wanted) return [];
  const matches: SearchMatch[] = [];
  for (let at = page.text.indexOf(wanted); at >= 0; at = page.text.indexOf(wanted, at + wanted.length)) {
    const characters = page.source.slice(at, at + wanted.length);
    const ranges = new Map<number, { start: number; end: number }>();
    characters.forEach(({ item, offset }) => {
      ranges.set(item, { start: ranges.get(item)?.start ?? offset, end: offset + 1 });
    });
    const boxes = [...ranges].flatMap(([index, { start, end }]) => {
      const item = page.items[index];
      // The space that stands for a line end is not part of the item.
      const box = start < (item.str ?? '').length ? itemBox(page, item, start, end) : null;
      return box ? [box] : [];
    });
    matches.push({
      id: pageNumber + ':' + at,
      page: pageNumber,
      text: characters
        .map(({ raw }) => raw)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
      boxes: compactBoxes(boxes),
    });
  }
  return matches;
};

const searchPages = new WeakMap<PDFDocumentProxy, Map<number, Promise<SearchPage>>>();

/* Searchable text of one page, read once per document. */
export const loadSearchPage = (pdf: PDFDocumentProxy, pageNumber: number): Promise<SearchPage> => {
  const pages = searchPages.get(pdf) ?? new Map<number, Promise<SearchPage>>();
  searchPages.set(pdf, pages);
  let loaded = pages.get(pageNumber);
  if (!loaded) {
    loaded = pdf.getPage(pageNumber).then(async (page) => {
      const { width, height, transform } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const families = Object.fromEntries(
        Object.entries(content.styles ?? {}).map(([name, style]) => [name, style.fontFamily]),
      );
      return buildSearchPage(content.items as SearchItem[], { width, height, transform }, families);
    });
    loaded.catch(() => pages.delete(pageNumber));
    pages.set(pageNumber, loaded);
  }
  return loaded;
};
