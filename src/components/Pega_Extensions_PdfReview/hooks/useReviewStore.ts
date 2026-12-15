import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyOperations,
  getHighlights,
  parseReview,
  serializeReview,
  type RejectedOperation,
  type ReviewOperation,
} from '../review-model';
import { describeSaveError, type ReviewPersistence } from '../review-persistence';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

class UnreadableReviewError extends Error {}

/*
 * Owns the review data shown by the widget.
 *
 * What the user sees = last saved review + operations that are not saved yet.
 * Saves run one at a time; each save re-applies the pending operations to the
 * latest stored review (see ReviewPersistence.commit), so a slow save, a retry or a
 * concurrent reviewer cannot cause an older copy to overwrite newer data.
 */
export const useReviewStore = ({
  storedValue,
  persistence,
  canEdit,
}: {
  storedValue: unknown;
  persistence: ReviewPersistence | null;
  canEdit: boolean;
}) => {
  const [baseRaw, setBaseRaw] = useState<unknown>(storedValue);
  const [pending, setPending] = useState<ReviewOperation[]>([]);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState('');
  // Reasons why changes could not be applied to the stored review in the last save.
  const [notice, setNotice] = useState<string[]>([]);
  const pendingRef = useRef<ReviewOperation[]>([]);
  // Operations already saved in this session. They are replayed with every save: they are
  // idempotent, so this costs nothing when the stored copy already contains them, and it
  // restores them when the copy read back is older than what was written (for example a
  // client store that did not take the previous write). Removals are last-writer-wins by
  // timestamp, so a replay never reverts a newer change.
  const savedRef = useRef<ReviewOperation[]>([]);
  const inFlightRef = useRef(false);
  const persistenceRef = useRef(persistence);
  useEffect(() => {
    persistenceRef.current = persistence;
  }, [persistence]);

  // Follow the case value when Pega refreshes it (for example after a case reload).
  useEffect(() => {
    setBaseRaw(storedValue);
  }, [storedValue]);

  const parsed = useMemo(() => parseReview(baseRaw), [baseRaw]);
  const document = useMemo(
    () => (parsed.status === 'invalid' ? null : applyOperations(parsed.document, pending).document),
    [parsed, pending],
  );
  const highlights = useMemo(() => (document ? getHighlights(document) : []), [document]);
  const editable = canEdit && parsed.status !== 'invalid' && persistence !== null;

  // Saves pending operations one batch at a time until none are left.
  const flush = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      while (pendingRef.current.length && persistenceRef.current) {
        setSaveStatus('saving');
        const batch = pendingRef.current.slice();
        let rejected: RejectedOperation[] = [];
        const saved = await persistenceRef.current.commit((latestRaw) => {
          const latest = parseReview(latestRaw);
          if (latest.status === 'invalid') throw new UnreadableReviewError(latest.reason);
          const result = applyOperations(latest.document, [...savedRef.current, ...batch]);
          rejected = result.rejected.filter((item) => batch.includes(item.operation));
          return serializeReview(result.document);
        });
        const applied = batch.filter((operation) => !rejected.some((item) => item.operation === operation));
        savedRef.current = [...savedRef.current, ...applied];
        pendingRef.current = pendingRef.current.filter((operation) => !batch.includes(operation));
        setPending(pendingRef.current);
        setBaseRaw(saved);
        setSaveError('');
        setNotice([...new Set(rejected.map((item) => item.reason))]);
        setSaveStatus('saved');
      }
    } catch (error) {
      setSaveStatus('error');
      setSaveError(
        error instanceof UnreadableReviewError
          ? 'The stored review could not be read, so it was not overwritten.'
          : describeSaveError(error),
      );
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  /* Records a change and saves it. Returns false when the review cannot be edited. */
  const dispatch = useCallback(
    (operation: ReviewOperation) => {
      if (!editable) return false;
      pendingRef.current = [...pendingRef.current, operation];
      setPending(pendingRef.current);
      void flush();
      return true;
    },
    [editable, flush],
  );

  // Warn before the browser tab closes while changes are still unsaved.
  const hasUnsaved = pending.length > 0;
  useEffect(() => {
    if (!hasUnsaved) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsaved]);

  return {
    status: parsed.status,
    invalidReason: parsed.status === 'invalid' ? parsed.reason : '',
    document,
    highlights,
    editable,
    mode: persistence?.mode ?? null,
    dispatch,
    retry: flush,
    saveStatus,
    saveError,
    notice,
    unsavedCount: pending.length,
  };
};

export type ReviewStore = ReturnType<typeof useReviewStore>;
