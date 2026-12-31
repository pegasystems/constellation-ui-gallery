import { getMappedKey } from '../shared/utils';
import type { Operator, ReviewOperation } from './utils';

/*
 * Keeps the case's eTag in the client store current after the widget writes to the case.
 *
 * Linking an attachment, saving the review JSON and deleting a replaced copy each create a
 * new version of the case on the server. An assignment that is open in the same case view
 * still holds the eTag it was loaded with, so its next refresh or submit fails with HTTP 409
 * ("Another requestor has updated the Case since it was last read"). After every write the
 * widget reads the latest eTag and stores it in the case context and its child contexts
 * (work area, open assignment), the same way the Banner component does.
 */

type EditLock = { headers?: Record<string, string> };
type ContainerEtagApi = {
  updateCaseContextEtag?: (containerName: string, etag: string) => void;
  updateRelatedContextEtag?: (containerName: string, etag: string) => void;
};

const getCaseEditLock = (caseKey: string, context: string): Promise<EditLock> => {
  const caseUtils = PCore.getCaseUtils?.() as unknown as { getCaseEditLock?: typeof getCaseEditLock } | undefined;
  if (caseUtils?.getCaseEditLock) return caseUtils.getCaseEditLock(caseKey, context);
  return (PCore.getDataApiUtils() as unknown as { getCaseEditLock: typeof getCaseEditLock }).getCaseEditLock(
    caseKey,
    context,
  );
};

/* The case context is the first two segments of a context name: "app/primary_1/workarea_1" -> "app/primary_1". */
export const caseContextName = (context: string) => context.split('/').slice(0, 2).join('/');

/* The newest request per case context. Several widgets or cases on one page do not drop each other's eTag. */
const latestRequest = new Map<string, number>();

/*
 * Stores `etag` (or, when it is not given, the eTag the case reports now) for the case shown
 * in `context`. `fallback` is used when the case does not report one, for example because the
 * operator may not run Edit details. Never throws: a failure only means an open form may need a
 * refresh.
 */
export const syncCaseEtag = async (
  caseKey: string,
  context: string,
  etag?: string,
  fallback?: string,
): Promise<void> => {
  if (!caseKey || !context) return;
  const slot = caseContextName(context) + '|' + caseKey;
  const request = (latestRequest.get(slot) ?? 0) + 1;
  latestRequest.set(slot, request);
  try {
    const reported = async () => {
      try {
        return (await getCaseEditLock(caseKey, context))?.headers?.etag || fallback;
      } catch (error) {
        if (fallback) return fallback;
        throw error;
      }
    };
    const value = etag || (await reported());
    // A slower, older request must not overwrite the eTag of a newer write.
    if (!value || request !== latestRequest.get(slot)) return;
    const containers = PCore.getContainerUtils() as unknown as ContainerEtagApi;
    const caseContext = caseContextName(context);
    containers.updateCaseContextEtag?.(caseContext, value);
    containers.updateRelatedContextEtag?.(caseContext, value);
  } catch (error) {
    console.info('[PDFReviewer] Could not refresh the case eTag:', error instanceof Error ? error.message : error);
  }
};

/*
 * Writes the review JSON to the case.
 *
 * - 'form': getActionsApi().updateFieldValue(). Per the PCore typedefs this only stores
 *   the value in the client Redux store; it reaches the server when the user submits
 *   the surrounding assignment form. Use it only when the widget is part of a form.
 * - 'case': saves immediately through the case edit-details action, the same mechanism
 *   KanbanBoard and GanttChart use: getCaseEditLock() returns an eTag, then
 *   updateCaseEditFieldsData() writes the property with that eTag. A conflicting
 *   update (HTTP 409/412) is retried against the latest copy.
 *
 * Both modes call `transform` with the latest stored JSON so that pending changes are
 * merged into it instead of overwriting it.
 */

export type SaveMode = 'case' | 'form';

export type ReviewPersistence = {
  mode: SaveMode;
  /* `operations` are all changes that `transform` applies; `added` are those not saved before. */
  commit: (
    transform: (latestRaw: unknown) => string,
    operations?: ReviewOperation[],
    added?: ReviewOperation[],
  ) => Promise<string>;
  /* Takes over changes others saved in annotated PDFs. Returns all such changes, or null. */
  prepare?: () => Promise<ReviewOperation[] | null>;
  /* Milliseconds to wait for more changes before a save that writes a file. */
  pause?: () => number;
};

