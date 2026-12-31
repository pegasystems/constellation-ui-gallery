import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PDFDocument } from 'pdf-lib';
import { PegaExtensionsPDFReviewer, type PegaExtensionsPDFReviewerProps } from './index';
import { CASE_ID, connectCase, createCase, type MockCase, sampleReview, type StoredAttachment } from './mock';
import type { PendingSelection } from './hooks';
import { type Carried, readAnnotations, writeAnnotations } from './pdf-annotations';
import { fingerprint, type Highlight, type Operator, type ReviewComment, type ReviewOperation } from './utils';

/* A PDF of pages with the given lines of text. */
const mockDocument = (lines: Record<number, string[]>) => ({
  numPages: Object.keys(lines).length,
  getPage: async (page: number) => ({
    getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
    getAnnotations: async () => [],
    render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    streamTextContent: () => undefined,
    cleanup: () => undefined,
    getTextContent: async () => ({
      styles: {},
      items: lines[page].map((str, line) => ({
        str,
        hasEOL: true,
        width: str.length * 10,
        transform: [10, 0, 0, 10, 60, 700 - line * 20],
      })),
    }),
  }),
});

/* What opening a PDF results in; every group of tests sets it. */
let mockLoad: () => Promise<unknown>;
jest.mock('./pdf-engine', () => ({
  loadDocument: jest.fn(() => ({ promise: mockLoad(), destroy: jest.fn() })),
  AnnotationMode: { ENABLE_STORAGE: 3 },
  TextLayer: jest.fn(() => ({ render: () => Promise.resolve(), cancel: () => undefined })),
}));

/* Selections depend on layout, which jsdom does not have. */
let mockPending: PendingSelection | null = null;
const mockClear = jest.fn(() => {
  mockPending = null;
});
jest.mock('./hooks', () => ({
  ...jest.requireActual('./hooks'),
  useTextSelection: (_ref: unknown, enabled: boolean) => ({
    pending: enabled ? mockPending : null,
    clear: mockClear,
    popoverRef: { current: null },
  }),
}));

afterEach(() => {
  mockPending = null;
});

/* Opens the case in a new browser session, for the operator and assignment of that moment. */
const openCase = (server: MockCase, props: Partial<PegaExtensionsPDFReviewerProps> = {}) =>
  render(<PegaExtensionsPDFReviewer {...props} getPConnect={connectCase(server)} />);

/* The PDF to review, as Pega lists it. */
const originalPdf = async (pages = 1): Promise<StoredAttachment & { bytes: Uint8Array }> => {
  const document = await PDFDocument.create();
  for (let page = 0; page < pages; page += 1) document.addPage([600, 800]);
  return {
    ID: 'LINK-ATTACHMENT ' + CASE_ID + '!0000',
    category: 'PDFReview',
    name: 'claim',
    fileName: 'claim.pdf',
    createTime: '2026-01-01T00:00:00Z',
    bytes: await document.save(),
  };
};

/* Newest first. The copy that was on the case when it was opened and the previous one are kept. */
const annotatedCopies = (server: MockCase) =>
  server.attachments.filter((item) => item.name.includes('annotated')) as (StoredAttachment & { bytes: Uint8Array })[];

/* The parts of the widget that have no role of their own. */
const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector));
const drawnHighlights = () => all('[data-highlight-id]');
const activeHighlights = () => all('[data-highlight-id][data-active="true"]');
const drawnMatches = () => all('[data-match-id]');
const currentMatches = () => all('[data-match-id][data-current="true"]');
const pageElement = (page: number) => document.querySelector<HTMLElement>('[data-page="' + page + '"]')!;
/* Comments in the review panel, in the order they are shown. */
const panelComments = () => all('aside article li p');

