/*
 * Complete flow against an in-memory case that behaves like Pega Infinity: uploads get a
 * temporary ID, linked files are listed under a LINK-ATTACHMENT ID, and the property is
 * written with an eTag.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { PegaExtensionsPdfReview } from './index';
import { readAnnotations, writeAnnotations } from './pdf-annotations';
import type { Highlight } from './review-model';

jest.mock('./pdf-engine', () => ({
  loadDocument: jest.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
        getTextContent: async () => ({ items: [] }),
      }),
    }),
    destroy: jest.fn(),
  })),
  TextLayer: jest.fn(),
}));

const CASE = 'MYORG-WORK C-1';
const rita = { id: 'rita@motorins', name: 'Rita Reviewer' };
const olaf = { id: 'olaf@motorins', name: 'Olaf Other' };
const h1: Highlight = {
  id: 'h1',
  page: 1,
  text: 'Policy holder',
  boxes: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }],
  comments: [],
  createdBy: rita,
  location: { page: 1, startLine: 2, endLine: 2 },
};

type Stored = { ID: string; category: string; name: string; fileName: string; createTime: string; bytes: Uint8Array };

const createCase = (review: unknown, attachments: Stored[]) => {
  const server = {
    property: review ? JSON.stringify(review) : '',
    attachments: [...attachments],
    eTag: 1,
    failUploads: 0,
    linkedCases: [] as string[],
    operator: rita,
    actions: [{ ID: 'pyUpdateCaseDetails' }],
    status: 'New',
  };
  const uploads = new Map<string, Uint8Array>();
  let sequence = 0;
  window.PCore = {
    getConstants: () => ({
      CASE_INFO: { CASE_INFO: 'caseInfo', CASE_INFO_ID: 'caseId', AVAILABLEACTIONS: 'caseInfo.availableActions' },
    }),
    getAttachmentUtils: () => ({
      getCaseAttachments: async () => server.attachments.map((item) => ({ ...item, bytes: undefined })),
      downloadAttachment: async (id: string) => ({ data: server.attachments.find((item) => item.ID === id)?.bytes }),
      uploadAttachment: async (file: File) => {
        if (server.failUploads > 0) {
          server.failUploads -= 1;
          throw new Error('offline');
        }
        sequence += 1;
        const ID = '00000000-0000-4000-8000-' + String(sequence).padStart(12, '0');
        const bytes = await new Promise<Uint8Array>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
          reader.readAsArrayBuffer(file);
        });
        uploads.set(ID, bytes);
        return { ID };
      },
      linkAttachmentsToCase: async (caseId: string, items: { ID: string; category: string; name: string }[]) => {
        server.linkedCases.push(caseId);
        items.forEach((item) =>
          server.attachments.unshift({
            ID: 'LINK-ATTACHMENT ' + caseId + '!' + item.ID.slice(-4),
            category: item.category,
            name: item.name,
            fileName: item.name + '.pdf',
            createTime: new Date().toISOString(),
            bytes: uploads.get(item.ID) as Uint8Array,
          }),
        );
      },
      deleteAttachment: async (id: string) => {
        server.attachments = server.attachments.filter((item) => item.ID !== id);
      },
    }),
    getCaseUtils: () => ({
      getCaseEditLock: async () => ({
        headers: { etag: String(server.eTag) },
        data: { data: { caseInfo: { content: { PdfReviewData: server.property } } } },
      }),
      updateCaseEditFieldsData: async (
        caseId: string,
        changes: Record<string, Record<string, string>>,
        eTag: string,
      ) => {
        if (eTag !== String(server.eTag)) throw Object.assign(new Error('stale'), { response: { status: 409 } });
        server.property = changes[caseId].PdfReviewData;
        server.eTag += 1;
      },
    }),
    getDataApiUtils: () => ({}),
    getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
    getEnvironmentInfo: () => ({
      getKeyMapping: (key: string) => key,
      getOperatorIdentifier: () => server.operator.id,
      getOperatorName: () => server.operator.name,
    }),
  } as unknown as typeof PCore;
  return server;
};

const openCase = (server: ReturnType<typeof createCase>) => {
  const initial = server.property;
  const pConnect = {
    getValue: (key: string) => {
      if (key === 'caseInfo') return { ID: CASE, status: server.status };
      if (key === '.PdfReviewData') return initial;
      if (key === 'caseInfo.availableActions') return server.actions;
      return '';
    },
    getContextName: () => 'test',
    getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
    getActionsApi: () => ({ updateFieldValue: jest.fn() }),
  } as unknown as typeof PConnect;
  const getPConnect = () => pConnect;
  return render(<PegaExtensionsPdfReview getPConnect={getPConnect} />);
};

const addComment = (text: string) => {
  fireEvent.click(screen.getByRole('button', { name: /Show highlight on p\. 1/ }));
  fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
};

const original = async (): Promise<Stored> => {
  const document = await PDFDocument.create();
  document.addPage([600, 800]);
  return {
    ID: 'LINK-ATTACHMENT ' + CASE + '!0000',
    category: 'PDFReview',
    name: 'claim',
    fileName: 'claim.pdf',
    createTime: '2026-01-01T00:00:00Z',
    bytes: await document.save(),
  };
};
const reviewOf = (attachmentId: string, highlights: Highlight[]) => ({
  version: 1,
  attachmentId,
  fileName: 'claim.pdf',
  highlights,
});
const annotatedCopies = (server: ReturnType<typeof createCase>) =>
  server.attachments.filter((item) => item.name.includes('annotated'));
const WAIT = { timeout: 8000 };

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
  // jsdom does not implement scrolling.
  Element.prototype.scrollTo = jest.fn() as unknown as typeof Element.prototype.scrollTo;
});
afterEach(() => jest.restoreAllMocks());

test('saves comments in the PDF on the same case and shows them again after reopening', async () => {
  const pdf = await original();
  const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
  const first = openCase(server);
  addComment('First comment');
  await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
  addComment('Second comment');
  await waitFor(async () => {
    const copies = annotatedCopies(server);
    expect(copies).toHaveLength(1);
    const [inFile] = await readAnnotations(copies[0].bytes);
    expect(inFile.comments.map(({ body }) => body)).toEqual(['First comment', 'Second comment']);
  }, WAIT);

  const [copy] = annotatedCopies(server);
  expect(new Set(server.linkedCases)).toEqual(new Set([CASE]));
  expect(copy.category).toBe('PDFReview');
  expect(JSON.parse(server.property).annotated.attachmentId).toBe(copy.ID);
  // The original PDF stays as it was uploaded.
  expect(server.attachments.find((item) => item.ID === pdf.ID)?.bytes).toBe(pdf.bytes);
  first.unmount();

  // Another operator opens the case: same authors, nothing twice, no new file.
  server.operator = olaf;
  openCase(server);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 2500)));
  expect(screen.getAllByText('First comment')).toHaveLength(1);
  expect(screen.getAllByText('Operator ID: ' + rita.id)).toHaveLength(2);
  expect(screen.queryByText('Operator ID: ' + olaf.id)).not.toBeInTheDocument();
  expect(annotatedCopies(server).map(({ ID }) => ID)).toEqual([copy.ID]);
}, 30000);

test('shows annotations that exist only in the PDF and lets another operator reply', async () => {
  const pdf = await original();
  const author = { id: 'c1', body: 'Stored in the file', createdAt: '2026-01-01T00:00:00.000Z', author: olaf };
  pdf.bytes = await writeAnnotations(pdf.bytes, [{ ...h1, createdBy: olaf, comments: [author] }]);
  const server = createCase(null, [pdf]);
  openCase(server);
  expect(await screen.findByText('Stored in the file', {}, WAIT)).toBeVisible();
  expect(screen.getByText('Operator ID: ' + olaf.id)).toBeVisible();

  addComment('My reply');
  await waitFor(async () => {
    const [copy] = annotatedCopies(server);
    expect(copy).toBeDefined();
    const [inFile] = await readAnnotations(copy.bytes);
    expect(inFile.comments.map((item) => [item.body, item.author?.id])).toEqual([
      ['Stored in the file', olaf.id],
      ['My reply', rita.id],
    ]);
  }, WAIT);
}, 30000);

test('a concurrent comment by another operator also reaches the PDF', async () => {
  const pdf = await original();
  const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
  openCase(server);
  const theirs = { id: 'c9', body: 'Theirs', createdAt: '2026-01-01T00:00:00.000Z', author: olaf };
  server.property = JSON.stringify(reviewOf(pdf.ID, [{ ...h1, comments: [theirs] }]));
  server.eTag += 1;
  addComment('Mine');
  await waitFor(async () => {
    const copies = annotatedCopies(server);
    expect(copies).toHaveLength(1);
    const [inFile] = await readAnnotations(copies[0].bytes);
    expect(inFile.comments.map((item) => [item.body, item.author?.id])).toEqual([
      ['Theirs', olaf.id],
      ['Mine', rita.id],
    ]);
  }, WAIT);
}, 30000);

test('keeps the comment and offers a retry when the PDF cannot be attached', async () => {
  const pdf = await original();
  const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
  server.failUploads = 1;
  openCase(server);
  addComment('Do not lose me');
  fireEvent.click(await screen.findByRole('button', { name: 'Retry updating the PDF' }, WAIT));
  expect(JSON.parse(server.property).highlights[0].comments[0].body).toBe('Do not lose me');
  await waitFor(() => expect(annotatedCopies(server)).toHaveLength(1), WAIT);
  await waitFor(() => expect(screen.queryByText(/could not be updated/)).not.toBeInTheDocument(), WAIT);
}, 30000);

test('saves the PDF when the user leaves the case right after commenting', async () => {
  const pdf = await original();
  const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
  const view = openCase(server);
  addComment('Quick exit');
  await screen.findByText('Updating the annotated PDF…', { selector: '.save-state' }, WAIT);
  view.unmount();
  await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
  const [inFile] = await readAnnotations(annotatedCopies(server)[0].bytes);
  expect(inFile.comments[0].body).toBe('Quick exit');
}, 30000);

test('a closed case shows the annotated PDF read-only and is not changed', async () => {
  const pdf = await original();
  const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
  server.status = 'Resolved-Completed';
  server.actions = [];
  openCase(server);
  expect(await screen.findByText(/closed, but its attached PDF does not contain all/, {}, WAIT)).toBeVisible();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 2000)));
  expect(server.attachments).toHaveLength(1);
}, 30000);
