import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { annotatedFileName, deleteAttachment, uploadPdf } from '../attachments';
import { emptyReview, fingerprint, getAnnotatedFile, mergeEmbedded, type Highlight } from '../review-model';
import type { ReviewStore } from './useReviewStore';

/* Waits for a pause in the changes, so that a series of comments gives one new file. */
export const ANNOTATE_DELAY_MS = 1500;

export type AnnotateStatus = 'idle' | 'saving' | 'saved' | 'error';

type Snapshot = {
  needed: boolean;
  bytes: Uint8Array | null;
  highlights: Highlight[];
  content: string;
  reviewId: string;
  fileName: string;
  previousId: string;
  previousAt: string;
  caseId: string;
  context: string;
  category: string;
};

/*
 * Keeps an annotated copy of the PDF on the case that contains every saved highlight and
 * comment. Pega cannot replace the content of an attachment, so each update attaches a new
 * file, records it in the review and then deletes the copy it replaces.
 *
 * The review JSON is always saved first (see useReviewStore). The file is written only from
 * saved data, so a failure here never loses a change: the copy is out of date until the
 * next attempt, which also happens when the case is opened again.
 */
export const useAnnotatedPdf = ({
  review,
  bytes,
  embedded,
  annotatedAvailable,
  registerUpload,
  caseId,
  context,
  category,
}: {
  review: ReviewStore;
  bytes: Uint8Array | null;
  embedded: Highlight[] | null;
  annotatedAvailable: boolean;
  registerUpload: (id: string, fileName: string) => void;
  caseId: string;
  context: string;
  category: string;
}) => {
  const { document, dispatch, editable, mode, unsavedCount } = review;
  const highlights = useMemo(() => (document ? mergeEmbedded(document, embedded ?? []) : []), [document, embedded]);
  const content = useMemo(() => fingerprint(highlights), [highlights]);
  const contentInFile = useMemo(() => fingerprint(mergeEmbedded(emptyReview(), embedded ?? [])), [embedded]);
  const annotated = document ? getAnnotatedFile(document) : null;
  const upToDate = content === (annotatedAvailable && annotated ? annotated.fingerprint : contentInFile);
  const outdated = Boolean(bytes && embedded && document?.attachmentId && !upToDate);
  const needed = outdated && editable && unsavedCount === 0;

  const [status, setStatus] = useState<AnnotateStatus>('idle');
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  // Declared before the timer effect, so that its cleanup sees that the widget was removed.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const snapshot: Snapshot = {
    needed,
    bytes,
    highlights,
    content,
    reviewId: document?.attachmentId ?? '',
    fileName: document?.fileName ?? '',
    previousId: annotated?.attachmentId ?? '',
    previousAt: annotated?.at ?? '',
    caseId,
    context,
    category,
  };
  const latestRef = useRef(snapshot);
  useEffect(() => {
    latestRef.current = snapshot;
  });
  // Copies created by this component that may have been replaced.
  const copiesRef = useRef(new Set<string>());

  const save = useCallback(async () => {
    const current = latestRef.current;
    if (runningRef.current || !current.needed || !current.bytes) return;
    runningRef.current = true;
    setStatus('saving');
    try {
      const { writeAnnotations } = await import('../pdf-annotations');
      const result = await writeAnnotations(current.bytes, current.highlights);
      // The latest copy wins by time; stay after the previous one if its clock was ahead.
      const at = new Date(Math.max(Date.now(), (Date.parse(current.previousAt) || 0) + 1)).toISOString();
      const name = annotatedFileName(current.fileName, at);
      const file = new File([result as BlobPart], name, { type: 'application/pdf' });
      const id = await uploadPdf(file, current.caseId, current.category, current.context);
      copiesRef.current.add(id);
      if (current.previousId) copiesRef.current.add(current.previousId);
      registerUpload(id, name);
      const recorded = dispatch({
        type: 'setAnnotatedFile',
        attachmentId: current.reviewId,
        annotated: { attachmentId: id, fingerprint: current.content, at },
      });
      if (!recorded) throw new Error('The review became read-only.');
      setStatus('saved');
    } catch (error) {
      console.info('[PdfReview] The annotated PDF was not saved:', error instanceof Error ? error.message : error);
      setStatus('error');
    } finally {
      runningRef.current = false;
    }
  }, [dispatch, registerUpload]);

  // After a failure, wait for another change or for the user to retry.
  const failedContentRef = useRef('');
  useEffect(() => {
    if (status === 'error') failedContentRef.current = latestRef.current.content;
  }, [status]);

  useEffect(() => {
    if (!needed || status === 'saving') return undefined;
    if (status === 'error' && failedContentRef.current === content) return undefined;
    const timer = window.setTimeout(() => void save(), ANNOTATE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      // Leaving the case during the pause: save now instead of dropping the update.
      if (!mountedRef.current) void save();
    };
  }, [content, needed, save, status]);

  // Delete replaced copies only once the saved review refers to the new one. In form mode the
  // review is not on the server until the form is submitted, so nothing is deleted.
  useEffect(() => {
    if (mode !== 'case' || !document || !annotated || unsavedCount > 0 || status !== 'saved') return;
    const references = JSON.stringify(document);
    [...copiesRef.current]
      .filter((id) => !references.includes(JSON.stringify(id)))
      .forEach((id) => {
        copiesRef.current.delete(id);
        // Not being allowed to delete only leaves an extra older copy on the case.
        deleteAttachment(id, context, caseId).catch(() => undefined);
      });
  }, [annotated, caseId, context, document, mode, status, unsavedCount]);

  const busy = status === 'saving' || (needed && status !== 'error');
  useEffect(() => {
    if (!busy) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  return { highlights, outdated, busy, failed: status === 'error' && outdated, retry: save };
};
