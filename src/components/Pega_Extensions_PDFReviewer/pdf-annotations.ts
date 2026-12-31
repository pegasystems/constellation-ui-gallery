/* PDF names of annotation entries. cspell:words Annot Annots */
import {
  ParseSpeeds,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  type PDFObject,
  type PDFPage,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import {
  type Box,
  type Highlight,
  isHighlight,
  marksSameText,
  readOperations,
  type ReviewComment,
  type ReviewOperation,
  shareGroupComments,
  type TextLocation,
  threadComments,
  threadId,
} from './utils';

/*
 * Reads and writes review highlights and comments as standard PDF annotations.
 *
 * - A highlight is a /Highlight annotation with /QuadPoints over the selected text.
 * - A comment is the /Contents of that annotation when the creator of the highlight wrote
 *   it first; every other comment is a /Text annotation that replies to it (/IRT). This is
 *   the structure Acrobat uses, so other PDF viewers show the same threads.
 * - PDF viewers show only the /Contents of the highlight while the pointer is on it. As soon as
 *   there is more than that one comment, /Contents therefore lists every comment on the text.
 * - /T holds the operator ID of the original author and /Subj the page and line.
 *
 * Two private keys hold the complete review entries, so IDs, operator names, edits and
 * locations survive a round trip. Annotations without these keys come from other PDF
 * tools: they are shown read-only (`external`) and are never changed.
 *
 * This module loads pdf-lib, so import it on demand.
 */

const HIGHLIGHT_KEY = PDFName.of('PegaReviewHighlight');
const COMMENT_KEY = PDFName.of('PegaReviewComment');
/* In the document catalog: the review this copy belongs to, and changes that could not be saved
 * in the case; see useReviewCopies. */
const CARRIED_KEY = PDFName.of('PegaReviewCarried');
const name = (value: string) => PDFName.of(value);
const COLOR = [1, 0.86, 0.3];
const PRINT = 4;
/* Hidden, Print, NoZoom and NoRotate: what Acrobat uses for replies, which have no icon on the page. */
const REPLY_FLAGS = 30;

type Point = [number, number];

/* Maps between page fractions (top-left origin, as displayed) and PDF page coordinates. */
const pageGeometry = (page: PDFPage) => {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - left;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - bottom;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  return {
    toPdf: (x: number, y: number): Point => {
      if (rotation === 90) return [left + y * width, bottom + x * height];
      if (rotation === 180) return [left + (1 - x) * width, bottom + y * height];
      if (rotation === 270) return [left + (1 - y) * width, bottom + (1 - x) * height];
      return [left + x * width, bottom + (1 - y) * height];
    },
    toDisplay: (x: number, y: number): Point => {
      const u = (x - left) / width;
      const v = (y - bottom) / height;
      if (rotation === 90) return [v, u];
      if (rotation === 180) return [1 - u, v];
      if (rotation === 270) return [1 - v, 1 - u];
      return [u, 1 - v];
    },
  };
};

const readText = (dict: PDFDict, key: PDFName): string => {
  const value = dict.lookup(key);
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '';
};

const readDate = (dict: PDFDict): string => {
  for (const key of ['CreationDate', 'M']) {
    const value = dict.lookup(name(key));
    if (value instanceof PDFString || value instanceof PDFHexString) {
      try {
        return value.decodeDate().toISOString();
      } catch {
        // Not a valid PDF date; the comment is shown without a time.
      }
    }
  }
  return '';
};

const readEntry = (dict: PDFDict, key: PDFName): unknown => {
  const text = readText(dict, key);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const isCommentEntry = (value: unknown): value is ReviewComment =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ReviewComment).id === 'string' &&
  typeof (value as ReviewComment).body === 'string';

const numbers = (dict: PDFDict, key: string): number[] => {
  const array = dict.lookup(name(key));
  if (!(array instanceof PDFArray)) return [];
  return array
    .asArray()
    .map((item) => dict.context.lookup(item))
    .filter((item): item is PDFNumber => item instanceof PDFNumber)
    .map((item) => item.asNumber());
};

type Entry = { object: PDFObject; dict: PDFDict };

const pageAnnotations = (page: PDFPage): Entry[] => {
  const annotations = page.node.Annots();
  if (!annotations) return [];
  return annotations.asArray().flatMap((object) => {
    const dict = page.doc.context.lookup(object);
    return dict instanceof PDFDict ? [{ object, dict }] : [];
  });
};

const isHighlightDict = (dict: PDFDict) => dict.lookup(name('Subtype')) === name('Highlight');

/* A stable ID: the annotation's own name, or its position for tools that write no name. */
const externalId = (dict: PDFDict, pageNumber: number) =>
  readText(dict, name('NM')) ||
  ['pdf', pageNumber, ...numbers(dict, 'Rect').map((value) => Math.round(value * 10))].join('-');

const externalAuthor = (dict: PDFDict) => {
  const author = readText(dict, name('T'));
  return author ? { id: author, name: author } : undefined;
};

const quadBoxes = (dict: PDFDict, page: PDFPage): Box[] => {
  const { toDisplay } = pageGeometry(page);
  const values = numbers(dict, 'QuadPoints');
  const boxes: Box[] = [];
  for (let index = 0; index + 8 <= values.length; index += 8) {
    const points = [0, 2, 4, 6].map((offset) => toDisplay(values[index + offset], values[index + offset + 1]));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    boxes.push({ left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top });
  }
  return boxes;
};

/* The highlight an annotation stands for, and its ID. */
const readHighlight = (dict: PDFDict, page: PDFPage, pageNumber: number): Highlight => {
  const own = readEntry(dict, HIGHLIGHT_KEY);
  // The page the annotation is on is authoritative: pages may have been moved by other tools.
  if (isHighlight(own)) return { ...own, page: pageNumber, comments: [] };
  return {
    id: externalId(dict, pageNumber),
    page: pageNumber,
    text: '',
    boxes: quadBoxes(dict, page),
    comments: [],
    createdBy: externalAuthor(dict),
    createdAt: readDate(dict),
    external: true,
  };
};

const readComment = (dict: PDFDict, pageNumber: number, id: string): ReviewComment | null => {
  const own = readEntry(dict, COMMENT_KEY);
  if (isCommentEntry(own)) return own;
  // The contents of a review highlight only ever repeat its first comment.
  if (dict.has(HIGHLIGHT_KEY)) return null;
  const body = readText(dict, name('Contents'));
  if (!body.trim()) return null;
  return { id, body, createdAt: readDate(dict), author: externalAuthor(dict), external: true };
};

/*
 * Save without object streams: a classic cross-reference table and every object readable.
 * This improves compatibility with readers that cannot inspect compressed object
 * streams. An HTTP 403 alone does not identify a PDF format or scanner problem.
 */
const SAVE_OPTIONS = { useObjectStreams: false, objectsPerTick: 1000 } as const;

const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });

/* All highlights and their comments in the PDF, in page order. */
export const readAnnotations = async (bytes: Uint8Array): Promise<Highlight[]> => {
  const document = await load(bytes);
  return document.getPages().flatMap((page, index) => {
    const pageNumber = index + 1;
    const entries = pageAnnotations(page);
    const highlights = new Map<PDFObject | string, Highlight>();
    entries
      .filter(({ dict }) => isHighlightDict(dict))
      .forEach(({ object, dict }) => {
        const highlight = readHighlight(dict, page, pageNumber);
        const comment = readComment(dict, pageNumber, highlight.id + ':contents');
        if (comment) highlight.comments.push(comment);
        highlights.set(object, highlight);
      });
    // Replies may answer another reply; follow the chain up to the highlight.
    const parents = new Map(entries.map(({ object, dict }) => [object, dict.get(name('IRT'))]));
    const findRoot = (start: PDFObject | undefined) => {
      const visited = new Set<PDFObject>();
      let current = start;
      while (current && !highlights.has(current) && !visited.has(current)) {
        visited.add(current);
        current = parents.get(current);
      }
      return current ? highlights.get(current) : undefined;
    };
    entries.forEach(({ dict }) => {
      const root = isHighlightDict(dict) ? undefined : findRoot(dict.get(name('IRT')));
      const comment = root && readComment(dict, pageNumber, externalId(dict, pageNumber));
      if (comment) root.comments.push(comment);
    });
    return [...highlights.values()];
  });
};

/* `reviewId` is the ID of the original PDF, or empty when the copy does not name one. */
export type Carried = { reviewId: string; operations: ReviewOperation[] };