describe('widget', () => {
  beforeEach(() => {
    mockLoad = () => Promise.reject(new Error('Invalid test PDF'));
  });

  const saved = JSON.stringify({
    version: 1,
    attachmentId: '',
    fileName: '',
    highlights: [{ id: 'h1', page: 1, text: 'A selected line', boxes: [], comments: [] }],
  });

  const boundReview = JSON.stringify({
    version: 1,
    attachmentId: 'ATTACH-1',
    fileName: 'review.pdf',
    highlights: [{ id: 'h1', page: 1, text: 'A selected line', boxes: [], comments: [] }],
  });

  const operator = { id: 'rita@example.com', name: 'Rita Reviewer' };
  const otherOperator = { id: 'olaf@example.com', name: 'Olaf Other' };

  const basePCore = (
    attachmentUtils: Record<string, unknown> = {},
    caseUtils: Record<string, unknown> = {},
    signedIn: { id?: string; name?: string } = operator,
  ) => {
    window.PCore = {
      getConstants: () => ({
        CASE_INFO: {
          CASE_INFO: 'caseInfo',
          CASE_INFO_ID: 'caseInfo.ID',
          AVAILABLEACTIONS: 'caseInfo.availableActions',
        },
      }),
      getAttachmentUtils: () => ({ getCaseAttachments: async () => [], ...attachmentUtils }),
      getCaseUtils: () => caseUtils,
      getDataApiUtils: () => ({}),
      getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
      getEnvironmentInfo: () => ({
        getKeyMapping: (key: string) => key,
        getOperatorIdentifier: () => signedIn.id,
        getOperatorName: () => signedIn.name,
      }),
    } as unknown as typeof PCore;
  };

  const createPConnect = (stored: string, updateFieldValue = jest.fn(), availableActions?: unknown) =>
    ({
      getValue: (key: string) => {
        if (key === 'caseInfo.ID') return 'CASE-1';
        if (key === '.PdfReviewData') return stored;
        if (key === 'caseInfo.availableActions') return availableActions;
        return '';
      },
      getContextName: () => 'test',
      getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
      getActionsApi: () => ({ updateFieldValue }),
    }) as unknown as typeof PConnect;

  const openThread = (name: RegExp = /p\. 1/) => fireEvent.click(screen.getByRole('button', { name }));

  const addComment = (text: string) => {
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  };

  test('adds multiple comments to the same selected passage and saves case JSON', async () => {
    const updateFieldValue = jest.fn();
    basePCore();
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(saved, updateFieldValue)} />);
    openThread();
    addComment('First comment');
    addComment('Second comment');

    expect(screen.getByText('First comment')).toBeVisible();
    expect(screen.getByText('Second comment')).toBeVisible();
    await waitFor(() => expect(JSON.parse(updateFieldValue.mock.lastCall[1]).highlights[0].comments).toHaveLength(2));
    expect(updateFieldValue.mock.lastCall[0]).toBe('.PdfReviewData');
  });

  test('uploads a PDF as a case attachment and stores its ID in the mapped field', async () => {
    const uploadAttachment = jest.fn().mockResolvedValue({ ID: 'ATTACH-1' });
    const listed: object[] = [];
    const linkAttachmentsToCase = jest.fn(async () => {
      listed.push({ ID: 'ATTACH-1', category: 'PDFReview', fileName: 'review.pdf' });
    });
    const updateFieldValue = jest.fn();
    basePCore({
      uploadAttachment,
      linkAttachmentsToCase,
      getCaseAttachments: async () => [...listed],
      downloadAttachment: jest.fn(),
    });
    const file = new File(['%PDF-1.4'], 'review.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new Uint8Array([37, 80, 68, 70]).buffer,
    });
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect('', updateFieldValue)} />);
    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });

    await waitFor(() => expect(linkAttachmentsToCase).toHaveBeenCalledTimes(1));
    expect(uploadAttachment).toHaveBeenCalled();
    expect(linkAttachmentsToCase).toHaveBeenCalledWith('CASE-1', expect.anything(), 'File', expect.anything());
    await waitFor(() => expect(JSON.parse(updateFieldValue.mock.lastCall[1]).attachmentId).toBe('ATTACH-1'));
  });

  test('says so when Pega does not add the uploaded PDF to the case', async () => {
    const updateFieldValue = jest.fn();
    basePCore({
      uploadAttachment: jest.fn().mockResolvedValue({ ID: 'TEMP-1' }),
      linkAttachmentsToCase: jest.fn().mockResolvedValue(undefined),
      getCaseAttachments: async () => [],
      getAttachmentCategories: jest.fn().mockResolvedValue([]),
      downloadAttachment: jest.fn(),
    });
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const file = new File(['%PDF-1.4'], 'review.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([37]).buffer });
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect('', updateFieldValue)} />);
    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });
    expect(await screen.findByText(/did not add it to the attachments/, {}, { timeout: 6000 })).toBeVisible();
    expect(updateFieldValue).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('TEMP-1'),
      expect.anything(),
    );
  }, 15000);

  test('uses the raw property reference when Pega resolves the configured field to an empty value', () => {
    basePCore();
    const pConnect = {
      getValue: (key: string) => (key === '.PdfReviewData' ? saved : ''),
      getContextName: () => 'test',
      getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
      getActionsApi: () => ({ updateFieldValue: jest.fn() }),
    } as unknown as typeof PConnect;
    render(<PegaExtensionsPDFReviewer annotationsProperty='' getPConnect={() => pConnect} />);
    expect(screen.getByText('A selected line')).toBeVisible();
    expect(screen.queryByText(/Configure an annotations text property/)).not.toBeInTheDocument();
  });

  test('keeps upload available on case Details with the widget editing setting', () => {
    basePCore();
    render(
      <PegaExtensionsPDFReviewer
        annotationsProperty=''
        disableEditing={false}
        getPConnect={() => createPConnect('')}
      />,
    );
    expect(screen.getByLabelText('Upload PDF')).toBeEnabled();
  });

  test('hides editing controls when review editing is disabled', () => {
    basePCore();
    const pConnect = {
      getValue: () => '',
      getContextName: () => 'test',
      getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
    } as unknown as typeof PConnect;
    render(<PegaExtensionsPDFReviewer disableEditing getPConnect={() => pConnect} />);
    expect(screen.queryByLabelText('Upload PDF')).not.toBeInTheDocument();
  });

  test('never overwrites a review that cannot be read', async () => {
    const updateFieldValue = jest.fn();
    const getCaseEditLock = jest.fn();
    basePCore({}, { getCaseEditLock, updateCaseEditFieldsData: jest.fn() });
    const truncated = boundReview.slice(0, 60);
    render(<PegaExtensionsPDFReviewer getPConnect={() => createPConnect(truncated, updateFieldValue)} />);

    expect(screen.getByText(/could not be read/)).toBeVisible();
    expect(screen.getByLabelText('Upload PDF')).toBeDisabled();
    await act(async () => undefined);
    expect(updateFieldValue).not.toHaveBeenCalled();
    expect(getCaseEditLock).not.toHaveBeenCalled();
  });

  test('saves directly to the case and keeps unsaved comments when a save fails', async () => {
    const getCaseEditLock = jest.fn().mockResolvedValue({
      headers: { etag: 'E1' },
      data: { data: { caseInfo: { content: { PdfReviewData: boundReview } } } },
    });
    const updateCaseEditFieldsData = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { response: { status: 500 } }))
      .mockResolvedValue({});
    basePCore(
      {
        getCaseAttachments: async () => [{ ID: 'ATTACH-1', fileName: 'review.pdf' }],
        downloadAttachment: jest.fn(() => new Promise(() => undefined)),
      },
      { getCaseEditLock, updateCaseEditFieldsData },
    );
    render(<PegaExtensionsPDFReviewer getPConnect={() => createPConnect(boundReview)} />);
    openThread();
    addComment('Keep me');

    expect(await screen.findByRole('button', { name: 'Retry saving' })).toBeVisible();
    expect(screen.getByText('Keep me')).toBeVisible();
    expect(screen.getByText(/1 change\(s\) are not saved/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry saving' })).not.toBeInTheDocument());
    const [caseKey, changeSet, eTag] = updateCaseEditFieldsData.mock.lastCall;
    expect(caseKey).toBe('CASE-1');
    expect(eTag).toBe('E1');
    expect(JSON.parse(changeSet['CASE-1'].PdfReviewData).highlights[0].comments[0].body).toBe('Keep me');
  });

  test('does not show a different PDF when the reviewed attachment was removed', async () => {
    const downloadAttachment = jest.fn();
    basePCore({
      getCaseAttachments: async () => [{ ID: 'OTHER', category: 'PDFReview', fileName: 'other.pdf' }],
      downloadAttachment,
    });
    render(<PegaExtensionsPDFReviewer getPConnect={() => createPConnect(boundReview)} />);
    expect(await screen.findByText(/is no longer attached to the case/)).toBeVisible();
    expect(screen.getByText('A selected line')).toBeVisible();
    expect(downloadAttachment).not.toHaveBeenCalled();
  });

  test('asks before replacing the PDF of an existing review and archives the old review', async () => {
    const uploadAttachment = jest.fn().mockResolvedValue({ ID: 'ATTACH-2' });
    const updateFieldValue = jest.fn();
    const listed = [{ ID: 'ATTACH-1', fileName: 'review.pdf' }];
    basePCore({
      getCaseAttachments: async () => [...listed],
      downloadAttachment: jest.fn(() => new Promise(() => undefined)),
      uploadAttachment,
      linkAttachmentsToCase: jest.fn(async () => {
        listed.push({ ID: 'ATTACH-2', fileName: 'second.pdf' });
      }),
    });
    const file = new File(['%PDF-1.4'], 'second.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([37]).buffer });
    render(
      <PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(boundReview, updateFieldValue)} />,
    );

    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });
    expect(screen.getByText(/starts a new review/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(uploadAttachment).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace PDF' }));
    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    const stored = JSON.parse(updateFieldValue.mock.lastCall[1]);
    expect(stored.attachmentId).toBe('ATTACH-2');
    expect(stored.highlights).toEqual([]);
    expect(stored.archive[0].attachmentId).toBe('ATTACH-1');
    expect(stored.archive[0].highlights[0].text).toBe('A selected line');
  });

  test('shows a newly uploaded PDF even before the case attachment list includes it', async () => {
    const { loadDocument } = jest.requireMock('./pdf-engine') as { loadDocument: jest.Mock };
    loadDocument.mockClear();
    const downloadAttachment = jest.fn(() => new Promise(() => undefined));
    // The widget lists the attachments once more only after the upload; until then it has the old list.
    const listed = [{ ID: 'ATTACH-1', fileName: 'review.pdf' }];
    basePCore({
      getCaseAttachments: async () => [...listed],
      downloadAttachment,
      uploadAttachment: jest.fn().mockResolvedValue({ ID: 'ATTACH-2' }),
      linkAttachmentsToCase: jest.fn(async () => {
        listed.push({ ID: 'ATTACH-2', fileName: 'second.pdf' });
      }),
    });
    const file = new File(['%PDF-1.4'], 'second.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([37, 80, 68, 70]).buffer });
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(boundReview)} />);
    await waitFor(() => expect(downloadAttachment).toHaveBeenCalledWith('ATTACH-1', 'test', ''));

    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace PDF' }));

    await waitFor(() => expect(loadDocument).toHaveBeenCalledWith(new Uint8Array([37, 80, 68, 70])));
    expect(screen.queryByText(/is no longer attached to the case/)).not.toBeInTheDocument();
    expect(downloadAttachment).not.toHaveBeenCalledWith('ATTACH-2', expect.anything(), expect.anything());
  });

  const reviewWith = (highlights: unknown[]) =>
    JSON.stringify({ version: 1, attachmentId: 'ATTACH-1', fileName: 'review.pdf', highlights });

  const lastStored = (updateFieldValue: jest.Mock) => JSON.parse(updateFieldValue.mock.lastCall[1]);

  test('records the Pega operator, time and text location with each comment', async () => {
    const updateFieldValue = jest.fn();
    basePCore();
    const located = reviewWith([
      {
        id: 'h1',
        page: 2,
        text: 'Policy holder',
        boxes: [],
        comments: [],
        location: { page: 2, startLine: 12, endLine: 14 },
      },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(located, updateFieldValue)} />);
    openThread(/p\. 2 · lines 12–14/);
    addComment('Check the name');

    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    const [comment] = lastStored(updateFieldValue).highlights[0].comments;
    expect(comment.author).toEqual(operator);
    expect(comment.location).toEqual({ page: 2, startLine: 12, endLine: 14 });
    expect(Number.isNaN(Date.parse(comment.createdAt))).toBe(false);
    expect(screen.getByText('Rita Reviewer')).toBeVisible();
  });

  test('posted comments cannot be edited or deleted, not even by their author', async () => {
    const updateFieldValue = jest.fn();
    basePCore();
    const mine = { id: 'c1', body: 'Original', createdAt: '2026-01-01T10:00:00.000Z', author: operator };
    const stored = reviewWith([
      { id: 'h1', page: 1, text: 'A selected line', boxes: [], createdBy: operator, comments: [mine] },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored, updateFieldValue)} />);
    openThread();
    expect(screen.queryByRole('button', { name: /edit|delete/i })).not.toBeInTheDocument();
    // Removing the highlight would remove the comment too.
    expect(screen.queryByRole('button', { name: 'Remove highlight' })).not.toBeInTheDocument();

    addComment('Another one');
    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    expect(lastStored(updateFieldValue).highlights[0].comments[0]).toEqual(mine);
    expect(screen.queryByRole('button', { name: /Undo/ })).not.toBeInTheDocument();
  });

  test('a reply is linked to the comment it answers and keeps its author and time', async () => {
    const updateFieldValue = jest.fn();
    basePCore();
    const theirs = (id: string, body: string, minute: number) => ({
      id,
      body,
      createdAt: '2026-01-01T10:0' + minute + ':00.000Z',
      author: otherOperator,
    });
    const stored = reviewWith([
      {
        id: 'h1',
        page: 1,
        text: 'A selected line',
        boxes: [],
        comments: [theirs('c1', 'First question', 1), theirs('c2', 'Second question', 2)],
      },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored, updateFieldValue)} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Reply to Olaf Other' })[0]);
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'First answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));

    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    const { comments } = lastStored(updateFieldValue).highlights[0];
    expect(comments[2]).toMatchObject({ body: 'First answer', replyTo: 'c1', author: operator });
    expect(Number.isNaN(Date.parse(comments[2].createdAt))).toBe(false);
    // Shown below the comment it answers, before the later comment.
    expect(Array.from(document.querySelectorAll('aside li p')).map((item) => item.textContent)).toEqual([
      'First question',
      'First answer',
      'Second question',
    ]);
  });

  test('shows the author of every comment, also when it is not known', () => {
    basePCore();
    const stored = reviewWith([
      {
        id: 'h1',
        page: 1,
        text: 'A selected line',
        boxes: [],
        createdBy: otherOperator,
        comments: [
          { id: 'c1', body: 'By someone else', createdAt: '2026-01-01T10:00:00.000Z', author: otherOperator },
          { id: 'c2', body: 'Saved before authors were recorded', createdAt: '2026-01-01T10:00:00.000Z' },
        ],
      },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored)} />);
    expect(screen.getByText('Saved before authors were recorded')).toBeVisible();
    expect(screen.getByText('Unknown reviewer')).toBeVisible();
    // The original author's operator ID is shown, not the ID of the signed-in operator.
    expect(screen.getByText('Operator ID: ' + otherOperator.id)).toBeVisible();
    expect(screen.queryByText('Operator ID: ' + operator.id)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit comment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete comment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove highlight' })).not.toBeInTheDocument();
  });

  test('a removed highlight is kept as a tombstone and can be restored with undo', async () => {
    const updateFieldValue = jest.fn();
    basePCore();
    const stored = reviewWith([
      { id: 'h1', page: 1, text: 'A selected line', boxes: [], createdBy: operator, comments: [] },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored, updateFieldValue)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
    expect(screen.queryByText('A selected line')).not.toBeInTheDocument();
    await waitFor(() => expect(lastStored(updateFieldValue).highlights[0].deletion.deleted).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
    expect(await screen.findByText('A selected line')).toBeVisible();
    await waitFor(() => expect(lastStored(updateFieldValue).highlights[0].deletion.deleted).toBe(false));
  });

  test('keeps an independent draft for each highlight', () => {
    basePCore();
    const stored = reviewWith([
      { id: 'h1', page: 1, text: 'First passage', boxes: [], comments: [] },
      { id: 'h2', page: 2, text: 'Second passage', boxes: [], comments: [] },
    ]);
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored)} />);
    openThread(/p\. 1/);
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: 'Draft one' } });
    openThread(/p\. 2/);
    expect(screen.getByLabelText('Add a comment')).toHaveValue('');
    expect(screen.getByText('Unsent draft')).toBeVisible();
    openThread(/p\. 1/);
    expect(screen.getByLabelText('Add a comment')).toHaveValue('Draft one');
  });

  test('does not allow writing without a Pega operator ID', () => {
    basePCore({}, {}, {});
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(boundReview)} />);
    openThread();
    expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
    expect(screen.getByText(/operator ID is not available/)).toBeVisible();
  });

  test('is read-only when Pega refuses Edit details on the case', async () => {
    basePCore();
    render(
      <PegaExtensionsPDFReviewer getPConnect={() => createPConnect(boundReview, jest.fn(), [{ ID: 'pyApproval' }])} />,
    );
    openThread();
    expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
    expect(await screen.findByText(/Pega did not allow the Edit details action/)).toBeVisible();
    expect(screen.queryByLabelText('Upload PDF')).not.toBeInTheDocument();
  });

  test('allows editing when Edit details is among the available actions', () => {
    basePCore();
    render(
      <PegaExtensionsPDFReviewer
        getPConnect={() => createPConnect(boundReview, jest.fn(), [{ ID: 'pyUpdateCaseDetails' }])}
      />,
    );
    openThread();
    expect(screen.getByLabelText('Add a comment')).toBeVisible();
  });

  test('shows replaced reviews in the review history', () => {
    basePCore();
    const stored = JSON.stringify({
      ...JSON.parse(boundReview),
      archive: [
        {
          attachmentId: 'OLD',
          fileName: 'first-draft.pdf',
          archivedAt: '2026-02-01T09:00:00.000Z',
          highlights: [{ id: 'old', page: 4, text: 'Old passage', boxes: [], comments: [] }],
        },
      ],
    });
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect(stored)} />);
    fireEvent.click(screen.getByText('Review history (1)'));
    expect(screen.getByText('first-draft.pdf')).toBeVisible();
    expect(screen.getByText('Old passage')).toBeVisible();
  });

  describe('a new case without attachments', () => {
    test.each([undefined, null, {}])(
      'getCaseAttachments resolving to %p is an empty list, not an error',
      async (answer) => {
        basePCore({ getCaseAttachments: async () => answer });
        render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect('')} />);
        expect(await screen.findByText('Upload a PDF to start a review.')).toBeVisible();
        expect(screen.queryByText('Could not load the case PDF.')).not.toBeInTheDocument();
        expect(screen.queryByText(/case attachments could not/)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Upload PDF')).toBeEnabled();
      },
    );

    test('a refused list says so, disables Upload, and Try again recovers', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const getCaseAttachments = jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { status: 403 } }))
        .mockResolvedValue(undefined);
      basePCore({ getCaseAttachments });
      render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => createPConnect('')} />);
      expect(await screen.findByText(/Access to the case attachments was denied \(HTTP 403\)/)).toBeVisible();
      expect(screen.queryByText('Could not load the case PDF.')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Upload PDF')).toBeDisabled();
      expect(warn).toHaveBeenCalledWith('[PDFReviewer] The case attachments could not be listed.', expect.anything());
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Upload a PDF to start a review.')).toBeVisible();
      expect(screen.queryByText(/Access to the case attachments was denied/)).not.toBeInTheDocument();
      warn.mockRestore();
    });
  });

  test('an unexpected error stays inside the widget and can be retried', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    basePCore();
    let fail = true;
    const pConnect = createPConnect('');
    const getPConnect = () => {
      if (fail) throw new Error('boom');
      return pConnect;
    };
    // The first render fails before the widget starts: the boundary shows a message instead.
    render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={getPConnect} />);
    expect(screen.getByText(/stopped because of an unexpected error/)).toBeVisible();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByText(/stopped because of an unexpected error/)).not.toBeInTheDocument();
    error.mockRestore();
  });
});

