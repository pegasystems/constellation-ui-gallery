import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  attachmentId,
  attachmentName,
  isPdfFile,
  selectAttachment,
  uploadPdf,
  type CaseAttachment,
} from '../attachments';
import { getAnnotatedFile } from '../review-model';
import type { ReviewStore } from './useReviewStore';
import { useCaseAttachments, usePdfBytes } from './useCaseAttachments';

/*
 * Connects the review to its PDF attachment: chooses which attachment to show,
 * links an unlinked review to it, downloads it, and replaces it on upload.
 */
export const useReviewAttachment = ({
  review,
  caseId,
  context,
  category,
  enabled,
}: {
  review: ReviewStore;
  caseId: string;
  context: string;
  category: string;
  enabled: boolean;
}) => {
  const attachments = useCaseAttachments(enabled ? caseId : '', context);
  const reviewAttachmentId = review.document?.attachmentId ?? '';
  const reviewFileName = review.document?.fileName ?? '';
  const annotatedId = review.document ? (getAnnotatedFile(review.document)?.attachmentId ?? '') : '';
  const highlightCount = review.highlights.length;
  const hasDocument = review.document !== null;
  // Attachments uploaded in this session. The case attachment list may not include a new
  // upload yet; without this the review would treat its own new PDF as missing.
  const [uploaded, setUploaded] = useState<CaseAttachment[]>([]);
  const knownAttachments = useMemo(
    () => [
      ...attachments.items,
      ...uploaded.filter((item) => !attachments.items.some((listed) => attachmentId(listed) === attachmentId(item))),
    ],
    [attachments.items, uploaded],
  );
  const listReady = attachments.status === 'ready' || (attachments.status !== 'loading' && uploaded.length > 0);

  const selection = useMemo(
    () =>
      listReady && hasDocument
        ? selectAttachment(
            knownAttachments,
            { attachmentId: reviewAttachmentId, highlightCount, fileName: reviewFileName },
            category,
          )
        : ({ kind: 'none' } as const),
    [category, hasDocument, highlightCount, knownAttachments, listReady, reviewAttachmentId, reviewFileName],
  );
  const annotatedAttachment = useMemo(
    () => (annotatedId && knownAttachments.find((item) => attachmentId(item) === annotatedId)) || null,
    [annotatedId, knownAttachments],
  );
  const selected = selection.kind === 'match' || selection.kind === 'unbound' ? selection.attachment : null;
  // Open the copy that contains the annotations; the original is used until one exists.
  const available = listReady ? annotatedAttachment || selected : null;
  // Once open, the PDF stays open when a newer annotated copy is saved: the highlights are
  // the same and reloading the file would lose the reader's place.
  const [opened, setOpened] = useState<{ reviewId: string; attachment: CaseAttachment } | null>(null);
  useEffect(() => {
    if (!available || !reviewAttachmentId) return;
    setOpened((current) =>
      current?.reviewId === reviewAttachmentId ? current : { reviewId: reviewAttachmentId, attachment: available },
    );
  }, [available, reviewAttachmentId]);
  const shownAttachment = opened && opened.reviewId === reviewAttachmentId ? opened.attachment : available;
  const pdf = usePdfBytes(shownAttachment ? attachmentId(shownAttachment) : '', context);

  const { dispatch } = review;
  // A review without an attachment ID is linked to the PDF it is first shown with.
  useEffect(() => {
    if (selection.kind === 'unbound') {
      dispatch({
        type: 'bindDocument',
        attachmentId: attachmentId(selection.attachment),
        fileName: attachmentName(selection.attachment),
      });
    }
  }, [dispatch, selection]);

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [replacement, setReplacement] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const { remember } = pdf;
  const { reload } = attachments;
  /* Makes an attachment added in this session known before the case list includes it. */
  const registerUpload = useCallback(
    (id: string, fileName: string) =>
      setUploaded((current) => [
        ...current,
        { ID: id, category, fileName, mimeType: 'application/pdf', createTime: new Date().toISOString() },
      ]),
    [category],
  );

  const upload = useCallback(
    async (file: File) => {
      setReplacement(null);
      setUploading(true);
      setProgress(null);
      setMessage('');
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = await uploadPdf(file, caseId, category, context, setProgress);
        remember(id, bytes);
        registerUpload(id, file.name);
        dispatch({
          type: 'replaceDocument',
          previousAttachmentId: reviewAttachmentId,
          attachmentId: id,
          fileName: file.name,
          at: new Date().toISOString(),
        });
        reload();
        setMessage('PDF attached to this case.');
        return true;
      } catch {
        setMessage('Upload failed. Please try again.');
        return false;
      } finally {
        setUploading(false);
        setProgress(null);
      }
    },
    [caseId, category, context, dispatch, registerUpload, reload, remember, reviewAttachmentId],
  );

  /* Validates the chosen file. A replacement of an existing review waits for confirmReplace(). */
  const requestUpload = useCallback(
    (file: File) => {
      if (!isPdfFile(file)) {
        setMessage('Choose a PDF file.');
        return;
      }
      if (!caseId || !enabled) {
        setMessage('Save the case and map an annotations property before uploading.');
        return;
      }
      if (!review.editable) {
        setMessage('This review cannot be changed right now.');
        return;
      }
      if (reviewAttachmentId || highlightCount) {
        setReplacement(file);
        return;
      }
      void upload(file);
    },
    [caseId, enabled, highlightCount, review.editable, reviewAttachmentId, upload],
  );

  const confirmReplace = useCallback(
    () => (replacement ? upload(replacement) : Promise.resolve(false)),
    [replacement, upload],
  );
  const cancelReplace = useCallback(() => setReplacement(null), []);

  return {
    selection: annotatedAttachment && selection.kind === 'missing' ? ({ kind: 'none' } as const) : selection,
    shownAttachment,
    annotatedAvailable: annotatedAttachment !== null,
    registerUpload,
    pdf,
    listStatus: attachments.status,
    uploading,
    progress,
    replacement,
    message,
    setMessage,
    requestUpload,
    confirmReplace,
    cancelReplace,
  };
};