/* Saves the review in an annotated PDF instead of in the case; see useReviewCopies. */
export type SaveToFile = (
  latestRaw: unknown,
  operations: ReviewOperation[],
  added: ReviewOperation[],
) => Promise<string>;

/* Accepts "@P .Prop", ".Prop" or "Prop"; names without a leading dot are key-mapped for Launchpad. */
export const toPropertyKey = (value: string): string => {
  const source = value.trim().replace(/^@P\s+/, '');
  if (!source) return '';
  return source.startsWith('.') ? source : getMappedKey(source);
};

/* ".Review.Data" -> { Review: { Data: value } }; list references are not supported. */
export const buildChangeSet = (propertyKey: string, value: string): Record<string, unknown> => {
  const path = propertyKey.replace(/^\./, '').split('.');
  if (path.some((segment) => !segment || segment.includes('('))) {
    throw new Error('The annotations property must be a case property or a property of an embedded page.');
  }
  return path.reduceRight<Record<string, unknown>>((inner, segment, index) => {
    return index === path.length - 1 ? { [segment]: value } : { [segment]: inner };
  }, {});
};

const readPath = (source: unknown, propertyKey: string): unknown =>
  propertyKey
    .replace(/^\./, '')
    .split('.')
    .reduce<unknown>(
      (current, segment) =>
        current && typeof current === 'object' ? (current as Record<string, unknown>)[segment] : undefined,
      source,
    );

/*
 * The HTTP status of a failed request. PCore does not document the shape of its errors, so the
 * usual places are tried, the last one being the message ("... status code 403").
 */
export const httpStatus = (error: unknown): number | undefined => {
  const source = (error ?? {}) as { response?: { status?: unknown }; status?: unknown; message?: unknown };
  const inMessage = /status(?: code)?:? (\d{3})\b/i.exec(String(source.message ?? ''))?.[1];
  const status = Number(source.response?.status ?? source.status ?? inMessage);
  return Number.isInteger(status) && status > 0 ? status : undefined;
};
const isConflict = (error: unknown) => [409, 412].includes(httpStatus(error) ?? 0);

class NoEditTokenError extends Error {}
/* A failure that trying again does not solve. */
export class FinalSaveError extends Error {}
/* Pega does not let the PDF of this case be replaced; the review stays with the present PDF. */
export class ReplacementRefusedError extends FinalSaveError {}

/*
 * The status with which Pega refused a request for good, or undefined for a failure that may
 * pass: no connection, an expired session, a conflict, a lock or an overloaded server.
 */
export const refusalStatus = (error: unknown): number | undefined => {
  const status = httpStatus(error);
  if (!status || status < 400 || status > 501) return undefined;
  return [401, 408, 409, 412, 423, 429].includes(status) ? undefined : status;
};

type CaseEditApi = {
  getCaseEditLock: (caseID: string, context: string) => Promise<{ headers?: Record<string, string>; data?: unknown }>;
  updateCaseEditFieldsData: (
    caseID: string,
    changeSet: Record<string, unknown>,
    eTag: string,
    context: string,
  ) => Promise<unknown>;
};

/* Prefer the current PCore.getCaseUtils() API; getDataApiUtils() holds the deprecated equivalent. */
const caseEditApi = (): CaseEditApi => {
  const caseUtils = PCore.getCaseUtils?.() as unknown as Partial<CaseEditApi> | undefined;
  if (caseUtils?.getCaseEditLock && caseUtils?.updateCaseEditFieldsData) return caseUtils as CaseEditApi;
  return PCore.getDataApiUtils() as unknown as CaseEditApi;
};

/* `status` is the HTTP status of the answer when the action cannot be run now; `refused` tells that it is final. */
export type EditAccess = { allowed: boolean; refused?: boolean; status?: number };

/* Asks whether this operator can run the case's Edit details action now. Nothing is changed. */
export const requestEditAccess = async (caseKey: string, context: string): Promise<EditAccess> => {
  try {
    const allowed = Boolean((await caseEditApi().getCaseEditLock(caseKey, context))?.headers?.etag);
    return { allowed, refused: !allowed };
  } catch (error) {
    const status = httpStatus(error);
    console.info('[PDFReviewer] Pega refused the Edit details action:', status ?? error);
    return { allowed: false, refused: refusalStatus(error) !== undefined, status };
  }
};

export const createFormPersistence = (pConnect: typeof PConnect, propertyKey: string): ReviewPersistence => ({
  mode: 'form',
  commit: async (transform) => {
    const next = transform(pConnect.getValue(propertyKey));
    pConnect.getActionsApi().updateFieldValue(propertyKey, next);
    return next;
  },
});