describe('highlighting a selection', () => {
  beforeEach(() => {
    mockLoad = () => new Promise(() => undefined);
  });

  /* Layout-dependent selection reading is replaced by a fixed pending selection. */

  const operator = { id: 'rita@example.com', name: 'Rita Reviewer' };
  const box = { left: 0.1, top: 0.2, width: 0.3, height: 0.02 };
  const stored = (highlights: unknown[] = []) =>
    JSON.stringify({ version: 1, attachmentId: 'ATTACH-1', fileName: 'review.pdf', highlights });

  const setup = (value: string, updateFieldValue = jest.fn()) => {
    window.PCore = {
      getConstants: () => ({
        CASE_INFO: { CASE_INFO: 'caseInfo', CASE_INFO_ID: 'caseInfo.ID', AVAILABLEACTIONS: 'actions' },
      }),
      getAttachmentUtils: () => ({
        getCaseAttachments: async () => [{ ID: 'ATTACH-1', fileName: 'review.pdf', category: 'PDFReview' }],
        downloadAttachment: jest.fn(() => new Promise(() => undefined)),
      }),
      getCaseUtils: () => ({}),
      getDataApiUtils: () => ({}),
      getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
      getEnvironmentInfo: () => ({
        getKeyMapping: (key: string) => key,
        getOperatorIdentifier: () => operator.id,
        getOperatorName: () => operator.name,
      }),
    } as unknown as typeof PCore;
    const pConnect = {
      getValue: (key: string) => (key === 'caseInfo.ID' ? 'CASE-1' : key === '.PdfReviewData' ? value : undefined),
      getContextName: () => 'test',
      getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
      getActionsApi: () => ({ updateFieldValue }),
    } as unknown as typeof PConnect;
    return render(<PegaExtensionsPDFReviewer saveMode='form' getPConnect={() => pConnect} />);
  };

  beforeEach(() => {
    mockPending = { page: 1, text: 'Selected words', boxes: [box], anchor: { top: 10, left: 10 }, viaKeyboard: false };
    mockClear.mockClear();
  });

  test('a selection offers Highlight and Cancel and creates nothing until confirmed', async () => {
    const updateFieldValue = jest.fn();
    setup(stored(), updateFieldValue);
    const highlight = await screen.findByRole('button', { name: 'Highlight' });
    expect(screen.getByRole('toolbar', { name: 'Selected text' })).toBeVisible();
    expect(updateFieldValue).not.toHaveBeenCalled();

    fireEvent.click(highlight);
    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    const [created] = JSON.parse(updateFieldValue.mock.lastCall[1]).highlights;
    expect(created).toMatchObject({ page: 1, text: 'Selected words', boxes: [box], createdBy: operator });
    expect(created.location).toEqual({ page: 1 });
    expect(mockClear).toHaveBeenCalled();
    // The new thread is active and ready for a comment.
    expect(await screen.findByLabelText('Add a comment')).toBeVisible();
  });

  test('Cancel discards the selection without saving', async () => {
    const updateFieldValue = jest.fn();
    setup(stored(), updateFieldValue);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(mockClear).toHaveBeenCalled();
    expect(updateFieldValue).not.toHaveBeenCalled();
  });

  test('selecting an already highlighted passage opens the existing thread instead of duplicating it', async () => {
    const updateFieldValue = jest.fn();
    setup(stored([{ id: 'h1', page: 1, text: 'Selected words', boxes: [box], comments: [] }]), updateFieldValue);
    fireEvent.click(await screen.findByRole('button', { name: 'Highlight' }));
    expect(await screen.findByText('This passage is already highlighted.')).toBeVisible();
    expect(updateFieldValue).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Add a comment')).toBeVisible();
  });

  test('another reviewer can mark the same text; the first mark and its comments stay', async () => {
    const updateFieldValue = jest.fn();
    const olaf = { id: 'olaf@example.com', name: 'Olaf Other' };
    const first = {
      id: 'h1',
      page: 1,
      text: 'Selected words',
      boxes: [box],
      createdBy: olaf,
      comments: [{ id: 'c1', body: 'By Olaf', createdAt: '2026-01-01T10:00:00.000Z', author: olaf }],
    };
    setup(stored([first]), updateFieldValue);
    fireEvent.click(await screen.findByRole('button', { name: 'Highlight' }));
    await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
    const saved = JSON.parse(updateFieldValue.mock.lastCall[1]).highlights;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual(first);
    expect(saved[1]).toMatchObject({ text: 'Selected words', boxes: [box], createdBy: operator, comments: [] });
    expect(screen.queryByText('This passage is already highlighted.')).not.toBeInTheDocument();
  });
});