/* The changes this PDF holds that were not saved in the case. */
export const readCarried = async (bytes: Uint8Array): Promise<Carried> => {
  const document = await load(bytes);
  const value = readEntry(document.catalog, CARRIED_KEY) as Partial<Carried> | null;
  return {
    reviewId: typeof value?.reviewId === 'string' ? value.reviewId : '',
    operations: readOperations(value?.operations, document.getPageCount()),
  };
};

/* Written in English to the PDF, because the file is shared between users of any locale. */
const describeLocation = (location: TextLocation | undefined, page: number) => {
  if (!location?.startLine) return 'Page ' + page + ', line number unavailable';
  const { startLine, endLine = startLine } = location;
  return 'Page ' + page + (endLine === startLine ? ', line ' + startLine : ', lines ' + startLine + '-' + endLine);
};

const pdfDate = (value: string | undefined) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? undefined : PDFString.fromDate(new Date(time));
};

const text = (value: string) => PDFHexString.fromText(value);

/*
 * Every comment on the text of a highlight, one per line: its own thread, then those of other
 * highlights on the same text, because a viewer shows only the topmost of them. `shared` holds
 * all highlights with the comments of their group. Kept short: some viewers show the note in a
 * box of a fixed size.
 */
const describeComments = (highlight: Highlight, shared: Highlight[]): string => {
  const own = shared.find(({ id }) => id === highlight.id) ?? highlight;
  const marks = [own, ...shared.filter((item) => item !== own && marksSameText(item, own))];
  const threads = new Map(marks.map((item) => [threadId(item), item.comments]));
  const author = (comment: ReviewComment) => comment.author?.name ?? 'Unknown reviewer';
  return [...threads.values()]
    .flatMap(threadComments)
    .map(({ comment, parent }) => {
      const answered = parent ? ' (reply to ' + author(parent) + ')' : '';
      return author(comment) + answered + ': ' + comment.body;
    })
    .join('\n');
};

const commentFields = (comment: ReviewComment) => ({
  Contents: text(comment.body),
  M: pdfDate(comment.edited?.at ?? comment.createdAt),
  [COMMENT_KEY.decodeText()]: text(JSON.stringify(comment)),
});

const highlightAppearance = (document: PDFDocument, quads: Point[][], rect: number[]) => {
  const path = quads
    .map(([a, b, c, d]) =>
      [a.join(' ') + ' m', b.join(' ') + ' l', d.join(' ') + ' l', c.join(' ') + ' l', 'h f'].join('\n'),
    )
    .join('\n');
  // Multiply keeps the text under the highlight readable.
  return document.context.register(
    document.context.flateStream('/GS gs\n' + COLOR.join(' ') + ' rg\n' + path, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: rect,
      Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply' } } },
    }),
  );
};

/* pdf-lib also writes objects nothing refers to, so the drawing of a rewritten highlight is deleted. */
const deleteAppearance = (document: PDFDocument, object: PDFObject) => {
  const dict = document.context.lookup(object);
  if (!(dict instanceof PDFDict) || !dict.has(HIGHLIGHT_KEY)) return;
  const appearance = dict.lookup(name('AP'));
  const drawing = appearance instanceof PDFDict ? appearance.get(name('N')) : undefined;
  if (drawing instanceof PDFRef) document.context.delete(drawing);
};

const writeHighlight = (
  document: PDFDocument,
  page: PDFPage,
  ref: PDFRef,
  highlight: Highlight,
  shared: Highlight[],
) => {
  const { toPdf } = pageGeometry(page);
  const quads = highlight.boxes.map(({ left, top, width, height }) => [
    toPdf(left, top),
    toPdf(left + width, top),
    toPdf(left, top + height),
    toPdf(left + width, top + height),
  ]);
  const points = quads.flat();
  const xs = points.length ? points.map(([x]) => x) : [0];
  const ys = points.length ? points.map(([, y]) => y) : [0];
  const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const { comments, ...entry } = highlight;
  const [first] = comments;
  const ownsFirst = Boolean(
    first && !first.external && !first.replyTo && first.author && first.author.id === highlight.createdBy?.id,
  );
  const listed = describeComments(highlight, shared);
  deleteAppearance(document, ref);
  // A single comment by the creator stays as it was written: its author is already in /T.
  const onlyFirst = ownsFirst && listed === (first.author?.name ?? '') + ': ' + first.body;
  document.context.assign(
    ref,
    document.context.obj({
      Type: 'Annot',
      Subtype: 'Highlight',
      P: page.ref,
      Rect: rect,
      QuadPoints: points.flat(),
      C: COLOR,
      F: PRINT,
      NM: text(highlight.id),
      T: text(highlight.createdBy?.id ?? 'Unknown reviewer'),
      Subj: text(describeLocation(highlight.location, highlight.page)),
      CreationDate: pdfDate(highlight.createdAt),
      M: pdfDate(highlight.createdAt),
      [HIGHLIGHT_KEY.decodeText()]: text(JSON.stringify(entry)),
      ...(ownsFirst ? commentFields(first) : {}),
      ...(listed && !onlyFirst ? { Contents: text(listed) } : {}),
      AP: { N: highlightAppearance(document, quads, rect) },
    }),
  );
  return ownsFirst ? first.id : '';
};