export const MAX_SAVE_ATTEMPTS = 3;

export const createCasePersistence = (
  pConnect: typeof PConnect,
  propertyKey: string,
  caseKey: string,
  context: string,
): ReviewPersistence => ({
  mode: 'case',
  commit: async (transform) => {
    const api = caseEditApi();
    for (let attempt = 1; ; attempt += 1) {
      const lock = await api.getCaseEditLock(caseKey, context);
      const eTag = lock?.headers?.etag;
      if (!eTag) throw new NoEditTokenError('The case did not return an edit token (eTag).');
      // The edit action returns the current case content for the fields in its view.
      // Use it as the merge base so changes saved by other users are kept; fall back to
      // the client store when the response does not include the property.
      const serverValue = readPath((lock.data as any)?.data?.caseInfo?.content, propertyKey);
      const latest = serverValue !== undefined ? serverValue : pConnect.getValue(propertyKey);
      if (serverValue === undefined && latest) {
        console.info('[PDFReviewer] The Edit details view does not contain the review property:', propertyKey);
      }
      const next = transform(latest);
      let response: unknown;
      try {
        response = await api.updateCaseEditFieldsData(
          caseKey,
          { [caseKey]: buildChangeSet(propertyKey, next) },
          eTag,
          context,
        );
      } catch (error) {
        if (isConflict(error) && attempt < MAX_SAVE_ATTEMPTS) continue;
        throw error;
      }
      // The save made a new case version: give an open assignment the new eTag.
      await syncCaseEtag(caseKey, context, (response as { headers?: Record<string, string> })?.headers?.etag);
      // Keep the client store in step so the value survives a re-render or re-mount of
      // the widget. It is already saved, so do not mark the form dirty.
      pConnect.getActionsApi().updateFieldValue(propertyKey, next, {
        removePropertyFromChangedList: true,
        skipDirtyValidation: true,
      });
      return next;
    }
  },
});

/* How long a save in a file waits for more changes, so that they do not each make a new file. */
export const FILE_PAUSE_MS = 1500;

/* On an open case only these mean that the operator may not change it; others are errors to report. */
const NOT_ALLOWED = [403, 404];
/* True when the answer to requestEditAccess() means that the review has to be saved in a file. */
export const isRefusedForGood = (access: EditAccess | null, isClosed: boolean) =>
  access?.refused === true && (isClosed || !access.status || NOT_ALLOWED.includes(access.status));

/*
 * Saves in the case as long as Pega accepts that, and in the annotated PDF once Pega refused it.
 * For a closed case, and for the reviewer whose step it is.
 */
export const createFallbackPersistence = (
  inCase: ReviewPersistence,
  {
    readStored,
    saveToFile,
    isRefused,
    isClosed,
  }: { readStored: () => unknown; saveToFile: SaveToFile; isRefused: boolean; isClosed: boolean },
): ReviewPersistence => {
  let usesFile = isRefused;
  let unexplained = 0;
  const isRefusal = (error: unknown) => {
    if (error instanceof NoEditTokenError) return true;
    const status = refusalStatus(error);
    if (status !== undefined) return isClosed || NOT_ALLOWED.includes(status);
    // A closed case whose save keeps failing without a status: Pega may refuse it in a way that
    // is not recognized. Without a connection, saving the file fails too and nothing changes.
    if (httpStatus(error) === undefined) unexplained += 1;
    return isClosed && unexplained > 1;
  };
  return {
    ...inCase,
    prepare: async () => (usesFile ? null : ((await inCase.prepare?.()) ?? null)),
    pause: () => (usesFile ? FILE_PAUSE_MS : 0),
    commit: async (transform, operations = [], added = []) => {
      if (!usesFile) {
        try {
          return await inCase.commit(transform, operations, added);
        } catch (error) {
          if (!isRefusal(error)) throw error;
          console.info('[PDFReviewer] The case was not saved, using the annotated PDF:', httpStatus(error) ?? error);
          // Without a status it may be the connection, so the case is tried again next time.
          usesFile = error instanceof NoEditTokenError || httpStatus(error) !== undefined;
        }
      }
      return saveToFile(readStored(), operations, added);
    },
  };
};

