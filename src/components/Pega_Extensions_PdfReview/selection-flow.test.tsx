import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PegaExtensionsPdfReview } from './index';
import type { PendingSelection } from './hooks/useTextSelection';

jest.mock('./pdf-engine', () => ({
  loadDocument: jest.fn(() => ({ promise: new Promise(() => undefined), destroy: jest.fn() })),
  TextLayer: jest.fn(),
}));

/* Layout-dependent selection reading is replaced by a fixed pending selection. */
let mockPending: PendingSelection | null = null;
const mockClear = jest.fn(() => {
  mockPending = null;
});
jest.mock('./hooks/useTextSelection', () => ({
  useTextSelection: (_ref: unknown, enabled: boolean) => ({
    pending: enabled ? mockPending : null,
    clear: mockClear,
    popoverRef: { current: null },
  }),
}));

const operator = { id: 'rita@motorins', name: 'Rita Reviewer' };
const box = { left: 0.1, top: 0.2, width: 0.3, height: 0.02 };
const stored = (highlights: unknown[] = []) =>
  JSON.stringify({ version: 1, attachmentId: 'ATTACH-1', fileName: 'review.pdf', highlights });

const setup = (value: string, updateFieldValue = jest.fn()) => {
  window.PCore = {
    getConstants: () => ({ CASE_INFO: { CASE_INFO: 'caseInfo', CASE_INFO_ID: 'caseId', AVAILABLEACTIONS: 'actions' } }),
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
    getValue: (key: string) => (key === 'caseInfo' ? { ID: 'CASE-1' } : key === '.PdfReviewData' ? value : undefined),
    getContextName: () => 'test',
    getRawConfigProps: () => ({ annotationsProperty: '@P .PdfReviewData' }),
    getActionsApi: () => ({ updateFieldValue }),
  } as unknown as typeof PConnect;
  return render(<PegaExtensionsPdfReview saveMode='form' getPConnect={() => pConnect} />);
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
