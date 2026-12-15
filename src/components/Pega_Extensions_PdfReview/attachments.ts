/*
 * Case attachment access for the PDF under review: listing, choosing the attachment
 * that belongs to the saved review, downloading and uploading.
 */
import { syncCaseEtag } from './case-etag';

export type CaseAttachment = {
  ID?: string;
  id?: string;
  category?: string;
  fileName?: string;
  name?: string;
  mimeType?: string;
  createTime?: string;
};

export const attachmentId = (attachment: CaseAttachment) => attachment.ID || attachment.id || '';
export const attachmentName = (attachment: CaseAttachment) => attachment.fileName || attachment.name || 'Document.pdf';

/* Pega appends the extension to an attachment name, so "a.pdf" may come back as "a.pdf.pdf". */
const baseName = (name: string) => name.trim().replace(/(\.pdf)+$/i, '');
const sameName = (attachment: CaseAttachment, name: string) =>
  [attachment.name, attachment.fileName].some((value) => value && baseName(value) === baseName(name));

/*
 * uploadAttachment() returns a temporary ID. Once linked, Pega lists the file under a
 * different ID ("LINK-ATTACHMENT ..."). Earlier versions saved the temporary one.
 */
const isUploadId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

const isPdf = (attachment: CaseAttachment) =>
  attachment.mimeType === 'application/pdf' || /\.pdf$/i.test(attachment.fileName || attachment.name || '');

/*
 * Which PDF to show for a review:
 * - match:     the review names an attachment and it exists, or the review has only the
 *              temporary upload ID and exactly one PDF has the saved file name.
 * - missing:   the review names an attachment that is no longer on the case. Nothing is
 *              shown in its place, so highlights are never drawn on a different PDF.
 * - unbound:   the review names no attachment; the newest PDF in the category is used.
 * - ambiguous: the review has highlights but names no attachment, and several PDFs are
 *              candidates. The right one is unknown, so none is chosen.
 * - none:      no PDF to show.
 */
export type AttachmentSelection =
  | { kind: 'match'; attachment: CaseAttachment }
  | { kind: 'missing'; attachmentId: string }
  | { kind: 'unbound'; attachment: CaseAttachment }
  | { kind: 'ambiguous'; candidates: number }
  | { kind: 'none' };

const createdAt = (attachment: CaseAttachment) => {
  const time = attachment.createTime ? Date.parse(attachment.createTime) : NaN;
  return Number.isNaN(time) ? 0 : time;
};

export const selectAttachment = (
  attachments: CaseAttachment[],
  review: { attachmentId: string; highlightCount: number; fileName?: string },
  category: string,
): AttachmentSelection => {
  if (review.attachmentId) {
    const match = attachments.find((item) => attachmentId(item) === review.attachmentId);
    if (match) return { kind: 'match', attachment: match };
    const { fileName } = review;
    const named =
      fileName && isUploadId(review.attachmentId)
        ? attachments.filter((item) => isPdf(item) && attachmentId(item) && sameName(item, fileName))
        : [];
    return named.length === 1
      ? { kind: 'match', attachment: named[0] }
      : { kind: 'missing', attachmentId: review.attachmentId };
  }
  const candidates = attachments
    .filter((item) => item.category === category && isPdf(item) && attachmentId(item))
    .sort((a, b) => createdAt(b) - createdAt(a));
  if (!candidates.length) return { kind: 'none' };
  if (review.highlightCount > 0 && candidates.length > 1) return { kind: 'ambiguous', candidates: candidates.length };
  return { kind: 'unbound', attachment: candidates[0] };
};

export const listCaseAttachments = async (caseId: string, context: string): Promise<CaseAttachment[]> => {
  const response = await PCore.getAttachmentUtils().getCaseAttachments(caseId, context);
  return Array.isArray(response) ? (response as CaseAttachment[]) : [];
};

type DownloadedContent = { data: ArrayBuffer | Uint8Array | string; headers?: Record<string, string> };

export const toBytes = (content: DownloadedContent): Uint8Array => {
  if (content.data instanceof ArrayBuffer) return new Uint8Array(content.data);
  if (content.data instanceof Uint8Array) return content.data;
  const encoding = content.headers?.['content-transfer-encoding']?.toLowerCase();
  const binary = encoding === 'binary' ? content.data : atob(content.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index) & 0xff;
  return bytes;
};

export const downloadPdf = async (id: string, context: string): Promise<Uint8Array> => {
  const content = await PCore.getAttachmentUtils().downloadAttachment(id, context, '');
  return toBytes(content as DownloadedContent);
};

/* IDs of the current case attachments, or null when they cannot be listed. */
const listIds = async (caseId: string, context: string) => {
  try {
    return new Set((await listCaseAttachments(caseId, context)).map(attachmentId));
  } catch {
    return null;
  }
};

/* Finds the ID Pega gave to a file that was just linked; linkAttachmentsToCase() does not return it. */
const findLinkedId = async (caseId: string, context: string, name: string, before: Set<string> | null) => {
  if (!before) return '';
  try {
    const added = (await listCaseAttachments(caseId, context))
      .filter((item) => attachmentId(item) && !before.has(attachmentId(item)) && sameName(item, name))
      .sort((a, b) => createdAt(b) - createdAt(a));
    return added.length ? attachmentId(added[0]) : '';
  } catch {
    return '';
  }
};

/*
 * Uploads the file and links it to the case as a file attachment (Data-WorkAttach-File).
 * Returns the attachment ID on the case, or the temporary upload ID when the case list
 * does not show the file yet. onProgress receives 0-100.
 */
export const uploadPdf = async (
  file: File,
  caseId: string,
  category: string,
  context: string,
  onProgress?: (percent: number) => void,
): Promise<string> => {
  const before = await listIds(caseId, context);
  const uploaded = (await PCore.getAttachmentUtils().uploadAttachment(
    file as any,
    (event: { loaded?: number; total?: number }) => {
      if (onProgress && event?.total) onProgress(Math.min(100, Math.round(((event.loaded ?? 0) / event.total) * 100)));
    },
    () => undefined,
    context,
  )) as { ID?: string };
  if (!uploaded?.ID) throw new Error('Upload returned no attachment ID.');
  await PCore.getAttachmentUtils().linkAttachmentsToCase(
    caseId,
    [
      {
        type: 'File',
        category,
        attachmentFieldName: category,
        fileType: 'PDF',
        // Pega adds the extension itself.
        name: baseName(file.name) || file.name,
        ID: uploaded.ID,
      } as any,
    ],
    category,
    context,
  );
  // Linking made a new case version: give an open assignment the new eTag.
  await syncCaseEtag(caseId, context);
  return (await findLinkedId(caseId, context, file.name, before)) || uploaded.ID;
};

export const deleteAttachment = async (id: string, context: string, caseId = ''): Promise<void> => {
  await PCore.getAttachmentUtils().deleteAttachment(id, context);
  await syncCaseEtag(caseId, context);
};

/* "Report.pdf" -> "Report - annotated 2026-12-11 13.05.09.pdf". The time makes the name unique. */
export const annotatedFileName = (fileName: string, at: string) =>
  (baseName(fileName) || 'Document') + ' - annotated ' + at.slice(0, 19).replace('T', ' ').replace(/:/g, '.') + '.pdf';

export const isPdfFile = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