export const describeSaveError = (error: unknown): string => {
  const status = httpStatus(error);
  if (status === 409 || status === 412) return 'The case was changed by someone else at the same time.';
  if (status === 403 || status === 401) return 'You do not have permission to update this case.';
  if (status === 404) return 'The case or its Edit details action could not be found.';
  if (status === 422 || status === 400) {
    return 'The case rejected the review data. Check that the annotations property is in the Edit details view.';
  }
  return error instanceof Error && error.message ? error.message : 'The review could not be saved.';
};

/*
 * Case attachment access for the PDF under review: listing, choosing the attachment
 * that belongs to the saved review, downloading and uploading.
 */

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
 * different ID ("LINK-ATTACHMENT ..."). A stored review can still name the temporary one.
 */
const isUploadId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

const isPdf = (attachment: CaseAttachment) =>
  attachment.mimeType === 'application/pdf' || /\.pdf$/i.test(attachment.fileName || attachment.name || '');

/*
 * Annotated copies are recognized by their name, see annotatedFileName(). copyTime() returns the
 * time in it ("2026-12-11T13:05:09"), or '' for any other file. Pega may change the separators.
 */
const COPY_NAME = /^(.*?)[\s_-]*annotated[\s_]+(\d{4}-\d\d-\d\d)[\s_T]+(\d\d)[.:_-]?(\d\d)[.:_-]?(\d\d)$/i;
const copyParts = (attachment: CaseAttachment) =>
  [attachment.name, attachment.fileName].map((value) => COPY_NAME.exec(baseName(value ?? ''))).find(Boolean);
export const copyTime = (attachment: CaseAttachment): string => {
  const parts = copyParts(attachment);
  const time = parts ? parts[2] + 'T' + parts.slice(3, 6).join(':') : '';
  return Number.isNaN(Date.parse(time + 'Z')) ? '' : time;
};
/* Pega may return a name or category with other punctuation, spaces or case than it was given. */
const simplify = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
const inCategory = (attachment: CaseAttachment, category: string) =>
  attachment.category?.trim().toLowerCase() === category.trim().toLowerCase();
/* True for an annotated copy of this PDF. Without a file name, for any annotated copy. */
export const isCopyOf = (attachment: CaseAttachment, fileName: string, category: string) => {
  const parts = copyParts(attachment);
  if (!parts || !copyTime(attachment) || !attachmentId(attachment) || !inCategory(attachment, category)) return false;
  return !fileName || simplify(parts[1]) === simplify(baseName(fileName));
};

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
  const pdfFiles = attachments
    .filter((item) => inCategory(item, category) && isPdf(item) && attachmentId(item))
    .sort((a, b) => createdAt(b) - createdAt(a));
  // A review belongs to the original PDF, not to an annotated copy of it.
  const originals = pdfFiles.filter((item) => !copyParts(item));
  const candidates = originals.length ? originals : pdfFiles;
  if (!candidates.length) return { kind: 'none' };
  if (review.highlightCount > 0 && candidates.length > 1) return { kind: 'ambiguous', candidates: candidates.length };
  return { kind: 'unbound', attachment: candidates[0] };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/*
 * getCaseAttachments() resolves to the list of attachments. For a case without attachments
 * Pega resolves to undefined or null instead of an empty list (the DisplayAttachments
 * component of this gallery guards against that too), and the REST body
 * { attachments: [...] } is accepted as well. An HTTP error status, an HTML page or any
 * other answer is an error: an empty list is never assumed for it.
 */
export const listCaseAttachments = async (caseId: string, context: string): Promise<CaseAttachment[]> => {
  const response: unknown = await PCore.getAttachmentUtils().getCaseAttachments(caseId, context);
  if (response === undefined || response === null) return [];
  const status = httpStatus(response);
  if (status && status >= 400) {
    throw Object.assign(new Error('The case attachments could not be listed (HTTP ' + status + ').'), { status });
  }
  // A successful HTTP answer without a body (204 No Content).
  if (isRecord(response) && 'data' in response && (response.data === undefined || response.data === null)) return [];
  const body = isRecord(response) && isRecord(response.data) ? response.data : response;
  // pxResults: the list shape of a data page, as some Pega versions return it.
  const list = Array.isArray(body) ? body : isRecord(body) ? (body.attachments ?? body.pxResults) : undefined;
  if (isRecord(body) && list === undefined && Object.keys(body).length === 0) return [];
  if (isRecord(body) && body.attachments === null) return [];
  if (!Array.isArray(list)) throw new Error('Invalid case attachment list.');
  return list.filter(isRecord) as CaseAttachment[];
};

type DownloadedContent = { data: ArrayBuffer | Uint8Array | string; headers?: Record<string, string> };

