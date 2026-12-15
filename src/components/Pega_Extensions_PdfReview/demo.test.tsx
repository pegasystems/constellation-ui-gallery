import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PegaExtensionsPdfReview } from './index';

jest.mock('./pdf-engine', () => ({
  loadDocument: jest.fn(() => ({
    promise: Promise.reject(new Error('Invalid test PDF')),
    destroy: jest.fn(),
  })),
  TextLayer: jest.fn(),
}));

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

const operator = { id: 'rita@motorins', name: 'Rita Reviewer' };
const otherOperator = { id: 'olaf@motorins', name: 'Olaf Other' };

const basePCore = (
  attachmentUtils: Record<string, unknown> = {},
  caseUtils: Record<string, unknown> = {},
  signedIn: { id?: string; name?: string } = operator,
) => {
  window.PCore = {
    getConstants: () => ({
      CASE_INFO: { CASE_INFO: 'caseInfo', CASE_INFO_ID: 'caseId', AVAILABLEACTIONS: 'caseInfo.availableActions' },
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
      if (key === 'caseInfo') return { ID: 'CASE-1' };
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
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(saved, updateFieldValue)} />);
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
  const linkAttachmentsToCase = jest.fn().mockResolvedValue(undefined);
  const updateFieldValue = jest.fn();
  basePCore({ uploadAttachment, linkAttachmentsToCase, downloadAttachment: jest.fn() });
  const file = new File(['%PDF-1.4'], 'review.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new Uint8Array([37, 80, 68, 70]).buffer,
  });
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect('', updateFieldValue)} />);
  fireEvent.change(screen.getByLabelText('Upload PDF'), { target: { files: [file] } });

  await waitFor(() => expect(linkAttachmentsToCase).toHaveBeenCalledTimes(1));
  expect(uploadAttachment).toHaveBeenCalled();
  expect(linkAttachmentsToCase.mock.calls[0][0]).toBe('CASE-1');
  await waitFor(() => expect(JSON.parse(updateFieldValue.mock.lastCall[1]).attachmentId).toBe('ATTACH-1'));
});

test('uses the raw property reference when Pega resolves the configured field to an empty value', () => {
  basePCore();
  const pConnect = {
    getValue: (key: string) => (key === '.PdfReviewData' ? saved : ''),
    getContextName: () => 'test',
    getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
    getActionsApi: () => ({ updateFieldValue: jest.fn() }),
  } as unknown as typeof PConnect;
  render(<PegaExtensionsPdfReview annotationsProperty='' getPConnect={() => pConnect} />);
  expect(screen.getByText('A selected line')).toBeVisible();
  expect(screen.queryByText(/Configure an annotations text property/)).not.toBeInTheDocument();
});

test('keeps upload available on case Details with the widget editing setting', () => {
  basePCore();
  render(
    <PegaExtensionsPdfReview annotationsProperty='' disableEditing={false} getPConnect={() => createPConnect('')} />,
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
  render(<PegaExtensionsPdfReview disableEditing getPConnect={() => pConnect} />);
  expect(screen.queryByLabelText('Upload PDF')).not.toBeInTheDocument();
});

test('never overwrites a review that cannot be read', async () => {
  const updateFieldValue = jest.fn();
  const getCaseEditLock = jest.fn();
  basePCore({}, { getCaseEditLock, updateCaseEditFieldsData: jest.fn() });
  const truncated = boundReview.slice(0, 60);
  render(<PegaExtensionsPdfReview getPConnect={() => createPConnect(truncated, updateFieldValue)} />);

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
  render(<PegaExtensionsPdfReview getPConnect={() => createPConnect(boundReview)} />);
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
  render(<PegaExtensionsPdfReview getPConnect={() => createPConnect(boundReview)} />);
  expect(await screen.findByText(/is no longer attached to the case/)).toBeVisible();
  expect(screen.getByText('A selected line')).toBeVisible();
  expect(downloadAttachment).not.toHaveBeenCalled();
});

test('asks before replacing the PDF of an existing review and archives the old review', async () => {
  const uploadAttachment = jest.fn().mockResolvedValue({ ID: 'ATTACH-2' });
  const updateFieldValue = jest.fn();
  basePCore({
    getCaseAttachments: async () => [{ ID: 'ATTACH-1', fileName: 'review.pdf' }],
    downloadAttachment: jest.fn(() => new Promise(() => undefined)),
    uploadAttachment,
    linkAttachmentsToCase: jest.fn().mockResolvedValue(undefined),
  });
  const file = new File(['%PDF-1.4'], 'second.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([37]).buffer });
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(boundReview, updateFieldValue)} />);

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
  basePCore({
    // The list still contains only the previous PDF after the upload.
    getCaseAttachments: async () => [{ ID: 'ATTACH-1', fileName: 'review.pdf' }],
    downloadAttachment,
    uploadAttachment: jest.fn().mockResolvedValue({ ID: 'ATTACH-2' }),
    linkAttachmentsToCase: jest.fn().mockResolvedValue(undefined),
  });
  const file = new File(['%PDF-1.4'], 'second.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([37, 80, 68, 70]).buffer });
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(boundReview)} />);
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
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(located, updateFieldValue)} />);
  openThread(/p\. 2 · lines 12–14/);
  addComment('Check the name');

  await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
  const [comment] = lastStored(updateFieldValue).highlights[0].comments;
  expect(comment.author).toEqual(operator);
  expect(comment.location).toEqual({ page: 2, startLine: 12, endLine: 14 });
  expect(Number.isNaN(Date.parse(comment.createdAt))).toBe(false);
  expect(screen.getByText('Rita Reviewer')).toBeVisible();
});

