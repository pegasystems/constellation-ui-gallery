/*
 * Review data model: parsing, validation and change operations.
 *
 * The review is stored as JSON in one case property. Three rules protect that data:
 * 1. Data that cannot be read is never overwritten. parseReview reports it as
 *    'invalid' and the component becomes read-only instead of starting over.
 * 2. Changes are recorded as operations and re-applied to the latest stored copy right
 *    before every save. Operations are idempotent and merge by ID, so retries and
 *    concurrent reviewers do not overwrite each other's highlights and comments.
 * 3. Posted comments and replies are permanent: no operation changes or removes one.
 *    A highlight can be removed only while it has no comments. Its removal is a timestamped
 *    deletion stamp (a "tombstone") and the latest stamp wins, so replaying an older
 *    operation never undoes a newer change. Edit and deletion stamps on comments written by
 *    earlier versions are still read.
 */

export const REVIEW_VERSION = 1;

export type Box = { left: number; top: number; width: number; height: number };
export type Operator = { id: string; name: string };
/* Lines are counted from the top of the page using the PDF's text positions (see text-lines.ts). */
export type TextLocation = { page: number; startLine?: number; endLine?: number };
export type ChangeStamp = { by: Operator; at: string };
export type DeletionState = ChangeStamp & { deleted: boolean };

export type ReviewComment = {
  id: string;
  body: string;
  createdAt: string;
  /* Absent in comments saved before authorship was recorded. */
  author?: Operator;
  location?: TextLocation;
  /* ID of the comment or reply this one answers. Absent in comments on the highlight itself. */
  replyTo?: string;
  /* Read from an annotation that another PDF tool wrote; shown read-only. */
  external?: boolean;
  /* An edit made with an earlier version. The original author is kept in `author`. */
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
  // Older highlights stored one rectangle per text span; show them merged per line.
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

/* The latest annotated copy of the PDF, if one was saved. */
export const getAnnotatedFile = (document: ReviewDocument): AnnotatedFile | null => {
  const value: unknown = document.annotated;
  return isRecord(value) && typeof value.attachmentId === 'string' && value.attachmentId
    ? (value as AnnotatedFile)
    : null;
};

/* Identifies the content of a list of highlights, to tell whether a PDF contains all of it. */
export const fingerprint = (highlights: Highlight[]): string => {
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  const content = JSON.stringify(
    [...highlights]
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
  );
  // cyrb53: a fast 53-bit hash. It only detects changes and is not a security measure.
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
    operator &&
    !highlight.external &&
    highlight.createdBy?.id === operator.id &&
    highlight.comments.length === 0,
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
    if (parent) replies.set(parent.id, [...(replies.get(parent.id) ?? []), comment]);
  });
  const result: ThreadEntry[] = [];
  const listed = new Set<ReviewComment>();
  const add = (comment: ReviewComment, depth: number, parent?: ReviewComment) => {
    if (listed.has(comment)) return;
    listed.add(comment);
    result.push({ comment, depth, parent });
    (replies.get(comment.id) ?? []).forEach((reply) => add(reply, depth + 1, comment));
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
      if (isDeleted(highlight)) throw new ReviewConflictError('The highlight for this comment was removed.');
      return replaceHighlight(document, index, { ...highlight, comments: [...comments, operation.comment] });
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
      if (operation.deleted && !canRemoveHighlight(normalizeHighlight(highlight), operation.by)) {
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