describe('annotated PDF', () => {
  beforeEach(() => {
    mockLoad = async () => mockDocument({ 1: [] });
  });

  /*
   * Complete flow against an in-memory case that behaves like Pega Infinity: uploads get a
   * temporary ID, linked files are listed under a LINK-ATTACHMENT ID, and the property is
   * written with an eTag.
   */

  const rita = { id: 'rita@example.com', name: 'Rita Reviewer' };
  const olaf = { id: 'olaf@example.com', name: 'Olaf Other' };
  const h1: Highlight = {
    id: 'h1',
    page: 1,
    text: 'Policy holder',
    boxes: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }],
    comments: [],
    createdBy: rita,
    location: { page: 1, startLine: 2, endLine: 2 },
  };

  const addComment = (text: string) => {
    fireEvent.click(screen.getByRole('button', { name: /Show highlight on p\. 1/ }));
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  };

  const reviewOf = (attachmentId: string, highlights: Highlight[]) => ({
    version: 1,
    attachmentId,
    fileName: 'claim.pdf',
    highlights,
  });
  const WAIT = { timeout: 8000 };

  beforeEach(() => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    // jsdom does not implement scrolling.
    Element.prototype.scrollTo = jest.fn() as unknown as typeof Element.prototype.scrollTo;
  });
  afterEach(() => jest.restoreAllMocks());

  test('saves comments in the PDF on the same case and shows them again after reopening', async () => {
    const pdf = await originalPdf();
    const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
    const first = openCase(server);
    addComment('First comment');
    await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
    addComment('Second comment');
    await waitFor(async () => {
      const [inFile] = await readAnnotations(annotatedCopies(server)[0].bytes);
      expect(inFile.comments.map(({ body }) => body)).toEqual(['First comment', 'Second comment']);
    }, WAIT);

    await waitFor(() => expect(annotatedCopies(server)).toHaveLength(2), WAIT);
    const [copy, replaced] = annotatedCopies(server);
    expect(new Set(server.linkedCases)).toEqual(new Set([CASE_ID]));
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
    expect(annotatedCopies(server).map(({ ID }) => ID)).toEqual([copy.ID, replaced.ID]);
  }, 30000);

  test('shows annotations that exist only in the PDF and lets another operator reply', async () => {
    const pdf = await originalPdf();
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
    const pdf = await originalPdf();
    const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
    openCase(server);
    const theirs = { id: 'c9', body: 'Theirs', createdAt: '2026-01-01T00:00:00.000Z', author: olaf };
    server.property = JSON.stringify(reviewOf(pdf.ID, [{ ...h1, comments: [theirs] }]));
    server.eTag += 1;
    addComment('Mine');
    await waitFor(async () => {
      const copies = annotatedCopies(server);
      expect(copies.length).toBeGreaterThan(0);
      const [inFile] = await readAnnotations(copies[0].bytes);
      expect(inFile.comments.map((item) => [item.body, item.author?.id])).toEqual([
        ['Theirs', olaf.id],
        ['Mine', rita.id],
      ]);
    }, WAIT);
  }, 30000);

  test('keeps the comment and offers a retry when the PDF cannot be attached', async () => {
    const pdf = await originalPdf();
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
    const pdf = await originalPdf();
    const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
    const view = openCase(server);
    addComment('Quick exit');
    await screen.findByText('Updating the annotated PDF…', { selector: '[role="status"]' }, WAIT);
    view.unmount();
    await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
    const [inFile] = await readAnnotations(annotatedCopies(server)[0].bytes);
    expect(inFile.comments[0].body).toBe('Quick exit');
  }, 30000);

  test('opening a closed case that Pega does not let anyone edit changes nothing', async () => {
    const pdf = await originalPdf();
    const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
    server.status = 'Resolved-Completed';
    server.actions = [];
    server.refuseEdit = true;
    openCase(server);
    expect(await screen.findByText(/closed, but its attached PDF does not contain all/, {}, WAIT)).toBeVisible();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2000)));
    expect(server.attachments).toHaveLength(1);
  }, 30000);

  test('every copy a reviewer may still see in an older file list can be opened', async () => {
    const pdf = await originalPdf();
    const server = createCase(reviewOf(pdf.ID, [h1]), [pdf]);
    const first = openCase(server);
    addComment('One');
    await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
    first.unmount();
    // The file list as it was when the case was opened the second time.
    const listed = server.attachments.map(({ ID }) => ID);
    const newestOf = async () => (await readAnnotations(annotatedCopies(server)[0].bytes))[0].comments.length;
    openCase(server);
    await screen.findByText('One');
    for (const [index, text] of ['Two', 'Three', 'Four', 'Five'].entries()) {
      addComment(text);
      await waitFor(async () => expect(await newestOf()).toBe(index + 2), WAIT);
      await screen.findByText('All changes saved', {}, WAIT);
    }
    listed.forEach((id) => expect(server.attachments.map(({ ID }) => ID)).toContain(id));
    // The one listed, the previous one and the current one; those in between are gone.
    await waitFor(() => expect(annotatedCopies(server)).toHaveLength(3), WAIT);
  }, 60000);

  test('deletes copies that were replaced more than a day ago, but no other file', async () => {
    const pdf = await originalPdf();
    const copy = (name: string, number: string) => ({ ...pdf, name, fileName: name + '.pdf', ID: 'COPY ' + number });
    const server = createCase(
      {
        ...reviewOf(pdf.ID, [h1]),
        annotated: { attachmentId: 'COPY 2', fingerprint: 'old', at: '2026-01-02T00:00:00.000Z' },
      },
      [
        copy('claim - annotated 2026-01-02 00.00.00', '2'),
        copy('claim - annotated 2026-01-01 00.00.00', '1'),
        copy('other - annotated 2026-01-01 00.00.00', '3'),
        pdf,
      ],
    );
    openCase(server);
    await waitFor(() => expect(server.attachments.map(({ ID }) => ID)).not.toContain('COPY 1'), WAIT);
    const left = server.attachments.map(({ ID }) => ID);
    expect(left).toEqual(expect.arrayContaining([pdf.ID, 'COPY 2', 'COPY 3']));
  }, 30000);

  test('a forbidden recorded copy keeps saved comments without duplicating the attachment', async () => {
    const pdf = await originalPdf();
    const highlights = [
      { ...h1, comments: [{ id: 'c1', body: 'Saved note', createdAt: '2026-01-01T00:00:00Z', author: olaf }] },
    ];
    const annotated = { attachmentId: 'DENIED', fingerprint: fingerprint(highlights), at: '2026-01-02T00:00:00.000Z' };
    const server = createCase({ ...reviewOf(pdf.ID, highlights), annotated }, [
      pdf,
      { ...pdf, ID: 'DENIED', name: 'claim - annotated 2026-01-02 00-00-00' },
    ]);
    const utils = PCore.getAttachmentUtils();
    const download = utils.downloadAttachment;
    PCore.getAttachmentUtils = () =>
      ({
        ...utils,
        downloadAttachment: async (...args: Parameters<typeof download>) => {
          if (args[0] === 'DENIED') throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
          return download(...args);
        },
      }) as typeof utils;
    openCase(server);
    expect(await screen.findByText(/Access to an annotated PDF was denied/, {}, WAIT)).toBeVisible();
    await waitFor(() => expect(server.downloads).toEqual([pdf.ID]), WAIT);
    expect(screen.getByText('Saved note')).toBeVisible();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2200)));
    expect(server.linkedCases).toHaveLength(0);
  }, 15000);

  test('an annotated copy that cannot be downloaded does not block the review', async () => {
    const pdf = await originalPdf();
    const server = createCase(
      {
        ...reviewOf(pdf.ID, [h1]),
        annotated: { attachmentId: 'GONE', fingerprint: 'x', at: '2026-01-02T00:00:00.000Z' },
      },
      [pdf],
    );
    const list = PCore.getAttachmentUtils().getCaseAttachments;
    const gone = {
      ID: 'GONE',
      category: 'PDFReview',
      name: 'claim - annotated 2026-01-02 00.00.00',
      fileName: 'x.pdf',
    };
    const utils = {
      ...PCore.getAttachmentUtils(),
      getCaseAttachments: async () => [gone, ...((await list('', '')) as any)],
    };
    PCore.getAttachmentUtils = () => utils as any;
    openCase(server);
    await waitFor(() => expect(server.downloads).toContain(pdf.ID), WAIT);
    await waitFor(() => expect(screen.queryByText('Could not load the case PDF.')).not.toBeInTheDocument(), WAIT);
    addComment('Still works');
    await waitFor(() => expect(JSON.parse(server.property).highlights[0].comments).toHaveLength(1), WAIT);
  }, 30000);
});