test('an edit keeps the original author and is recorded separately', async () => {
  const updateFieldValue = jest.fn();
  basePCore();
  const stored = reviewWith([
    {
      id: 'h1',
      page: 1,
      text: 'A selected line',
      boxes: [],
      comments: [{ id: 'c1', body: 'Original', createdAt: '2026-01-01T10:00:00.000Z', author: operator }],
    },
  ]);
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(stored, updateFieldValue)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
  fireEvent.change(screen.getByLabelText('Edit comment'), { target: { value: 'Corrected' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(updateFieldValue).toHaveBeenCalled());
  const [comment] = lastStored(updateFieldValue).highlights[0].comments;
  expect(comment).toMatchObject({ body: 'Corrected', author: operator, createdAt: '2026-01-01T10:00:00.000Z' });
  expect(comment.edited.by).toEqual(operator);
  expect(screen.getByText(/edited by Rita Reviewer/)).toBeVisible();
});

test('only the author can change a comment; legacy comments stay read-only', () => {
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
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(stored)} />);
  expect(screen.getByText('Saved before authors were recorded')).toBeVisible();
  expect(screen.getByText('Unknown reviewer')).toBeVisible();
  // The original author's operator ID is shown, not the ID of the signed-in operator.
  expect(screen.getByText('Operator ID: ' + otherOperator.id)).toBeVisible();
  expect(screen.queryByText('Operator ID: ' + operator.id)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit comment' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete comment' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove highlight' })).not.toBeInTheDocument();
});

test('a deleted comment is kept as a tombstone and can be restored with undo', async () => {
  const updateFieldValue = jest.fn();
  basePCore();
  const stored = reviewWith([
    {
      id: 'h1',
      page: 1,
      text: 'A selected line',
      boxes: [],
      comments: [{ id: 'c1', body: 'Mine', createdAt: '2026-01-01T10:00:00.000Z', author: operator }],
    },
  ]);
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(stored, updateFieldValue)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete comment' }));
  expect(screen.queryByText('Mine')).not.toBeInTheDocument();
  await waitFor(() => expect(lastStored(updateFieldValue).highlights[0].comments[0].deletion.deleted).toBe(true));

  fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
  expect(await screen.findByText('Mine')).toBeVisible();
  await waitFor(() => expect(lastStored(updateFieldValue).highlights[0].comments[0].deletion.deleted).toBe(false));
});

test('keeps an independent draft for each highlight', () => {
  basePCore();
  const stored = reviewWith([
    { id: 'h1', page: 1, text: 'First passage', boxes: [], comments: [] },
    { id: 'h2', page: 2, text: 'Second passage', boxes: [], comments: [] },
  ]);
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(stored)} />);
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
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(boundReview)} />);
  openThread();
  expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
  expect(screen.getByText(/operator ID is not available/)).toBeVisible();
});

test('is read-only when the operator may not run Edit details on the case', () => {
  basePCore();
  render(
    <PegaExtensionsPdfReview getPConnect={() => createPConnect(boundReview, jest.fn(), [{ ID: 'pyApproval' }])} />,
  );
  openThread();
  expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
  expect(screen.getByText(/do not have permission to edit this case/)).toBeVisible();
  expect(screen.queryByLabelText('Upload PDF')).not.toBeInTheDocument();
});

test('allows editing when Edit details is among the available actions', () => {
  basePCore();
  render(
    <PegaExtensionsPdfReview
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
  render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => createPConnect(stored)} />);
  fireEvent.click(screen.getByText('Review history (1)'));
  expect(screen.getByText('first-draft.pdf')).toBeVisible();
  expect(screen.getByText('Old passage')).toBeVisible();
});