export const toBytes = (content: DownloadedContent): Uint8Array => {
  if (content.data instanceof ArrayBuffer) return new Uint8Array(content.data);
  if (content.data instanceof Uint8Array) return content.data;
  const encoding =
    content.headers?.['content-transfer-encoding']?.toLowerCase() ??
    content.headers?.['Content-Transfer-Encoding']?.toLowerCase();
  // Base64 never starts with "%": raw text that does is the PDF itself, whatever the header says.
  const binary = encoding === 'binary' || content.data.startsWith('%PDF-') ? content.data : atob(content.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index) & 0xff;
  return bytes;
};

export const downloadPdf = async (id: string, context: string): Promise<Uint8Array> => {
  const content = await PCore.getAttachmentUtils().downloadAttachment(id, context, '');
  const status = httpStatus(content);
  if (status && status >= 400) throw Object.assign(new Error('PDF download failed.'), { status });
  const response = content as DownloadedContent;
  const type = response.headers?.['content-type'] ?? response.headers?.['Content-Type'];
  if (type && /^text\/html\b/i.test(type)) throw new Error('Received HTML instead of a PDF.');
  const payload: unknown = response.data;
  const bytes =
    typeof Blob !== 'undefined' && payload instanceof Blob
      ? new Uint8Array(await payload.arrayBuffer())
      : toBytes(response);
  // Some gateways return an HTML sign-in or denial page with a successful status.
  if (!String.fromCharCode(...bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new Error('The attachment has no PDF header.');
  }
  return bytes;
};

/* IDs of the current case attachments, or null when they cannot be listed. */
const listIds = async (caseId: string, context: string) => {
  try {
    return new Set((await listCaseAttachments(caseId, context)).map(attachmentId));
  } catch (error) {
    console.warn('[PDFReviewer] The case attachments could not be listed before an upload.', {
      status: httpStatus(error),
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};
export const LIST_FAILED_MESSAGE =
  'The case attachments could not be checked, so the PDF was not uploaded. Try again. If this message stays, check attachment access with your administrator.';

/*
 * The upload was not linked to the case. The file then exists only as a temporary upload
 * (Data-WorkAttach-File-Temp): it can be opened for a while, but it is not a case attachment.
 */
export class NotLinkedError extends Error {}
export const NOT_LINKED_MESSAGE =
  'The PDF was uploaded, but Pega did not add it to the attachments of the case. Check that the attachment category of this widget exists for the case type.';

/* Waits between attempts to find a linked file in the attachment list. */
const LIST_RETRY_MS = [0, 1000, 2000];

/*
 * Finds the ID Pega gave to a file that was just linked; linkAttachmentsToCase() does not return
 * it. Accept a unique name match or a numbered duplicate in the requested category.
 */
const findLinkedId = async (caseId: string, context: string, name: string, category: string, before: Set<string>) => {
  for (const wait of LIST_RETRY_MS) {
    if (wait) {
      await new Promise((resolve) => {
        window.setTimeout(resolve, wait);
      });
    }
    try {
      const added = (await listCaseAttachments(caseId, context))
        .filter((item) => attachmentId(item) && !before.has(attachmentId(item)))
        .sort((a, b) => createdAt(b) - createdAt(a));
      const named = added.filter((item) =>
        [item.name, item.fileName].some((value) => value && simplify(baseName(value)) === simplify(baseName(name))),
      );
      const numbered = added.filter(
        (item) =>
          isPdf(item) &&
          inCategory(item, category) &&
          [item.name, item.fileName].some((value) => {
            const match = value && /^(.*?)(?:[\s_-]+\d+|\s*\(\d+\))$/.exec(baseName(value));
            return match && simplify(match[1]) === simplify(baseName(name));
          }),
      );
      // Concurrent uploads can have the same name. Never guess between them.
      const scoped = named.filter((item) => inCategory(item, category));
      const matches = scoped.length ? scoped : named;
      const found =
        matches.length === 1 ? matches[0] : !matches.length && numbered.length === 1 ? numbered[0] : undefined;
      if (found) return attachmentId(found);
    } catch {
      // Tried again; see below.
    }
  }
  return '';
};

/* Written to the console when a file was not linked, so that an administrator can see why. */
const reportNotLinked = async (caseId: string, context: string, answer: unknown) => {
  let categories: unknown;
  try {
    categories = await PCore.getAttachmentUtils().getAttachmentCategories(caseId, 'File', context);
  } catch (error) {
    categories = httpStatus(error) ?? 'not available';
  }
  console.info('[PDFReviewer] Pega did not add the uploaded PDF to the case.', {
    status: httpStatus(answer),
    categoryCount: Array.isArray(categories) ? categories.length : undefined,
  });
};

/*
 * Uploads the file and links it to the case as a file attachment (Data-WorkAttach-File).
 * Returns the attachment ID on the case. Throws NotLinkedError when the case does not list the
 * file afterwards: its temporary upload ID must never be stored as if it were an attachment.
 * Check the list before uploading so that a temporary ID never replaces a case ID.
 */
export const uploadPdf = async (
  file: File,
  caseId: string,
  category: string,
  context: string,
  onProgress?: (percent: number) => void,
): Promise<string> => {
  const before = await listIds(caseId, context);
  if (!before) throw new NotLinkedError(LIST_FAILED_MESSAGE);
  // Pega may report a failed upload only to the error handler; keep it so its status is not lost.
  let uploadError: unknown;
  const uploaded = (await PCore.getAttachmentUtils().uploadAttachment(
    file as any,
    (event: { loaded?: number; total?: number }) => {
      if (onProgress && event?.total) onProgress(Math.min(100, Math.round(((event.loaded ?? 0) / event.total) * 100)));
    },
    (error: unknown) => {
      uploadError = error;
    },
    context,
  )) as { ID?: string };
  if (!uploaded?.ID) {
    const status = httpStatus(uploadError ?? uploaded);
    throw Object.assign(new Error('Upload returned no attachment ID.'), status ? { status } : {});
  }
  // The third argument is the type of attachment ('File' or 'URL'), not its category.
  const linked = await PCore.getAttachmentUtils().linkAttachmentsToCase(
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
    'File',
    context,
  );
  // Linking made a new case version: give an open assignment the new eTag.
  const status = httpStatus(linked);
  if (status && status >= 400) throw Object.assign(new NotLinkedError(NOT_LINKED_MESSAGE), { status });
  await syncCaseEtag(caseId, context, undefined, (linked as { headers?: Record<string, string> })?.headers?.etag);
  const id = await findLinkedId(caseId, context, file.name, category, before);
  if (id) return id;
  await reportNotLinked(caseId, context, linked);
  throw new NotLinkedError(NOT_LINKED_MESSAGE);
};

export const deleteAttachment = async (id: string, context: string, caseId = ''): Promise<void> => {
  await PCore.getAttachmentUtils().deleteAttachment(id, context);
  await syncCaseEtag(caseId, context);
};

/*
 * "Report.pdf" -> "Report - annotated 2026-12-11 13-05-09.pdf". The time makes the name unique.
 * It has no dots: Pega gets the name without ".pdf" and could take ".09" for the file type.
 */
export const annotatedFileName = (fileName: string, at: string) =>
  (baseName(fileName) || 'Document') + ' - annotated ' + at.slice(0, 19).replace('T', ' ').replace(/:/g, '-') + '.pdf';

export const isPdfFile = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/*
 * Who may review at the current step of a sequential review, where every reviewer has their own step.
 *
 * The order of the reviewers is defined by the Pega case type. Pega lists the open
 * assignments of the case in the case information; after a reviewer submits, the list holds
 * the assignment of the next one, and this check follows it.
 */

type CaseAssignment = {
  /* Pega sends "true" or "false" as text. */
  canPerform?: boolean | string;
  assigneeInfo?: { ID?: string; type?: string };
};

/*
 * True when the operator may add to a sequential review. While an assignment is open, only
 * those who can perform it may. When no assignment is open the sequence is over (the case is
 * closed or waits), so it is nobody else's turn and everyone may add to the review.
 */
export const isReviewersTurn = (assignments: unknown, operator: Operator | null): boolean =>
  !Array.isArray(assignments) || assignments.length === 0 || isCurrentAssignee(assignments, operator);

/*
 * True when an open assignment belongs to the operator, or when Pega lets them perform it
 * (canPerform): someone it was routed to through a work queue, or a manager of its owner.
 */
export const isCurrentAssignee = (assignments: unknown, operator: Operator | null): boolean => {
  if (!operator || !Array.isArray(assignments)) return false;
  return assignments.some((assignment: CaseAssignment | null) => {
    const { ID, type } = assignment?.assigneeInfo ?? {};
    const owns = ID === operator.id && (!type || type.toLowerCase() === 'worklist');
    return owns || String(assignment?.canPerform) === 'true';
  });
};