const writeReply = (
  document: PDFDocument,
  page: PDFPage,
  parent: PDFObject,
  highlight: Highlight,
  comment: ReviewComment,
) =>
  document.context.register(
    document.context.obj({
      Type: 'Annot',
      Subtype: 'Text',
      P: page.ref,
      Rect: [0, 0, 0, 0],
      F: REPLY_FLAGS,
      IRT: parent,
      RT: 'R',
      NM: text(comment.id),
      T: text(comment.author?.id ?? 'Unknown reviewer'),
      Subj: text(describeLocation(comment.location ?? highlight.location, highlight.page)),
      CreationDate: pdfDate(comment.createdAt),
      ...commentFields(comment),
    }),
  );

/*
 * Returns a copy of the PDF whose review annotations are exactly `highlights`. Writing the
 * same highlights again replaces the previous annotations, so nothing is duplicated.
 * Throws when a highlight lies on a page the PDF does not have, rather than dropping it.
 */
export const writeAnnotations = async (
  bytes: Uint8Array,
  highlights: Highlight[],
  carried?: Carried,
): Promise<Uint8Array> => {
  const document = await load(bytes);
  const pages = document.getPages();
  if (highlights.some(({ page }) => !pages[page - 1])) {
    throw new Error('A highlight is on a page that this PDF does not have.');
  }
  if (carried) document.catalog.set(CARRIED_KEY, text(JSON.stringify(carried)));
  else document.catalog.delete(CARRIED_KEY);
  const shared = shareGroupComments(highlights);
  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    const onPage = highlights.filter((highlight) => highlight.page === pageNumber);
    const entries = pageAnnotations(page);
    if (!onPage.length && !entries.length) return;
    const wanted = new Set(onPage.map(({ id }) => id));
    const targets = new Map<string, PDFObject>();
    // Annotations of comments by ID, so that a reply can point to the comment it answers.
    const commentObjects = new Map<string, PDFObject>();
    const remove = (object: PDFObject) => {
      const annotations = page.node.Annots();
      const position = annotations?.asArray().indexOf(object) ?? -1;
      if (position >= 0) annotations?.remove(position);
      deleteAppearance(document, object);
      if (object instanceof PDFRef) document.context.delete(object);
    };
    entries.forEach(({ object, dict }) => {
      if (isHighlightDict(dict)) {
        const { id } = readHighlight(dict, page, pageNumber);
        const own = dict.has(HIGHLIGHT_KEY);
        // The same object is reused, so replies written by other tools stay attached to it.
        if (!own || (wanted.has(id) && !targets.has(id))) targets.set(id, object);
        else remove(object);
      } else if (dict.has(COMMENT_KEY)) {
        remove(object);
      } else {
        commentObjects.set(externalId(dict, pageNumber), object);
      }
    });
    onPage.forEach((highlight) => {
      let target = targets.get(highlight.id);
      let written = '';
      if (!highlight.external) {
        if (!(target instanceof PDFRef)) {
          target = document.context.nextRef();
          page.node.addAnnot(target as PDFRef);
        }
        written = writeHighlight(document, page, target as PDFRef, highlight, shared);
      }
      if (!target) return;
      const root = target;
      // Parents come before their replies, so the annotation a reply points to already exists.
      threadComments(highlight.comments)
        .filter(({ comment }) => !comment.external && comment.id !== written)
        .forEach(({ comment, parent }) => {
          const answered = (parent && commentObjects.get(parent.id)) ?? root;
          const reply = writeReply(document, page, answered, highlight, comment);
          page.node.addAnnot(reply);
          commentObjects.set(comment.id, reply);
        });
    });
  });
  return document.save(SAVE_OPTIONS);
};