describe('data safety', () => {
  beforeEach(() => {
    mockLoad = async () => mockDocument({ 1: [] });
  });

  /* Situations in which a comment could get lost, hidden or mixed up. */

  const WAIT = { timeout: 8000 };
  const reviewer1 = { id: 'reviewer1@example.com', name: 'Reviewer One' };
  const ORIGINAL = 'LINK-ATTACHMENT ' + CASE_ID + '!0000';
  const highlight = (id = 'h1'): Highlight => ({
    id,
    page: 1,
    text: 'The claim',
    boxes: [{ left: 0.1, top: 0.1, width: 0.3, height: 0.02 }],
    comments: [],
    createdBy: reviewer1,
    createdAt: '2026-05-01T08:00:00Z',
  });
  const addComment = (body: string, attachmentId = ORIGINAL): ReviewOperation => ({
    type: 'addComment',
    attachmentId,
    highlightId: 'h1',
    comment: { id: 'c-' + body, body, author: reviewer1, createdAt: '2026-05-01T09:00:00Z' },
  });
  const copy = async (
    id: string,
    time: string,
    operations: ReviewOperation[],
    reviewId = ORIGINAL,
  ): Promise<StoredAttachment> => {
    const { bytes } = await originalPdf();
    const name = 'claim - annotated ' + time;
    return {
      ID: 'LINK-ATTACHMENT ' + CASE_ID + '!' + id,
      category: 'PDFReview',
      name,
      fileName: name + '.pdf',
      createTime: '2026-05-02T00:00:00Z',
      bytes: await writeAnnotations(bytes, [highlight()], { reviewId, operations } as Carried),
    };
  };
  const newCase = async (review: object = {}, copies: StoredAttachment[] = []) =>
    createCase({ version: 1, attachmentId: ORIGINAL, fileName: 'claim.pdf', highlights: [highlight()], ...review }, [
      ...copies,
      await originalPdf(),
    ]);
  type Server = Awaited<ReturnType<typeof newCase>>;
  const write = async (body: string) => {
    fireEvent.click(await screen.findByRole('button', { name: /Show highlight/ }, WAIT));
    fireEvent.change(await screen.findByLabelText('Add a comment', {}, WAIT), { target: { value: body } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  };
  const stored = (server: Server): string[] =>
    JSON.parse(server.property).highlights.flatMap((item: Highlight) => item.comments.map(({ body }) => body));
  const close = (server: Server) => {
    server.status = 'Resolved-Completed';
    server.actions = [];
    server.assignments = [];
  };

  beforeEach(() => {
    delete (window as any).IntersectionObserver;
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    Element.prototype.scrollTo = jest.fn() as unknown as typeof Element.prototype.scrollTo;
  });
  afterEach(async () => {
    // The widget finishes its saves after it is closed; they must not reach the case of the next test.
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    jest.restoreAllMocks();
  });

  test.each([
    ['names its own PDF', 'OLD'],
    ['does not name its original', ''],
  ])(
    'a copy of a replaced PDF with the same name is ignored: it %s',
    async (_label, reviewId) => {
      const old = await copy('0009', '2026-05-01 10-00-00', [addComment('On the old PDF')], reviewId);
      const server = await newCase(
        {
          archive: [{ attachmentId: 'OLD', fileName: 'claim.pdf', archivedAt: '2026-05-01T12:00:00Z', highlights: [] }],
        },
        [old],
      );
      openCase(server);
      await waitFor(() => expect(drawnHighlights()).toHaveLength(1), WAIT);
      expect(screen.queryByText('On the old PDF')).not.toBeInTheDocument();
    },
    30000,
  );

  test('two copies made in the same second are both read', async () => {
    const time = '2026-05-01 10-00-00';
    const server = await newCase({}, [
      await copy('0008', time, [addComment('First')]),
      await copy('0009', time, [addComment('Second')]),
    ]);
    openCase(server);
    expect(await screen.findByText('First', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Second')).toBeVisible();
  }, 30000);

  test('a comment someone saved only in a PDF meanwhile is taken over by the next save in the case', async () => {
    const server = await newCase();
    openCase(server);
    await screen.findByRole('button', { name: /Show highlight/ }, WAIT);
    server.attachments.unshift(await copy('0009', '2026-05-01 10-00-00', [addComment('Only in a PDF')]));
    await write('Saved in the case');
    await waitFor(() => expect(stored(server).sort()).toEqual(['Only in a PDF', 'Saved in the case']), WAIT);
    expect(await screen.findByText('Only in a PDF')).toBeVisible();
  }, 30000);

  test('an old copy is deleted only when the review has all of its comments', async () => {
    const recorded = { attachmentId: 'GONE', fingerprint: 'x', at: '2026-05-03T00:00:00Z' };
    const server = await newCase({ annotated: recorded }, [
      await copy('0008', '2026-05-01 10-00-00', []),
      await copy('0009', '2026-05-01 11-00-00', [addComment('Never taken over')]),
    ]);
    openCase(server);
    await write('New');
    await waitFor(() => expect(stored(server)).toContain('New'), WAIT);
    await waitFor(() => expect(server.attachments.map(({ ID }) => ID.slice(-4))).not.toContain('0008'), WAIT);
    expect(await screen.findByText('Never taken over', {}, WAIT)).toBeVisible();
    expect(server.attachments.map(({ ID }) => ID.slice(-4))).toContain('0009');
  }, 40000);

  test('a copy that cannot be read is reported', async () => {
    const broken = { ...(await copy('0009', '2026-05-01 10-00-00', [])), bytes: new Uint8Array([1, 2, 3]) };
    openCase(await newCase({}, [broken]));
    expect(await screen.findByText(/some comments may be missing/, {}, WAIT)).toBeVisible();
  }, 30000);

  test('a temporary server error on an open case is reported and does not move the review to a file', async () => {
    const server = await newCase();
    server.assignments = [{ canPerform: 'true', assigneeInfo: { ID: server.operator.id } }];
    server.saveErrors = Array.from({ length: 9 }, () =>
      Object.assign(new Error('busy'), { response: { status: 500 } }),
    );
    openCase(server);
    await write('Try again');
    const retry = await screen.findByRole('button', { name: 'Retry saving' }, WAIT);
    expect(stored(server)).toEqual([]);
    expect(screen.queryByText(/saved in the annotated PDF/)).not.toBeInTheDocument();
    server.saveErrors = [];
    fireEvent.click(retry);
    await waitFor(() => expect(stored(server)).toEqual(['Try again']), WAIT);
  }, 30000);

  test('a lost connection is retried without the user', async () => {
    const server = await newCase();
    server.saveErrors = Array.from({ length: 9 }, () => new Error('offline'));
    openCase(server);
    await write('Offline');
    await screen.findByRole('button', { name: 'Retry saving' }, WAIT);
    server.saveErrors = [];
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(stored(server)).toEqual(['Offline']), WAIT);
  }, 30000);

  test('a refusal is recognized when Pega reports the status on the error itself', async () => {
    const server = await newCase();
    close(server);
    server.actions = [{ ID: 'pyUpdateCaseDetails' }];
    server.saveErrors = Array.from({ length: 9 }, () => Object.assign(new Error('refused'), { status: 403 }));
    openCase(server);
    await write('In the file');
    await screen.findByText('All changes saved', {}, WAIT);
    expect(stored(server)).toEqual([]);
    expect(annotatedCopies(server)).toHaveLength(1);
    expect(screen.getByText(/saved in the annotated PDF/)).toBeVisible();
  }, 30000);

  test('copies are found when Pega changes the spelling of the category and the name', async () => {
    const server = await newCase();
    close(server);
    server.refuseEdit = true;
    server.listAs = (item) => ({
      ...item,
      category: ' pdfreview',
      name: item.name.replace(/[ -]+/g, '_'),
      fileName: item.fileName.replace(/[ -]+/g, '_').replace(/(\d{4})_(\d\d)_(\d\d)/, '$1-$2-$3'),
    });
    const first = openCase(server);
    await write('Found again');
    await screen.findByText('All changes saved', {}, WAIT);
    first.unmount();
    openCase(server);
    expect(await screen.findByText('Found again', {}, WAIT)).toBeVisible();
  }, 30000);

  test('a PDF that cannot be replaced on a closed case does not stop later comments', async () => {
    const server = await newCase();
    close(server);
    server.actions = [{ ID: 'pyUpdateCaseDetails' }];
    server.refuseSave = true;
    openCase(server);
    await waitFor(() => expect(drawnHighlights()).toHaveLength(1), WAIT);
    const file = new File([(await originalPdf()).bytes as BlobPart], 'other.pdf', { type: 'application/pdf' });
    file.arrayBuffer = async () => (await originalPdf()).bytes.slice().buffer as ArrayBuffer;
    fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace PDF' }));
    expect(await screen.findByText(/cannot be replaced/, {}, WAIT)).toBeVisible();
    await write('Still possible');
    await waitFor(() => expect(annotatedCopies(server)).toHaveLength(1), WAIT);
  }, 40000);

  test('a comment that no longer fits the review is shown, so that it can be copied', async () => {
    const server = await newCase();
    openCase(server);
    await screen.findByRole('button', { name: /Show highlight/ }, WAIT);
    // Meanwhile someone else replaced the PDF.
    server.property = JSON.stringify({ version: 1, attachmentId: 'NEW', fileName: 'new.pdf', highlights: [] });
    await write('A long explanation');
    expect(await screen.findByText(/Copy it if you need it: A long explanation/, {}, WAIT)).toBeVisible();
    expect(screen.queryByText('All changes saved')).not.toBeInTheDocument();
  }, 30000);

  test('when Pega shows another case in the same place, nothing is carried over', async () => {
    const server = await newCase({ highlights: [{ ...highlight(), text: 'Text of the first case' }] });
    const view = openCase(server);
    expect(await screen.findByText('Text of the first case', {}, WAIT)).toBeVisible();
    const other = await newCase({ highlights: [{ ...highlight(), text: 'Text of the second case' }] });
    view.rerender(<PegaExtensionsPDFReviewer getPConnect={connectCase(other, { caseId: 'ORG-WORK C-2' })} />);
    expect(await screen.findByText('Text of the second case', {}, WAIT)).toBeVisible();
    expect(screen.queryByText('Text of the first case')).not.toBeInTheDocument();
  }, 30000);

  test('a typed comment is reported until it is added', async () => {
    const server = await newCase();
    render(<PegaExtensionsPDFReviewer getPConnect={connectCase(server)} />);
    fireEvent.click(await screen.findByRole('button', { name: /Show highlight/ }, WAIT));
    fireEvent.change(await screen.findByLabelText('Add a comment', {}, WAIT), { target: { value: 'Half a thought' } });
    expect(await screen.findByText('You have a comment that is not added yet', {}, WAIT)).toBeVisible();
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  }, 30000);
});

describe('Launchpad', () => {
  beforeEach(() => {
    mockLoad = () => new Promise(() => undefined);
  });

  const attachment: StoredAttachment = {
    ID: sampleReview.attachmentId,
    category: 'PDFReview',
    name: 'SamplePDF',
    fileName: 'SamplePDF.pdf',
    createTime: '2026-01-01T00:00:00Z',
    bytes: Uint8Array.from('%PDF-1.7', (character) => character.charCodeAt(0)),
  };

  test('finds the review property and the Edit details action under the names of the environment', async () => {
    const server = createCase(sampleReview, [attachment], {
      property: 'ReviewData_mapped',
      mapping: { ReviewData: 'ReviewData_mapped', pyUpdateCaseDetails: 'UpdateCaseDetails' },
    });
    expect(server.actions).toEqual([{ ID: 'UpdateCaseDetails' }]);
    render(<PegaExtensionsPDFReviewer getPConnect={connectCase(server, { configured: 'ReviewData' })} />);

    fireEvent.click(await screen.findByRole('button', { name: /Show highlight on p\. 1/ }));
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: 'Saved on Launchpad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));

    await waitFor(() => expect(server.property).toContain('Saved on Launchpad'));
    expect(await screen.findByText('All changes saved')).toBeVisible();
  });
});

describe('sequential review', () => {
  beforeEach(() => {
    mockLoad = async () => mockDocument(mockLines);
  });

  /*
   * Sequential review of one case by three reviewers. Every reviewer opens the case in a new
   * session, so everything they see was read from the case again.
   */

  /* Two pages with the word "claim" three times on page 1 and twice on page 2. */
  const mockLines: Record<number, string[]> = {
    1: ['The claim was filed', 'Claim number and CLAIM date'],
    2: ['This claim is open', 'No other claim'],
  };

  /* Selections depend on layout, which jsdom does not have. */

  const reviewer1 = { id: 'reviewer1@example.com', name: 'Reviewer One' };
  const reviewer2 = { id: 'reviewer2@example.com', name: 'Reviewer Two' };
  const reviewer3 = { id: 'reviewer3@example.com', name: 'Reviewer Three' };
  const passage = { left: 0.1, top: 0.1, width: 0.3, height: 0.02 };
  const WAIT = { timeout: 8000 };
  const highlightsOf = (server: MockCase): Highlight[] => JSON.parse(server.property).highlights;
  const commentsOf = (server: MockCase): ReviewComment[] => highlightsOf(server).flatMap(({ comments }) => comments);
  const route = (server: MockCase, assignee: Operator | null) => {
    server.assignments = assignee
      ? [
          {
            get canPerform() {
              return String(server.operator.id === assignee.id);
            },
            assigneeInfo: { ID: assignee.id, name: assignee.name, type: 'worklist' },
          },
        ]
      : [];
    server.eTag += 1;
  };
  const open = (server: MockCase, operator: Operator) => {
    server.operator = operator;
    return openCase(server, { restrictToAssignee: true });
  };
  const highlightSelection = async () => {
    const button = await screen.findByRole('button', { name: 'Highlight' }, WAIT);
    fireEvent.click(button);
    await screen.findByLabelText('Add a comment', {}, WAIT);
  };
  const comment = async (server: MockCase, body: string) => {
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: body } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
    await waitFor(() => expect(commentsOf(server).map((item) => item.body)).toContain(body), WAIT);
  };
  const reply = async (server: MockCase, to: string, body: string) => {
    const item = screen.getByText(to, { selector: 'aside li p' }).closest('li') as HTMLElement;
    fireEvent.click(item.querySelector('button') as HTMLButtonElement);
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: body } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() => expect(commentsOf(server).map((entry) => entry.body)).toContain(body), WAIT);
  };
  const panelTexts = () => panelComments().map((item) => item.textContent);
  const select = () => {
    mockPending = { page: 1, text: 'The claim', boxes: [passage], anchor: { top: 0, left: 0 }, viaKeyboard: false };
  };
  const searchFor = async (text: string) => {
    const toggle = await screen.findByRole('button', { name: 'Search in PDF' }, WAIT);
    await waitFor(() => expect(toggle).toBeEnabled(), WAIT);
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Word or phrase'), { target: { value: text } });
  };
  const fileIsCurrent = (server: MockCase, marks: number, comments: number) =>
    waitFor(async () => {
      const copies = annotatedCopies(server);
      expect(copies.length).toBeGreaterThan(0);
      const inFile = await readAnnotations(copies[0].bytes);
      expect(inFile).toHaveLength(marks);
      expect(inFile.flatMap((item) => item.comments)).toHaveLength(comments);
    }, WAIT);

  const newCase = async () => {
    const pdf = await originalPdf(2);
    const server = createCase({ version: 1, attachmentId: pdf.ID, fileName: 'claim.pdf', highlights: [] }, [pdf]);
    route(server, reviewer1);
    return { pdf, server };
  };

  let scrollTo: jest.Mock;
  beforeEach(() => {
    mockPending = null;
    // Without it the viewer treats every page as visible.
    delete (window as any).IntersectionObserver;
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    scrollTo = jest.fn();
    Element.prototype.scrollTo = scrollTo as unknown as typeof Element.prototype.scrollTo;
  });
  afterEach(() => jest.restoreAllMocks());

  test('Reviewer 1 to Reviewer 2 to Reviewer 3: everyone sees, adds and answers, and nothing posted changes', async () => {
    const { pdf, server } = await newCase();

    select();
    const first = open(server, reviewer1);
    await highlightSelection();
    await comment(server, 'Reviewer 1 comment');
    await fileIsCurrent(server, 1, 1);
    first.unmount();
    const afterMd1 = highlightsOf(server);
    route(server, reviewer2);

    // Reviewer 2 marks the same text and answers Reviewer 1.
    select();
    const second = open(server, reviewer2);
    expect(await screen.findByText('Reviewer 1 comment')).toBeVisible();
    await highlightSelection();
    await comment(server, 'Reviewer 2 comment on the same text');
    await reply(server, 'Reviewer 1 comment', 'Reviewer 2 reply');
    await fileIsCurrent(server, 2, 3);
    second.unmount();
    const afterMd2 = highlightsOf(server);
    expect(afterMd2).toHaveLength(2);
    expect(afterMd2[0].comments[0]).toEqual(afterMd1[0].comments[0]);
    expect(afterMd2[1]).toMatchObject({ text: 'The claim', boxes: [passage], createdBy: reviewer2 });
    route(server, reviewer3);

    // Reviewer 3 also marks it and answers a reply.
    select();
    const third = open(server, reviewer3);
    expect(await screen.findByText('Reviewer 2 reply')).toBeVisible();
    await highlightSelection();
    await comment(server, 'Reviewer 3 comment on the same text');
    await reply(server, 'Reviewer 2 reply', 'Reviewer 3 reply to the reply');
    await fileIsCurrent(server, 3, 5);
    third.unmount();
    route(server, reviewer3);

    // Reopened by the first reviewer while someone else has the step: complete, in order, read-only.
    open(server, reviewer1);
    expect(await screen.findByText(/not assigned to you/)).toBeVisible();
    expect(panelTexts()).toEqual([
      'Reviewer 1 comment',
      'Reviewer 2 reply',
      'Reviewer 3 reply to the reply',
      'Reviewer 2 comment on the same text',
      'Reviewer 3 comment on the same text',
    ]);
    const review = JSON.parse(server.property);
    const all = commentsOf(server);
    const byBody = new Map(all.map((item) => [item.body, item]));
    expect(review.attachmentId).toBe(pdf.ID);
    expect(all.map(({ author }) => author)).toEqual([reviewer1, reviewer2, reviewer3, reviewer2, reviewer3]);
    all.forEach(({ createdAt }) => expect(Number.isNaN(Date.parse(createdAt))).toBe(false));
    expect(byBody.get('Reviewer 2 reply')?.replyTo).toBe(byBody.get('Reviewer 1 comment')?.id);
    expect(byBody.get('Reviewer 3 reply to the reply')?.replyTo).toBe(byBody.get('Reviewer 2 reply')?.id);
    afterMd2
      .flatMap(({ comments }) => comments)
      .forEach((posted) => expect(all.find(({ id }) => id === posted.id)).toEqual(posted));
    expect(screen.queryByRole('button', { name: /edit|delete|^reply/i })).not.toBeInTheDocument();
  }, 60000);

  test.each([
    ['stays on the case', false, 'New'],
    ['leaves the case', true, 'New'],
    ['closes the case with this step', false, 'Resolved-Completed'],
  ])(
    'the annotated PDF is completed when the reviewer submits right after a comment and %s',
    async (_label, leaves, status) => {
      const { server } = await newCase();
      const view = open(server, reviewer1);
      await searchFor('claim');
      await screen.findByText('Match 1 of 5');
      fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
      await screen.findByLabelText('Add a comment', {}, WAIT);
      await comment(server, 'Last word');
      expect(annotatedCopies(server)).toHaveLength(0);
      // The step is submitted before the copy exists.
      route(server, status === 'New' ? reviewer3 : null);
      server.status = status;
      if (status !== 'New') server.actions = [];
      fireEvent.click(screen.getByRole('button', { name: 'Search in PDF' }));
      if (status === 'New') expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
      if (leaves) view.unmount();
      await fileIsCurrent(server, 5, 1);
      await waitFor(
        () => expect(JSON.parse(server.property).annotated?.attachmentId).toBe(annotatedCopies(server)[0].ID),
        WAIT,
      );
      view.unmount();

      open(server, reviewer2);
      await waitFor(() => expect(drawnHighlights()).toHaveLength(5), WAIT);
      expect(screen.getByText('Last word')).toBeVisible();
    },
    40000,
  );

  test('a missing annotated PDF is created when someone else opens the case, without letting them write', async () => {
    const { server } = await newCase();
    const review = JSON.parse(server.property);
    review.highlights = [
      { id: 'h1', page: 1, text: 'The claim', boxes: [passage], comments: [], createdBy: reviewer1 },
    ];
    server.property = JSON.stringify(review);
    route(server, reviewer3);
    select();
    open(server, reviewer2);
    await fileIsCurrent(server, 1, 0);
    expect(screen.queryByRole('button', { name: 'Highlight' })).not.toBeInTheDocument();
    expect(highlightsOf(server)).toEqual(review.highlights);
  }, 30000);

  test.each([
    ['lists Edit details', true, 'Resolved-Completed'],
    ['does not list Edit details, but Pega accepts it', false, 'Resolved-Completed'],
    ['has a closing status of its own', false, 'Closed'],
  ])(
    'everyone can highlight and comment after the case was closed: the case %s',
    async (_label, listed, status) => {
      const { server } = await newCase();
      select();
      const first = open(server, reviewer1);
      await highlightSelection();
      await comment(server, 'Before closing');
      await fileIsCurrent(server, 1, 1);
      first.unmount();
      route(server, null);
      server.status = status;
      if (!listed) server.actions = [];

      for (const [index, reviewer] of [reviewer2, reviewer3].entries()) {
        select();
        const view = open(server, reviewer);
        expect(await screen.findByText('Before closing', {}, WAIT)).toBeVisible();
        await highlightSelection();
        await comment(server, 'After closing by ' + reviewer.name);
        await fileIsCurrent(server, index + 2, index + 2);
        view.unmount();
      }
      expect(highlightsOf(server).map(({ createdBy }) => createdBy)).toEqual([reviewer1, reviewer2, reviewer3]);
    },
    60000,
  );

  test('a manager who gets the case after Reviewer 1 closed their step can comment, and so can Reviewer 1 without the setting', async () => {
    const { server } = await newCase();
    select();
    const first = open(server, reviewer1);
    await highlightSelection();
    await comment(server, 'From Reviewer 1');
    await fileIsCurrent(server, 1, 1);
    first.unmount();
    route(server, reviewer2);
    server.status = 'Closed';
    server.actions = [];

    select();
    const second = open(server, reviewer2);
    await highlightSelection();
    await comment(server, 'From the manager');
    await fileIsCurrent(server, 2, 2);
    second.unmount();

    server.operator = reviewer1;
    select();
    openCase(server);
    fireEvent.click(await screen.findByRole('button', { name: 'Reply to Reviewer Two' }, WAIT));
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'Reviewer 1 again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() => expect(commentsOf(server).map(({ body }) => body)).toContain('Reviewer 1 again'), WAIT);
  }, 60000);

  /* Pega refuses to change the details of the closed case, but accepts attachments. */
  const closeCase = (server: MockCase, how: 'action' | 'save') => {
    route(server, null);
    server.status = 'Resolved-Completed';
    if (how === 'action') {
      server.actions = [];
      server.refuseEdit = true;
    } else server.refuseSave = true;
  };
  const commentInFile = (body: string) => {
    fireEvent.change(screen.getByLabelText('Add a comment'), { target: { value: body } });
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  };
  const bodiesInFile = async (server: MockCase) =>
    (await readAnnotations(annotatedCopies(server)[0].bytes)).flatMap(({ comments }) =>
      comments.map(({ body }) => body),
    );

  test.each([['action'], ['save']] as const)(
    'after closing, everyone can still add comments when Pega refuses the %s: they are kept in the annotated PDF',
    async (how) => {
      const { server } = await newCase();
      select();
      const first = open(server, reviewer1);
      await highlightSelection();
      await comment(server, 'Before closing');
      await fileIsCurrent(server, 1, 1);
      await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
      first.unmount();
      closeCase(server, how);
      const { property } = server;

      // The manager highlights and comments.
      select();
      const second = open(server, reviewer2);
      expect(await screen.findByText('Before closing', {}, WAIT)).toBeVisible();
      await highlightSelection();
      commentInFile('Manager after closing');
      await waitFor(async () => expect(await bodiesInFile(server)).toContain('Manager after closing'), WAIT);
      await screen.findByText('All changes saved', {}, WAIT);
      second.unmount();

      // The next one sees that, answers it, and so does the first reviewer.
      for (const [reviewer, to, body] of [
        [reviewer3, 'Manager after closing', 'Reviewer 3 answers'],
        [reviewer1, 'Reviewer 3 answers', 'Reviewer 1 answers'],
      ] as const) {
        const view = open(server, reviewer);
        const item = await screen.findByText(to, { selector: 'aside li p' }, WAIT);
        fireEvent.click(item.closest('li')?.querySelector('button') as HTMLButtonElement);
        fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: body } });
        fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
        await waitFor(async () => expect(await bodiesInFile(server)).toContain(body), WAIT);
        await screen.findByText('All changes saved', {}, WAIT);
        view.unmount();
      }
      const everything = ['Before closing', 'Manager after closing', 'Reviewer 3 answers', 'Reviewer 1 answers'];
      expect((await bodiesInFile(server)).sort()).toEqual([...everything].sort());
      expect(server.property).toBe(property);

      // Opening it again reads every copy once and makes no new file.
      const files = server.attachments.map(({ ID }) => ID);
      server.downloads = [];
      const again = open(server, reviewer2);
      await screen.findByText('Reviewer 1 answers', {}, WAIT);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 2500)));
      expect(panelTexts()).toEqual(everything);
      expect(server.attachments.map(({ ID }) => ID)).toEqual(files);
      expect([...server.downloads].sort()).toEqual(
        files.filter((id) => !id.endsWith('!0000') && server.downloads.includes(id)).sort(),
      );
      expect(server.downloads).toContain(files[0]);
      again.unmount();

      // When the case can be changed again, the next change also brings the others into it.
      server.refuseEdit = false;
      server.refuseSave = false;
      server.status = 'Open';
      select();
      server.operator = reviewer3;
      openCase(server);
      await screen.findByText('Reviewer 1 answers', {}, WAIT);
      await highlightSelection();
      await comment(server, 'After reopening');
      expect(commentsOf(server).map(({ body }) => body)).toEqual([...everything, 'After reopening']);
      await waitFor(async () => expect(await bodiesInFile(server)).toHaveLength(5), WAIT);
    },
    90000,
  );

  test('a closed case without any review yet can still be reviewed', async () => {
    const { server } = await newCase();
    server.property = '';
    closeCase(server, 'action');
    select();
    const first = open(server, reviewer2);
    await highlightSelection();
    commentInFile('First comment ever');
    await waitFor(async () => expect(await bodiesInFile(server)).toContain('First comment ever'), WAIT);
    await screen.findByText('All changes saved', {}, WAIT);
    first.unmount();
    open(server, reviewer3);
    expect(await screen.findByText('First comment ever', {}, WAIT)).toBeVisible();
    expect(screen.getByText('claim.pdf')).toBeVisible();
  }, 30000);

  test('two reviewers who comment on a closed case at the same time do not lose anything', async () => {
    const { server } = await newCase();
    closeCase(server, 'action');
    const base = server.attachments;
    const files: typeof base = [];
    for (const reviewer of [reviewer2, reviewer3]) {
      server.attachments = base;
      select();
      const view = open(server, reviewer);
      await highlightSelection();
      commentInFile('From ' + reviewer.name);
      await waitFor(async () => expect(await bodiesInFile(server)).toContain('From ' + reviewer.name), WAIT);
      await screen.findByText('All changes saved', {}, WAIT);
      files.push(annotatedCopies(server)[0]);
      view.unmount();
    }
    server.attachments = [files[1], files[0], ...base];
    open(server, reviewer1);
    expect(await screen.findByText('From Reviewer Two', {}, WAIT)).toBeVisible();
    expect(screen.getByText('From Reviewer Three')).toBeVisible();
  }, 60000);

  test('when Pega refuses the case and its attachments, the comment stays on screen with the reason', async () => {
    const { server } = await newCase();
    closeCase(server, 'action');
    server.refuseAttachments = true;
    select();
    open(server, reviewer2);
    await highlightSelection();
    expect(await screen.findByText(/neither to its details nor to its attachments/, {}, WAIT)).toBeVisible();
    expect(screen.queryByText('All changes saved')).not.toBeInTheDocument();
    expect(drawnHighlights()).toHaveLength(1);
  }, 30000);

  test('a saved review that was cut off still shows the PDF with the comments stored in it', async () => {
    const { server } = await newCase();
    select();
    const first = open(server, reviewer1);
    await highlightSelection();
    await comment(server, 'Kept in the file');
    await fileIsCurrent(server, 1, 1);
    await waitFor(() => expect(JSON.parse(server.property).annotated).toBeDefined(), WAIT);
    first.unmount();
    server.property = server.property.slice(0, 300);
    const stored = server.property;

    open(server, reviewer1);
    expect(await screen.findByText('Kept in the file', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(drawnHighlights()).toHaveLength(1), WAIT);
    expect(screen.getByText('The saved review could not be read')).toBeVisible();
    expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2000)));
    expect(server.property).toBe(stored);
    expect(annotatedCopies(server)).toHaveLength(1);
  }, 30000);

  test('a reviewer whose turn it is not can read but not write', async () => {
    const { server } = await newCase();
    select();
    open(server, reviewer2);
    expect(await screen.findByText(/not assigned to you/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search in PDF' })).toBeEnabled(), WAIT);
    expect(screen.queryByRole('button', { name: 'Highlight' })).not.toBeInTheDocument();
    await searchFor('claim');
    expect(await screen.findByText('Match 1 of 5')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Highlight all matches' })).not.toBeInTheDocument();
    expect(highlightsOf(server)).toEqual([]);
  }, 30000);

  test('search counts and visits all matches; they are not stored and disappear with the search', async () => {
    const { server } = await newCase();
    const property = server.property;
    open(server, reviewer1);
    await searchFor('claim');
    expect(await screen.findByText('Match 1 of 5')).toBeVisible();
    expect(drawnMatches()).toHaveLength(5);
    expect(currentMatches()).toHaveLength(1);
    const scrolls = scrollTo.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByText('Match 2 of 5')).toBeVisible();
    expect(scrollTo.mock.calls.length).toBeGreaterThan(scrolls);
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    expect(screen.getByText('Match 5 of 5')).toBeVisible();

    fireEvent.change(screen.getByLabelText('Word or phrase'), { target: { value: 'nowhere' } });
    expect(await screen.findByText('No matches')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Highlight all matches' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Search in PDF' }));
    expect(drawnMatches()).toHaveLength(0);
    expect(server.property).toBe(property);
  }, 30000);

  test('highlighting all matches is stored, can be commented on and reaches the next reviewer', async () => {
    const { server } = await newCase();
    const first = open(server, reviewer1);
    await searchFor('claim');
    await screen.findByText('Match 1 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
    expect(await screen.findByText('Matches highlighted: 5.')).toBeVisible();
    await waitFor(() => expect(highlightsOf(server)).toHaveLength(5), WAIT);
    expect(highlightsOf(server).map(({ page, text }) => [page, text])).toEqual([
      [1, 'claim'],
      [1, 'Claim'],
      [1, 'CLAIM'],
      [2, 'claim'],
      [2, 'claim'],
    ]);
    expect(highlightsOf(server)[1].location).toEqual({ page: 1, startLine: 2, endLine: 2 });
    // Doing it again adds nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
    expect(await screen.findByText('You have already highlighted all matches.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Search in PDF' }));
    expect(drawnMatches()).toHaveLength(0);
    expect(drawnHighlights()).toHaveLength(5);
    await comment(server, 'About this claim');
    await fileIsCurrent(server, 5, 1);
    first.unmount();
    route(server, reviewer2);

    const second = open(server, reviewer2);
    await waitFor(() => expect(drawnHighlights()).toHaveLength(5), WAIT);
    expect(screen.getByText('About this claim')).toBeVisible();
    // Reviewer 2 can apply the same action: the marks of Reviewer 1 do not block it.
    await searchFor('claim');
    await screen.findByText('Match 1 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
    await waitFor(() => expect(highlightsOf(server)).toHaveLength(10), WAIT);
    // One undo takes back the whole action, and only that.
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
    await waitFor(() => expect(highlightsOf(server).filter(({ deletion }) => deletion?.deleted)).toHaveLength(5), WAIT);
    expect(drawnHighlights()).toHaveLength(5);
    await act(async () => undefined);
    second.unmount();
  }, 60000);

  test('all matches share one thread that every reviewer can add to from any match', async () => {
    const { server } = await newCase();
    const first = open(server, reviewer1);
    await searchFor('claim');
    await screen.findByText('Match 1 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
    // The comment box opens by itself, in one thread for all matches.
    await screen.findByLabelText('Add a comment', {}, WAIT);
    expect(document.querySelectorAll('aside article')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Show highlight on p. all · line all' })).toBeVisible();
    expect(screen.getByText('5 matches in this PDF')).toBeVisible();
    expect(activeHighlights()).toHaveLength(5);
    await comment(server, 'About every claim');
    expect(commentsOf(server)).toHaveLength(1);
    // Posted comments are permanent, so none of the marks can be taken back now.
    expect(screen.queryByRole('button', { name: /Undo|Remove highlight/ })).not.toBeInTheDocument();
    await fileIsCurrent(server, 5, 1);
    first.unmount();
    route(server, reviewer2);

    open(server, reviewer2);
    expect(await screen.findByText('About every claim')).toBeVisible();
    await waitFor(() => expect(drawnHighlights()).toHaveLength(5), WAIT);
    // Point at and click a match on page 2, although the comment was made on all of them.
    const page = pageElement(2);
    jest.spyOn(page, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 800 } as DOMRect);
    const [box] = highlightsOf(server).filter((item) => item.page === 2)[0].boxes;
    const at = { clientX: (box.left + box.width / 2) * 600, clientY: (box.top + box.height / 2) * 800 };
    fireEvent.mouseMove(page, at);
    expect(screen.getByRole('tooltip')).toHaveTextContent('About every claim');
    fireEvent.click(page, at);
    await comment(server, 'Reviewer 2 agrees');
    await reply(server, 'About every claim', 'Reviewer 2 reply');
    expect(panelTexts()).toEqual(['About every claim', 'Reviewer 2 reply', 'Reviewer 2 agrees']);
  }, 60000);

  test('a highlight of all matches without comments is removed and restored as a whole', async () => {
    const { server } = await newCase();
    open(server, reviewer1);
    await searchFor('claim');
    await screen.findByText('Match 1 of 5');
    fireEvent.click(screen.getByRole('button', { name: 'Highlight all matches' }));
    await waitFor(() => expect(highlightsOf(server)).toHaveLength(5), WAIT);
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
    await waitFor(() => expect(drawnHighlights()).toHaveLength(0));
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
    await waitFor(() => expect(drawnHighlights()).toHaveLength(5));
    // The restored highlights also reach the annotated PDF.
    await fileIsCurrent(server, 5, 0);
  }, 30000);
});
