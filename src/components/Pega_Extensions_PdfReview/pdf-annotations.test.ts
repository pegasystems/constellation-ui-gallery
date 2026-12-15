import { degrees, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { readAnnotations, writeAnnotations } from './pdf-annotations';
import type { Highlight, ReviewComment } from './review-model';

const rita = { id: 'rita@motorins', name: 'Rita Reviewer' };
const olaf = { id: 'olaf@motorins', name: 'Olaf Other' };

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
  expect(parent.text('Contents')).toBeUndefined();
  expect(reply.text('T')).toBe(olaf.id);
});

test('reopening returns every highlight, comment, author and location unchanged', async () => {
  const edited = {
    ...comment('c2', olaf, 'Zeile – 日本 😀\n(second)'),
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
