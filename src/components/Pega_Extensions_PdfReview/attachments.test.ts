import { selectAttachment, toBytes, uploadPdf, type CaseAttachment } from './attachments';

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
  expect(selectAttachment([attachments[1]], { attachmentId: '', highlightCount: 2 }, 'PDFReview').kind).toBe('unbound');
  expect(selectAttachment([], { attachmentId: '', highlightCount: 0 }, 'PDFReview').kind).toBe('none');
});

test('decodes base64, binary and buffer downloads', () => {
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
  });
});
