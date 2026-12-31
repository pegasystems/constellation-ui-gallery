import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getMappedKey } from '../shared/utils';
import {
  applyOperations,
  type Box,
  compactBoxes,
  createHighlightCache,
  createId,
  emptyReview,
  findDuplicate,
  findMatches,
  fingerprint,
  getAnnotatedFile,
  getArchive,
  getHighlights,
  type Highlight,
  importOperations,
  loadSearchPage,
  locateHighlight,
  mergeEmbedded,
  normalizeQuery,
  type Operator,
  parseReview,
  type ReviewComment,
  type ReviewDocument,
  type ReviewOperation,
  type SearchMatch,
  serializeReview,
  threadId,
  type Translate,
} from './utils';
import {
  annotatedFileName,
  attachmentId,
  attachmentName,
  type CaseAttachment,
  copyTime,
  deleteAttachment,
  describeSaveError,
  downloadPdf,
  type EditAccess,
  FinalSaveError,
  httpStatus,
  isCopyOf,
  isCurrentAssignee,
  isPdfFile,
  isRefusedForGood,
  isReviewersTurn,
  listCaseAttachments,
  NotLinkedError,
  refusalStatus,
  ReplacementRefusedError,
  requestEditAccess,
  type ReviewPersistence,
  type SaveMode,
  type SaveToFile,
  selectAttachment,
  uploadPdf,
} from './case-api';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
/* A change that could not be applied. `text` is the comment it held, so that it can be copied. */
export type Notice = { reason: string; text?: string };

/* A failed save is tried again after 5 s, then 10 s, 20 s and so on. */
const RETRY_MS = 5000;
const MAX_RETRY_MS = 60000;

/*
 * Bookkeeping by the widget itself: which PDF the review belongs to and where its annotated
 * copy is. It is not a contribution of a reviewer, so it does not depend on whose turn it is.
 */
const isBookkeeping = ({ type }: ReviewOperation) =>
  type === 'bindDocument' || type === 'replaceDocument' || type === 'setAnnotatedFile';

const NONE: ReviewOperation[] = [];

class UnreadableReviewError extends FinalSaveError {}

const toNotice = (operation: ReviewOperation, reason: string): Notice =>
  operation.type === 'addComment' ? { reason, text: operation.comment.body } : { reason };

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
  canMaintain = canEdit,
  carried = NONE,
}: {
  storedValue: unknown;
  persistence: ReviewPersistence | null;
  /* The operator may add to the review now. */
  canEdit: boolean;
  /* The widget may keep the PDF of the review up to date, also when it is not the operator's turn. */
  canMaintain?: boolean;
  /* Saved changes that the case property lacks; see useReviewCopies. */
  carried?: ReviewOperation[];
}) => {
  const [baseRaw, setBaseRaw] = useState<unknown>(storedValue);
  const [pending, setPending] = useState<ReviewOperation[]>([]);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState('');
  // Changes that could not be applied to the stored review. Shown until the user dismisses them.
  const [notices, setNotices] = useState<Notice[]>([]);
  const addNotices = useCallback(
    (added: Notice[]) => setNotices((current) => (added.length ? [...current, ...added] : current)),
    [],
  );
  const dismissNotices = useCallback(() => setNotices([]), []);
  // Number of failed attempts in a row, or null when trying again does not help.
  const [failures, setFailures] = useState<number | null>(0);
  const pendingRef = useRef<ReviewOperation[]>([]);
  // Operations already saved in this session. They are replayed with every save: they are
  // idempotent, so this costs nothing when the stored copy already contains them, and it
  // restores them when the copy read back is older than what was written (for example a
  // client store that did not take the previous write). Removals are last-writer-wins by
  // timestamp, so a replay never reverts a newer change.
  const savedRef = useRef<ReviewOperation[]>([]);
  const inFlightRef = useRef(false);
  // True after a failure that trying again does not solve.
  const hopelessRef = useRef(false);
  const persistenceRef = useRef(persistence);
  useEffect(() => {
    persistenceRef.current = persistence;
  }, [persistence]);

  const carriedRef = useRef(carried);
  useEffect(() => {
    carriedRef.current = carried;
  }, [carried]);

  // Follow the case value when Pega refreshes it (for example after a case reload).
  useEffect(() => {
    setBaseRaw(storedValue);
  }, [storedValue]);

  const parsed = useMemo(() => parseReview(baseRaw), [baseRaw]);
  const document = useMemo(
    () => (parsed.status === 'invalid' ? null : applyOperations(parsed.document, [...carried, ...pending]).document),
    [carried, parsed, pending],
  );
  const highlights = useMemo(() => (document ? getHighlights(document) : []), [document]);
  const writable = parsed.status !== 'invalid' && persistence !== null;
  const editable = canEdit && writable;
  // Submitting the step ends the operator's turn, and may close the case, while the annotated
  // PDF is still being made. Work that was started in this session is always completed.
  const [contributed, setContributed] = useState(false);
  const maintainable = writable && (canMaintain || contributed);

  // Saves pending operations one batch at a time until none are left.
  const flush = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      while (pendingRef.current.length && persistenceRef.current) {
        setSaveStatus('saving');
        const pause = persistenceRef.current.pause?.() ?? 0;
        if (pause) {
          await new Promise((resolve) => {
            window.setTimeout(resolve, pause);
          });
        }
        const batch = pendingRef.current.slice();
        const carriedNow = (await persistenceRef.current.prepare?.()) ?? carriedRef.current;
        const operations = [...carriedNow, ...savedRef.current, ...batch];
        const transform = (latestRaw: unknown) => {
          const latest = parseReview(latestRaw);
          if (latest.status === 'invalid') throw new UnreadableReviewError(latest.reason);
          return serializeReview(applyOperations(latest.document, operations).document);
        };
        const saved = await persistenceRef.current.commit(transform, operations, batch);
        // Operations are idempotent: one that still does not fit the saved review was not applied.
        const result = parseReview(saved);
        const rejected = result.status === 'invalid' ? [] : applyOperations(result.document, batch).rejected;
        const applied = batch.filter((operation) => !rejected.some((item) => item.operation === operation));
        savedRef.current = [...savedRef.current, ...applied];
        pendingRef.current = pendingRef.current.filter((operation) => !batch.includes(operation));
        setPending(pendingRef.current);
        setBaseRaw(saved);
        setSaveError('');
        hopelessRef.current = false;
        setFailures(0);
        addNotices(rejected.map(({ operation, reason }) => toNotice(operation, reason)));
        setSaveStatus('saved');
      }
    } catch (error) {
      if (error instanceof ReplacementRefusedError) {
        // Keep the review on the present PDF. What was added to the new one has no place to go.
        const replaced = pendingRef.current.flatMap((item) =>
          item.type === 'replaceDocument' ? item.attachmentId : [],
        );
        const dropped = pendingRef.current.filter((item) => replaced.includes(item.attachmentId));
        pendingRef.current = pendingRef.current.filter((item) => !dropped.includes(item));
        setPending(pendingRef.current);
        addNotices([
          { reason: error.message },
          ...dropped.filter(({ type }) => type === 'addComment').map((item) => toNotice(item, error.message)),
        ]);
        setSaveStatus(pendingRef.current.length ? 'error' : 'idle');
      } else {
        setSaveStatus('error');
      }
      const canRetry =
        error instanceof ReplacementRefusedError ||
        (!(error instanceof FinalSaveError) && refusalStatus(error) === undefined);
      hopelessRef.current = !canRetry;
      setFailures((current) => (canRetry ? (current ?? 0) + 1 : null));
      setSaveError(
        error instanceof UnreadableReviewError
          ? 'The stored review could not be read, so it was not overwritten.'
          : describeSaveError(error),
      );
    } finally {
      inFlightRef.current = false;
    }
  }, [addNotices]);

  // Try again by itself, and at once when the connection returns.
  useEffect(() => {
    if (saveStatus !== 'error' || !failures) return undefined;
    const retry = () => void flush();
    const timer = window.setTimeout(retry, Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (failures - 1)));
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [failures, flush, saveStatus]);

  // Leaving the case inside Pega: one more attempt for changes whose save failed.
  useEffect(
    () => () => {
      if (pendingRef.current.length && !hopelessRef.current) void flush();
    },
    [flush],
  );

  /* Records a change and saves it. Returns false when the review cannot be edited. */
  const dispatch = useCallback(
    (operation: ReviewOperation) => {
      const bookkeeping = isBookkeeping(operation);
      if (!editable && !(bookkeeping && maintainable)) return false;
      if (!bookkeeping) setContributed(true);
      pendingRef.current = [...pendingRef.current, operation];
      setPending(pendingRef.current);
      void flush();
      return true;
    },
    [editable, flush, maintainable],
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
    maintainable,
    mode: persistence?.mode ?? null,
    dispatch,
    retry: flush,
    saveStatus,
    saveError,
    notices,
    dismissNotices,
    unsavedCount: pending.length,
  };
};

export type ReviewStore = ReturnType<typeof useReviewStore>;

/*
 * Asks Pega whether this operator can save the case. Needed when Edit details is not among the
 * listed actions, as on a closed case: the action can often be run all the same. `null` while
 * the answer is not known.
 */
export const useEditAccess = (caseId: string, context: string, enabled: boolean) => {
  const [access, setAccess] = useState<EditAccess | null>(null);
  useEffect(() => {
    setAccess(null);
    if (!enabled || !caseId) return undefined;
    let active = true;
    void requestEditAccess(caseId, context).then((answer) => {
      if (active) setAccess(answer);
    });
    return () => {
      active = false;
    };
  }, [caseId, context, enabled]);
  return access;
};

/* What this operator may do with the review of the case, from what Pega reports about both. */
export const useReviewAccess = ({
  pConnect,
  caseId,
  mode,
  editingEnabled,
  restrictToAssignee,
  operator,
}: {
  pConnect: typeof PConnect;
  caseId: string;
  mode: SaveMode;
  /* False when the widget is configured as read-only. */
  editingEnabled: boolean;
  /* While a step of the case is open, only its reviewer can add to the review. */
  restrictToAssignee: boolean;
  operator: Operator | null;
}) => {
  const { CASE_INFO, AVAILABLEACTIONS, ASSIGNMENTS } = PCore.getConstants().CASE_INFO;
  const caseStatus: string = pConnect.getValue(CASE_INFO)?.status ?? '';
  const availableActions = pConnect.getValue(AVAILABLEACTIONS);
  const assignments = pConnect.getValue(ASSIGNMENTS);

  // In case mode, changes are saved with the case's Edit details action. When Pega lists
  // the actions this operator may run on the case and Edit details is not among them (as on a
  // closed case), Pega is asked whether it accepts the save all the same. When the list is not
  // available, the server decides on save.
  const listsEditDetails =
    mode === 'form' ||
    !Array.isArray(availableActions) ||
    availableActions.some((action: { ID?: string }) => action?.ID === getMappedKey('pyUpdateCaseDetails'));
  const editAccess = useEditAccess(caseId, pConnect.getContextName(), editingEnabled && !listsEditDetails);
  const mayEditCase = listsEditDetails || editAccess?.allowed === true;

  const isResolved = /^Resolved/i.test(caseStatus);
  const isClosed = isResolved || (Array.isArray(availableActions) && availableActions.length === 0);
  // Pega may refuse Edit details once the work on a case is done, although the review goes on.
  // The changes are then saved in the annotated PDF, if Pega accepts attachments.
  const isWorkDone =
    isClosed || (Array.isArray(assignments) && (assignments.length === 0 || isCurrentAssignee(assignments, operator)));
  const maySaveInFile = mode === 'case' && Boolean(caseId) && isWorkDone;
  const isTheirTurn = !restrictToAssignee || isResolved || isReviewersTurn(assignments, operator);
  const maySave = editingEnabled && (mayEditCase || maySaveInFile);

  return {
    caseStatus,
    isResolved,
    /* True when no more work is possible on the case. */
    isClosed,
    mayEditCase,
    maySaveInFile,
    isRefused: isRefusedForGood(editAccess, isClosed),
    canMaintain: editingEnabled && mayEditCase,
    canEdit: maySave && isTheirTurn,
    /* The review could be changed, but another reviewer's step is open. */
    waitsForOthers: maySave && !isTheirTurn,
    /* The answer of Pega when it does not allow this operator to change the case. */
    refusal: editingEnabled && !maySaveInFile && !listsEditDetails && editAccess?.allowed === false ? editAccess : null,
  };
};

export type ReviewAccess = ReturnType<typeof useReviewAccess>;

/* `failure` is the HTTP status of a failed list, or 0 when there is none. */
type ListState = { status: 'idle' | 'loading' | 'ready' | 'error'; items: CaseAttachment[]; failure?: number };

/* Written to the console so that an administrator can tell a refused request from a network block. */
export const logFailure = (what: string, error: unknown) => {
  console.warn('[PDFReviewer] ' + what, {
    status: httpStatus(error),
    message: error instanceof Error ? error.message : String(error),
  });
};

/* Lists the case attachments. Pass an empty caseId to skip loading. */
export const useCaseAttachments = (caseId: string, context: string) => {
  const [state, setState] = useState<ListState>({ status: 'idle', items: [] });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!caseId) {
      setState({ status: 'idle', items: [] });
      return undefined;
    }
    let active = true;
    // A reload keeps showing the current list until the new one arrives.
    setState((current) => (current.status === 'ready' ? current : { ...current, status: 'loading' }));
    listCaseAttachments(caseId, context)
      .then((items) => {
        if (active) setState({ status: 'ready', items });
      })
      .catch((error: unknown) => {
        if (!active) return;
        logFailure('The case attachments could not be listed.', error);
        setState({ status: 'error', items: [], failure: httpStatus(error) ?? 0 });
      });
    return () => {
      active = false;
    };
  }, [caseId, context, version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { ...state, reload };
};

type BytesState = {
  id: string;
  bytes: Uint8Array | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  denied?: boolean;
};

/*
 * Downloads the PDF for an attachment ID. Only the most recent file is kept in memory;
 * `remember` lets a just-uploaded file be shown without downloading it again, and `loaded` a
 * file that was already downloaded for another reason.
 */
export const usePdfBytes = (id: string, context: string, loaded: { id: string; bytes: Uint8Array } | null = null) => {
  const cacheRef = useRef<{ id: string; bytes: Uint8Array } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<BytesState>({ id: '', bytes: null, status: 'idle' });

  useEffect(() => {
    if (!id) {
      setState({ id: '', bytes: null, status: 'idle' });
      return undefined;
    }
    if (loaded?.id === id && cacheRef.current?.id !== id) cacheRef.current = loaded;
    if (cacheRef.current?.id === id) {
      setState({ id, bytes: cacheRef.current.bytes, status: 'ready' });
      return undefined;
    }
    let active = true;
    setState({ id, bytes: null, status: 'loading' });
    downloadPdf(id, context)
      .then((bytes) => {
        if (!active) return;
        cacheRef.current = { id, bytes };
        setState({ id, bytes, status: 'ready' });
      })
      .catch((error: unknown) => {
        if (!active) return;
        logFailure('The PDF could not be downloaded.', error);
        setState({ id, bytes: null, status: 'error', denied: httpStatus(error) === 403 });
      });
    return () => {
      active = false;
    };
  }, [attempt, id, context, loaded]);

  const remember = useCallback((rememberedId: string, bytes: Uint8Array) => {
    cacheRef.current = { id: rememberedId, bytes };
  }, []);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  return { ...state, remember, reload };
};

/* `time` is the time in the file name. It only gives the order: two copies can have the same. */
type Copy = { id: string; time: string; bytes: Uint8Array };
type CopiesState = {
  ready: boolean;
  newest: Copy | null;
  carried: ReviewOperation[];
  /* Copies that could not be read. They may hold comments that are not shown. */
  unread: number;
  denied: boolean;
  /* True once a change of this visit was saved in a file instead of in the case. */
  savedInFile: boolean;
  /* True when the case does not list a saved file in a way that will be recognized later. */
  unconfirmed: boolean;
};
type OpenFile = { bytes: Uint8Array | null; registerUpload: (id: string, name: string) => void };

const NOT_READY: CopiesState = {
  ready: false,
  newest: null,
  carried: [],
  unread: 0,
  denied: false,
  savedInFile: false,
  unconfirmed: false,
};
const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_DELAY_MS = 2000;
const describe = (error: unknown) => (error instanceof Error ? error.message : error);

const union = (...lists: ReviewOperation[][]) => {
  const unique = new Map<string, ReviewOperation>();
  lists.flat().forEach((operation) => {
    const key = JSON.stringify(operation);
    if (!unique.has(key)) unique.set(key, operation);
  });
  return [...unique.values()];
};

/*
 * Changes that are stored in the annotated PDF, because Pega did not let the case be saved.
 *
 * A closed case may refuse its Edit details action and still accept attachments. The review is
 * then saved by attaching a new annotated copy. Besides the annotations, that file holds the
 * changes that the case property lacks ("carried"). The review shown is the case property plus
 * the carried changes of all newer copies. Changes are idempotent, so two reviewers who save at
 * the same time do not lose anything. Before each save in the case, the copies that were added
 * meanwhile are read too, so that the property receives those changes.
 *
 * Every newer copy is read; none is skipped because another file says that it is included.
 * Anyone who can attach a file could otherwise hide the comments of someone else.
 */
export const useReviewCopies = ({
  storedValue,
  attachments,
  listStatus,
  caseId,
  context,
  category,
}: {
  storedValue: unknown;
  attachments: CaseAttachment[];
  listStatus: 'idle' | 'loading' | 'ready' | 'error';
  caseId: string;
  context: string;
  category: string;
}) => {
  const [state, setState] = useState<CopiesState>(NOT_READY);
  const stored = useMemo(() => {
    const parsed = parseReview(storedValue);
    return parsed.status === 'invalid' ? null : parsed.document;
  }, [storedValue]);
  const fileName = stored?.fileName ?? '';
  const reviewId = stored?.attachmentId ?? '';
  const recorded = stored ? getAnnotatedFile(stored) : null;
  const recordedId = recorded?.attachmentId ?? '';
  const recordedTime = recorded?.at.slice(0, 19) ?? '';
  // When the PDF was last replaced. Older copies with the same name show the previous PDF.
  const replacedTime = stored ? (getArchive(stored)[0]?.archivedAt.slice(0, 19) ?? '') : '';

  // IDs and times of the copies that were read or made here.
  const readRef = useRef(new Map<string, string>());
  const unreadRef = useRef(new Map<string, number | undefined>());
  const carriedRef = useRef<ReviewOperation[]>([]);
  const newestTimeRef = useRef('');
  const madeRef = useRef<string[]>([]);
  // The PDF that is open, set by useReviewAttachment.
  const openFileRef = useRef<OpenFile>({ bytes: null, registerUpload: () => undefined });

  /* Takes over the changes of copies not read yet. Returns the newest of them. */
  const readNewer = useCallback(
    async (items: CaseAttachment[]) => {
      const found = items
        .filter((item) => isCopyOf(item, fileName, category) && copyTime(item) > recordedTime)
        .map((item) => ({ id: attachmentId(item), time: copyTime(item) }))
        .filter(({ id }) => id !== recordedId && !readRef.current.has(id));
      // Keep only the latest PDF buffer. Limit concurrent downloads and parses.
      const operations: ReviewOperation[][] = [];
      let newest: Copy | undefined;
      found.sort((a, b) => a.time.localeCompare(b.time));
      for (let start = 0; start < found.length; start += 3) {
        const batch = await Promise.all(
          found.slice(start, start + 3).map(async ({ id, time }) => {
            try {
              const bytes = await downloadPdf(id, context);
              const { readCarried } = await import('./pdf-annotations');
              const carried = await readCarried(bytes);
              unreadRef.current.delete(id);
              const isOfThisPdf = carried.reviewId && reviewId ? carried.reviewId === reviewId : time > replacedTime;
              // Only our own copies can become candidates for cleanup.
              readRef.current.set(id, isOfThisPdf ? time : '');
              return isOfThisPdf ? { id, time, bytes, operations: carried.operations } : null;
            } catch (error) {
              // For example a copy that was deleted meanwhile. It is tried again before the next save.
              const status = httpStatus(error);
              console.info(
                '[PDFReviewer] An annotated PDF could not be read:',
                status ?? 'invalid or unavailable file',
              );
              unreadRef.current.set(id, status);
              return null;
            }
          }),
        );
        for (const copy of batch) {
          if (!copy) continue;
          operations.push(copy.operations);
          newest = copy;
        }
      }
      carriedRef.current = union(...operations, carriedRef.current);
      if (!newest) return null;
      if (newest.time > newestTimeRef.current) newestTimeRef.current = newest.time;
      return { id: newest.id, time: newest.time, bytes: newest.bytes };
    },
    [category, context, fileName, recordedId, recordedTime, replacedTime, reviewId],
  );

  // The copies are read when the case is opened. When the attachment list cannot be read, the
  // widget does not wait for the copies; they are read once a reload of the list succeeds.
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    if (listStatus === 'error') {
      setState((current) => (current.ready ? current : { ...current, ready: true }));
      return;
    }
    if (listStatus !== 'ready') return;
    startedRef.current = true;
    const finish = (newest: Copy | null) => {
      setState((current) => ({
        ...current,
        ready: true,
        newest,
        carried: carriedRef.current,
        unread: unreadRef.current.size,
        denied: [...unreadRef.current.values()].includes(403),
      }));
    };
    readNewer(attachments).then(finish, (error: unknown) => {
      console.info('[PDFReviewer] The annotated PDFs could not be read:', describe(error));
      finish(null);
    });
  }, [attachments, listStatus, readNewer]);

  const publish = useCallback((change: Partial<CopiesState> = {}) => {
    setState((current) => ({
      ...current,
      carried: carriedRef.current,
      unread: unreadRef.current.size,
      denied: [...unreadRef.current.values()].includes(403),
      ...change,
    }));
  }, []);

  /* Reads the copies others added since. Used before every save in the case. */
  const takeOver = useCallback(async () => {
    const before = carriedRef.current.length;
    const unreadBefore = unreadRef.current.size;
    try {
      await readNewer(await listCaseAttachments(caseId, context));
    } catch (error) {
      console.info('[PDFReviewer] The annotated PDFs could not be listed:', describe(error));
    }
    if (carriedRef.current.length !== before || unreadBefore || unreadRef.current.size) publish();
    return carriedRef.current;
  }, [caseId, context, publish, readNewer]);

  const markOwn = useCallback((id: string) => {
    readRef.current.set(id, '');
  }, []);

  /* Checks that the case lists the file so that the next reviewer will find it. */
  const confirm = useCallback(
    async (name: string, time: string) => {
      const isListed = async () =>
        (await listCaseAttachments(caseId, context)).some(
          (item) => isCopyOf(item, name, category) && copyTime(item) === time,
        );
      try {
        if (await isListed()) return;
        await new Promise((resolve) => {
          window.setTimeout(resolve, LIST_DELAY_MS);
        });
        if (!(await isListed())) publish({ unconfirmed: true });
      } catch (error) {
        // The list could not be read: that says nothing about how Pega lists the file.
        console.info(
          '[PDFReviewer] The saved annotated PDF could not be checked:',
          httpStatus(error) ?? describe(error),
        );
      }
    },
    [caseId, category, context, publish],
  );

  const saveToFile = useCallback<SaveToFile>(
    async (latestRaw, operations, added) => {
      const parsed = parseReview(latestRaw);
      if (parsed.status === 'invalid') throw new FinalSaveError(parsed.reason);
      if (added.some(({ type }) => type === 'replaceDocument')) {
        throw new ReplacementRefusedError('The PDF of a closed case cannot be replaced.');
      }
      const keep = (list: ReviewOperation[], change: Partial<CopiesState> = {}) => {
        carriedRef.current = list;
        publish(change);
        return serializeReview(applyOperations(parsed.document, list).document);
      };
      // Where the PDFs are needs no file of its own: they are found again by name.
      if (added.every(({ type }) => type === 'bindDocument' || type === 'setAnnotatedFile')) {
        return keep(union(carriedRef.current, operations));
      }
      // Include what others saved since this case was opened.
      const latest = await readNewer(await listCaseAttachments(caseId, context));
      const base = latest?.bytes ?? openFileRef.current.bytes;
      if (!base) throw new Error('The PDF is not open, so the changes cannot be saved in it.');
      const all = union(carriedRef.current, operations);
      const { document } = applyOperations(parsed.document, all);
      const { readAnnotations, writeAnnotations } = await import('./pdf-annotations');
      const highlights = mergeEmbedded(document, await readAnnotations(base));
      // File names hold seconds: the new copy must come at least one after the previous ones.
      const previous = [newestTimeRef.current, getAnnotatedFile(document)?.at.slice(0, 19) ?? '']
        .map((time) => (time ? Date.parse(time + 'Z') : 0))
        .reduce((a, b) => Math.max(a, b), 0);
      const at = new Date(Math.max(Date.now(), previous + 1000)).toISOString();
      const bytes = await writeAnnotations(base, highlights, {
        reviewId: document.attachmentId,
        operations: all.filter(({ type }) => type !== 'setAnnotatedFile'),
      });
      const name = annotatedFileName(document.fileName, at);
      const file = new File([bytes as BlobPart], name, { type: 'application/pdf' });
      let id: string;
      try {
        id = await uploadPdf(file, caseId, category, context);
      } catch (error) {
        console.info('[PDFReviewer] The annotated PDF was not attached:', refusalStatus(error) ?? describe(error));
        if (refusalStatus(error) === undefined) throw error;
        throw new FinalSaveError(
          'Pega does not allow changes to this closed case, neither to its details nor to its attachments.',
        );
      }
      const time = at.slice(0, 19);
      // Copies read here are part of the new file. Those of the last day are kept, because a file
      // list may still show them; see useAnnotatedPdf. Of this visit, the last two are kept.
      const limit = new Date(Date.now() - DAY_MS).toISOString();
      const old = [...readRef.current].filter(([, copy]) => copy && copy < limit).map(([copy]) => copy);
      madeRef.current = [...madeRef.current, id];
      const obsolete = [...old, ...madeRef.current.splice(0, madeRef.current.length - 2)];
      old.forEach((copy) => readRef.current.set(copy, ''));
      markOwn(id);
      newestTimeRef.current = time;
      openFileRef.current.registerUpload(id, name);
      obsolete.forEach((copy) => {
        deleteAttachment(copy, context, caseId).catch((error: unknown) => {
          console.info(
            '[PDFReviewer] An old annotated PDF could not be deleted:',
            httpStatus(error) ?? describe(error),
          );
        });
      });
      void confirm(document.fileName, time);
      return keep(
        [
          ...all,
          {
            type: 'setAnnotatedFile',
            attachmentId: document.attachmentId,
            annotated: { attachmentId: id, fingerprint: fingerprint(highlights), at },
          },
        ],
        { savedInFile: true },
      );
    },
    [caseId, category, confirm, context, markOwn, publish, readNewer],
  );

  /* Copies replaced long ago. No page that still lists them is likely to be open. */
  const [limit] = useState(() => new Date(Date.now() - DAY_MS).toISOString());
  const expired = useMemo(
    () =>
      attachments
        .filter((item) => fileName && isCopyOf(item, fileName, category) && attachmentId(item) !== recordedId)
        .filter((item) => copyTime(item) < recordedTime && copyTime(item) < limit)
        .map(attachmentId),
    [attachments, category, fileName, limit, recordedId, recordedTime],
  );

  /*
   * True when a copy holds nothing that `document` lacks, so that it can be deleted. Changes that
   * are missing are taken over: they are shown again and saved with the next change.
   */
  const isRedundant = useCallback(
    async (id: string, document: ReviewDocument) => {
      const { readCarried } = await import('./pdf-annotations');
      const { reviewId: owner, operations } = await readCarried(await downloadPdf(id, context));
      if (owner && owner !== document.attachmentId) return false;
      const applied = applyOperations(document, operations);
      // A change that could not be applied is not in `document`: the copy may be its only record.
      if (applied.rejected.length) return false;
      if (serializeReview(applied.document) === serializeReview(document)) return true;
      carriedRef.current = union(operations, carriedRef.current);
      publish();
      return false;
    },
    [context, publish],
  );

  return { ...state, expired, isRedundant, takeOver, saveToFile, markOwn, openFileRef };
};

export type ReviewCopies = ReturnType<typeof useReviewCopies>;

/*
 * Connects the review to its PDF attachment: chooses which attachment to show,
 * links an unlinked review to it, downloads it, and replaces it on upload.
 */
export const useReviewAttachment = ({
  review,
  attachments,
  copies,
  caseId,
  context,
  category,
  enabled,
}: {
  review: ReviewStore;
  attachments: ReturnType<typeof useCaseAttachments>;
  copies: ReviewCopies;
  caseId: string;
  context: string;
  category: string;
  /* False when no annotations property is configured. */
  enabled: boolean;
}) => {
  const reviewAttachmentId = review.document?.attachmentId ?? '';
  const reviewFileName = review.document?.fileName ?? '';
  const recorded = review.document ? getAnnotatedFile(review.document) : null;
  // A copy that is newer than the one the review refers to: it was saved while the case itself
  // could not be changed.
  const newest = copies.newest && copies.newest.time > (recorded?.at.slice(0, 19) ?? '') ? copies.newest : null;
  const annotatedId = newest ? newest.id : (recorded?.attachmentId ?? '');
  const highlightCount = review.highlights.length;
  // Attachments uploaded in this session. The case attachment list may not include a new
  // upload yet; without this the review would treat its own new PDF as missing.
  const [uploaded, setUploaded] = useState<CaseAttachment[]>([]);
  // Copies that are listed but cannot be downloaded, for example because someone deleted them.
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [deniedId, setDeniedId] = useState('');
  const knownAttachments = useMemo(
    () =>
      [
        ...attachments.items,
        ...uploaded.filter((item) => !attachments.items.some((listed) => attachmentId(listed) === attachmentId(item))),
      ].filter((item) => !unavailable.includes(attachmentId(item))),
    [attachments.items, unavailable, uploaded],
  );
  const listReady =
    copies.ready && (attachments.status === 'ready' || (attachments.status !== 'loading' && uploaded.length > 0));

  // A saved review that cannot be read names no attachment: the newest PDF is then shown
  // read-only, with only the highlights and comments stored in that file.
  const selection = useMemo(
    () =>
      listReady
        ? selectAttachment(
            knownAttachments,
            { attachmentId: reviewAttachmentId, highlightCount, fileName: reviewFileName },
            category,
          )
        : ({ kind: 'none' } as const),
    [category, highlightCount, knownAttachments, listReady, reviewAttachmentId, reviewFileName],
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
  const loaded = useMemo(() => copies.newest && { id: copies.newest.id, bytes: copies.newest.bytes }, [copies.newest]);
  const pdf = usePdfBytes(shownAttachment ? attachmentId(shownAttachment) : '', context, loaded);

  // An annotated copy that cannot be downloaded is skipped: the original PDF is opened instead,
  // and the saved highlights and comments are drawn on it.
  useEffect(() => {
    if (pdf.status !== 'error' || !pdf.id || pdf.id === reviewAttachmentId || pdf.id !== annotatedId) return;
    if (pdf.denied) setDeniedId(pdf.id);
    setUnavailable((current) => (current.includes(pdf.id) ? current : [...current, pdf.id]));
    setOpened(null);
  }, [annotatedId, pdf.denied, pdf.id, pdf.status, reviewAttachmentId]);

  const { dispatch } = review;
  // A review without an attachment ID is linked to the PDF it is first shown with.
  useEffect(() => {
    if (enabled && selection.kind === 'unbound') {
      dispatch({
        type: 'bindDocument',
        attachmentId: attachmentId(selection.attachment),
        fileName: attachmentName(selection.attachment),
      });
    }
  }, [dispatch, enabled, selection]);

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [replacement, setReplacement] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const { remember, reload: reloadPdf } = pdf;
  const { reload } = attachments;
  const { markOwn, openFileRef } = copies;
  /* Makes an attachment added in this session known before the case list includes it. */
  const registerUpload = useCallback(
    (id: string, fileName: string) => {
      markOwn(id);
      setUploaded((current) => [
        ...current,
        { ID: id, category, fileName, mimeType: 'application/pdf', createTime: new Date().toISOString() },
      ]);
    },
    [category, markOwn],
  );

  useEffect(() => {
    openFileRef.current = { bytes: pdf.bytes, registerUpload };
  }, [openFileRef, pdf.bytes, registerUpload]);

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
      } catch (error) {
        logFailure('The PDF could not be uploaded.', error);
        const status = httpStatus(error);
        setMessage(
          error instanceof NotLinkedError
            ? error.message
            : status === 401 || status === 403
              ? 'Pega did not accept the upload. Check attachment access with your administrator.'
              : status === 413
                ? 'The PDF is larger than Pega accepts.'
                : 'Upload failed. Please try again.',
        );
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
    () => (replacement && review.editable ? upload(replacement) : Promise.resolve(false)),
    [replacement, review.editable, upload],
  );
  const cancelReplace = useCallback(() => setReplacement(null), []);

  return {
    selection: annotatedAttachment && selection.kind === 'missing' ? ({ kind: 'none' } as const) : selection,
    shownAttachment,
    // The fingerprint in the review describes the recorded copy, not a newer one.
    // A 403 does not mean the recorded file is missing. Keep its fingerprint
    // so reopening an unchanged review does not upload another identical copy.
    annotatedAvailable: !newest && (annotatedAttachment !== null || deniedId === recorded?.attachmentId),
    copyDenied: Boolean(deniedId && deniedId === annotatedId),
    newestCopyTime: newest?.time ?? '',
    registerUpload,
    pdf,
    listStatus: attachments.status,
    listFailure: attachments.status === 'error' ? (attachments.failure ?? 0) : 0,
    reload: () => {
      setDeniedId('');
      setUnavailable([]);
      setOpened(null);
      reload();
      reloadPdf();
    },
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

export type PdfEngine = typeof import('./pdf-engine');

type PdfDocumentState = {
  document: PDFDocumentProxy | null;
  engine: PdfEngine | null;
  error: string;
  /* Highlights stored in the PDF, or null when its annotations cannot be read or changed. */
  embedded: Highlight[] | null;
};
const EMPTY: PdfDocumentState = { document: null, engine: null, error: '', embedded: null };

const readEmbedded = async (bytes: Uint8Array) => {
  try {
    const { readAnnotations } = await import('./pdf-annotations');
    return await readAnnotations(bytes);
  } catch (error) {
    console.info('[PDFReviewer] PDF annotations are not available:', error instanceof Error ? error.message : error);
    return null;
  }
};

/*
 * Opens PDF bytes with PDF.js and destroys the document when the bytes change or on
 * unmount. PDF.js is imported on demand, so its code is downloaded only when a PDF exists.
 */
export const usePdfDocument = (bytes: Uint8Array | null) => {
  const [state, setState] = useState<PdfDocumentState>(EMPTY);

  useEffect(() => {
    setState(EMPTY);
    if (!bytes) return undefined;
    let active = true;
    let destroy: (() => unknown) | null = null;
    // Both readers work on the file at the same time; the page is shown when both are done.
    const reading = readEmbedded(bytes);
    import('./pdf-engine')
      .then((engine) => {
        if (!active) return undefined;
        // PDF.js may transfer (detach) the buffer it is given; keep the cached bytes intact.
        const loading = engine.loadDocument(bytes.slice());
        destroy = loading.destroy;
        return loading.promise.then(async (document) => {
          const embedded = await reading;
          if (active) setState({ document, engine, error: '', embedded });
        });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({ ...EMPTY, error: error instanceof Error ? error.message : String(error) });
        }
      });
    return () => {
      active = false;
      if (destroy) {
        const release = destroy;
        void Promise.resolve()
          .then(release)
          .catch(() => {
            console.info('[PDFReviewer] PDF.js could not release the previous document.');
          });
      }
    };
  }, [bytes]);

  return state;
};

/* Waits for a pause in the changes, so that a series of comments gives one new file. */
export const ANNOTATE_DELAY_MS = 1500;

type AnnotateStatus = 'idle' | 'saving' | 'saved' | 'error';

type Snapshot = {
  needed: boolean;
  bytes: Uint8Array | null;
  highlights: Highlight[];
  content: string;
  reviewId: string;
  fileName: string;
  previousAt: string;
  caseId: string;
  context: string;
  category: string;
};

/*
 * Keeps an annotated copy of the PDF on the case that contains every saved highlight and
 * comment. Pega cannot replace the content of an attachment, so each update attaches a new
 * file and records it in the review.
 *
 * The file list on the page does not always refresh, so it may still offer a replaced copy, and
 * opening a deleted file fails. The copy that was on the case when it was opened and the copy
 * that was just replaced are therefore kept for a day. Only copies in between, made and replaced
 * during this visit, are deleted at once.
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
  newestCopyTime,
  expired,
  isRedundant,
  registerUpload,
  caseId,
  context,
  category,
}: {
  review: ReviewStore;
  bytes: Uint8Array | null;
  embedded: Highlight[] | null;
  annotatedAvailable: boolean;
  /* Time of a copy that is newer than the one recorded in the review, or ''. */
  newestCopyTime: string;
  /* IDs of copies that were replaced long ago. */
  expired: string[];
  /* Tells whether such a copy holds nothing that the review lacks. */
  isRedundant: (id: string, document: ReviewDocument) => Promise<boolean>;
  registerUpload: (id: string, fileName: string) => void;
  caseId: string;
  context: string;
  category: string;
}) => {
  const { document, dispatch, editable, maintainable, mode, unsavedCount } = review;
  // When the saved review cannot be read, the highlights and comments in the PDF are still shown.
  const [reuse] = useState(createHighlightCache);
  const highlights = useMemo(
    () => reuse(mergeEmbedded(document ?? emptyReview(), embedded ?? [])),
    [document, embedded, reuse],
  );
  const content = useMemo(() => fingerprint(highlights), [highlights]);
  const contentInFile = useMemo(() => fingerprint(mergeEmbedded(emptyReview(), embedded ?? [])), [embedded]);
  const annotated = document ? getAnnotatedFile(document) : null;
  const upToDate = content === (annotatedAvailable && annotated ? annotated.fingerprint : contentInFile);
  const outdated = Boolean(bytes && embedded && document?.attachmentId && !upToDate);
  const needed = outdated && maintainable && unsavedCount === 0;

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
    previousAt: newestCopyTime ? newestCopyTime + 'Z' : (annotated?.at ?? ''),
    caseId,
    context,
    category,
  };
  const latestRef = useRef(snapshot);
  useEffect(() => {
    latestRef.current = snapshot;
  });
  // Copies made during this visit, oldest first.
  const copiesRef = useRef<string[]>([]);
  const deletedRef = useRef(new Set<string>());

  const save = useCallback(async () => {
    const current = latestRef.current;
    if (runningRef.current || !current.needed || !current.bytes) return;
    runningRef.current = true;
    setStatus('saving');
    try {
      const { writeAnnotations } = await import('./pdf-annotations');
      const result = await writeAnnotations(current.bytes, current.highlights, {
        reviewId: current.reviewId,
        operations: [],
      });
      // The latest copy wins by time; stay after the previous one if its clock was ahead.
      const at = new Date(Math.max(Date.now(), (Date.parse(current.previousAt) || 0) + 1000)).toISOString();
      const name = annotatedFileName(current.fileName, at);
      const file = new File([result as BlobPart], name, { type: 'application/pdf' });
      const id = await uploadPdf(file, current.caseId, current.category, current.context);
      copiesRef.current.push(id);
      registerUpload(id, name);
      const recorded = dispatch({
        type: 'setAnnotatedFile',
        attachmentId: current.reviewId,
        annotated: { attachmentId: id, fingerprint: current.content, at },
      });
      if (!recorded) throw new Error('The review became read-only.');
      setStatus('saved');
    } catch (error) {
      console.info('[PDFReviewer] The annotated PDF was not saved:', error instanceof Error ? error.message : error);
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
    // After the operator's turn no more changes follow, so there is nothing to wait for.
    const timer = window.setTimeout(() => void save(), editable ? ANNOTATE_DELAY_MS : 0);
    return () => {
      window.clearTimeout(timer);
      // Leaving the case during the pause: save now instead of dropping the update.
      if (!mountedRef.current) void save();
    };
  }, [content, editable, needed, save, status]);

  // Delete copies only once the saved review refers to the new one. In form mode the
  // review is not on the server until the form is submitted, so nothing is deleted.
  useEffect(() => {
    if (mode !== 'case' || !document || !annotated || unsavedCount > 0 || status !== 'saved') return;
    const references = JSON.stringify(document);
    const remove = async (id: string, check: boolean) => {
      try {
        if (check && !(await isRedundant(id, document))) return;
        await deleteAttachment(id, context, caseId);
      } catch {
        // A copy that cannot be read or deleted stays on the case; it does no harm.
      }
    };
    const own = copiesRef.current.slice(0, -2);
    [...own, ...expired]
      .filter((id) => !deletedRef.current.has(id) && !references.includes(JSON.stringify(id)))
      .forEach((id) => {
        deletedRef.current.add(id);
        void remove(id, !own.includes(id));
      });
  }, [annotated, caseId, context, document, expired, isRedundant, mode, status, unsavedCount]);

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

export type Size = { width: number; height: number };

export const MIN_SCALE = 0.5;
export const MAX_SCALE = 3;
const STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/* Horizontal space the viewer padding and scrollbar take from the page width, in pixels. */
const VIEWER_CHROME = 48;

const clampScale = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

/* The next zoom level above or below the current one. */
export const zoomStep = (scale: number, direction: 1 | -1) => {
  const next =
    direction > 0
      ? STEPS.find((step) => step > scale + 0.001)
      : [...STEPS].reverse().find((step) => step < scale - 0.001);
  return next ?? (direction > 0 ? MAX_SCALE : MIN_SCALE);
};

/* Zoom level of the PDF. It follows the width of the viewer until the user chooses a level. */
export const useViewerScale = (viewerRef: RefObject<HTMLElement>, hasDocument: boolean) => {
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [baseSize, setBaseSize] = useState<Size | null>(null);
  const [viewerWidth, setViewerWidth] = useState(0);

  useEffect(() => {
    const element = viewerRef.current;
    if (!element) return undefined;
    setViewerWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setViewerWidth(element.clientWidth), 150);
    });
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [hasDocument, viewerRef]);

  const fittedScale =
    baseSize && viewerWidth > VIEWER_CHROME
      ? clampScale(Math.floor(((viewerWidth - VIEWER_CHROME) / baseSize.width) * 100) / 100)
      : 1;
  const onScale = useCallback((value: number) => {
    setFitWidth(false);
    setZoom(clampScale(value));
  }, []);
  const onFitWidth = useCallback(() => setFitWidth(true), []);

  return { scale: fitWidth ? fittedScale : zoom, fitWidth, onScale, onFitWidth, setBaseSize };
};

/* Waits for a pause in typing before the document is searched. */
export const SEARCH_DELAY_MS = 250;

/* After this many pages the browser gets time to react, so that typing is never blocked. */
const PAGES_PER_STEP = 10;
const letBrowserReact = () =>
  new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
/* One Latin letter matches almost everything. In other scripts one character can be a word. */
const isTooShort = (query: string) => query.length === 1 && query < '\u0250';

type Result = { status: 'idle' | 'searching' | 'done' | 'error'; matches: SearchMatch[] };
const IDLE: Result = { status: 'idle', matches: [] };

/*
 * Searches the whole document while `open`. The matches are temporary: they disappear when
 * the search is closed and are stored only when the user highlights them.
 */
export const usePdfSearch = (document: PDFDocumentProxy | null, open: boolean) => {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Result>(IDLE);
  // `visit` changes with every step, so that the viewer scrolls even if there is one match.
  const [position, setPosition] = useState({ index: 0, visit: 0 });
  const wanted = normalizeQuery(query);

  useEffect(() => {
    if (!document || !open || !wanted || isTooShort(wanted)) {
      setResult(IDLE);
      return undefined;
    }
    let active = true;
    setResult({ status: 'searching', matches: [] });
    const run = async () => {
      const matches: SearchMatch[] = [];
      for (let page = 1; page <= document.numPages && active; page += 1) {
        const loaded = await loadSearchPage(document, page);
        if (!active) return;
        for (const match of findMatches(loaded, wanted, page)) matches.push(match);
        if (page % PAGES_PER_STEP === 0) {
          await letBrowserReact();
        }
      }
      if (!active) return;
      setPosition((current) => ({ index: 0, visit: current.visit + 1 }));
      setResult({ status: 'done', matches });
    };
    const timer = window.setTimeout(() => {
      // Never present the matches of only some pages as the complete result.
      run().catch(() => {
        if (active) setResult({ status: 'error', matches: [] });
      });
    }, SEARCH_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [document, open, wanted]);

  const { matches, status } = result;
  const step = useCallback(
    (direction: 1 | -1) => {
      if (!matches.length) return;
      setPosition(({ index, visit }) => ({
        index: (index + direction + matches.length) % matches.length,
        visit: visit + 1,
      }));
    },
    [matches],
  );
  const byPage = useMemo(() => {
    const pages = new Map<number, SearchMatch[]>();
    matches.forEach((match) => {
      const known = pages.get(match.page);
      if (known) known.push(match);
      else pages.set(match.page, [match]);
    });
    return pages;
  }, [matches]);

  return {
    query,
    setQuery,
    isTooShort: isTooShort(wanted),
    status,
    matches,
    byPage,
    index: position.index,
    visit: position.visit,
    current: matches[position.index] ?? null,
    step,
  };
};

export type PdfSearch = ReturnType<typeof usePdfSearch>;

/* A text selection inside one PDF page, waiting for the user to highlight it or cancel. */
export type PendingSelection = {
  page: number;
  text: string;
  boxes: Box[];
  /* Popover position inside the scrollable viewer content, in pixels. */
  anchor: { top: number; left: number };
  /* Selections made with the keyboard move focus to the popover. */
  viaKeyboard: boolean;
};

type Caret = { node: Node; offset: number };

const caretAt = (x: number, y: number): Caret | null => {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
};

/*
 * Caret for a point in a text layer. Points between text items (margins, line gaps)
 * are moved onto the nearest text item, so a drag that starts or passes over empty
 * space still selects the text the user is aiming at.
 */
const caretInLayer = (layer: Element, x: number, y: number): Caret | null => {
  let best: DOMRect | null = null;
  let bestDistance = Infinity;
  layer.querySelectorAll(':scope > span').forEach((span) => {
    const rect = span.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    // Vertical distance counts more, so the nearest line is chosen before the nearest column.
    const distance = dy * 4 + dx;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = rect;
    }
  });
  if (!best) return null;
  const rect = best as DOMRect;
  const clampedX = Math.min(Math.max(x, rect.left + 1), rect.right - 1);
  const clampedY = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
  const caret = caretAt(clampedX, clampedY);
  return caret && layer.contains(caret.node) ? caret : null;
};

/* The page of a position in the text of the PDF. Comments shown over the page do not count. */
const pageOf = (node: Node | null) =>
  (node instanceof Element ? node : node?.parentElement)?.closest('.textLayer')?.closest<HTMLElement>('[data-page]') ??
  null;

/* Reads the current selection when it lies within the text of a single page. */
const readSelection = (viewer: HTMLElement, viaKeyboard: boolean): PendingSelection | null => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  const page = pageOf(selection.anchorNode);
  if (!text || !page || page !== pageOf(selection.focusNode) || !viewer.contains(page)) return null;
  const range = selection.getRangeAt(0);
  const pageRect = page.getBoundingClientRect();
  if (!pageRect.width || !pageRect.height) return null;
  const boxes = compactBoxes(
    Array.from(range.getClientRects()).map((rect) => ({
      left: (rect.left - pageRect.left) / pageRect.width,
      top: (rect.top - pageRect.top) / pageRect.height,
      width: rect.width / pageRect.width,
      height: rect.height / pageRect.height,
    })),
  ).filter((box) => box.left < 1 && box.top < 1 && box.left + box.width > 0 && box.top + box.height > 0);
  if (!boxes.length) return null;
  const bounds = range.getBoundingClientRect();
  const viewerRect = viewer.getBoundingClientRect();
  return {
    page: Number(page.dataset.page),
    text,
    boxes,
    anchor: {
      top: bounds.bottom - viewerRect.top + viewer.scrollTop + 8,
      left: Math.max(8, bounds.left + bounds.width / 2 - viewerRect.left + viewer.scrollLeft),
    },
    viaKeyboard,
  };
};

/*
 * Watches text selection in the PDF viewer for mouse, touch and keyboard (caret browsing).
 * The selection is offered as a pending selection; nothing is created until the user confirms.
 */
export const useTextSelection = (viewerRef: RefObject<HTMLElement>, enabled: boolean) => {
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const pointerDownRef = useRef(false);
  const shiftDownRef = useRef(false);
  const lastInputWasKeyboardRef = useRef(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const clear = useCallback(() => {
    setPending(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!enabled || !viewer) {
      setPending(null);
      return undefined;
    }
    let timer = 0;
    const evaluate = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Keep the popover while the user works in it (focus moved there with the keyboard).
        if (popoverRef.current?.contains(document.activeElement)) return;
        setPending(readSelection(viewer, lastInputWasKeyboardRef.current));
      }, 120);
    };
    const onSelectionChange = () => {
      // With the keyboard, a selection is complete when the Shift key is released.
      if (!pointerDownRef.current && !shiftDownRef.current) evaluate();
    };

    // Mouse drags are anchored to the nearest text, including drags that start in a margin.
    let dragLayer: Element | null = null;
    let anchor: Caret | null = null;
    const onMouseDown = (event: MouseEvent) => {
      shiftDownRef.current = false;
      lastInputWasKeyboardRef.current = false;
      const layer = (event.target as Element | null)?.closest?.('.textLayer');
      if (event.button !== 0 || event.detail > 1 || !layer || !viewer.contains(layer)) return;
      anchor = caretInLayer(layer, event.clientX, event.clientY);
      if (!anchor) return;
      event.preventDefault();
      dragLayer = layer;
      pointerDownRef.current = true;
      window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, anchor.node, anchor.offset);
    };
    const onMouseMove = (event: MouseEvent) => {
      if (!dragLayer || !anchor) return;
      const focus = caretInLayer(dragLayer, event.clientX, event.clientY);
      if (focus) window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    };
    const onMouseUp = () => {
      if (!dragLayer) return;
      dragLayer = null;
      anchor = null;
      pointerDownRef.current = false;
      evaluate();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') pointerDownRef.current = true;
      shiftDownRef.current = false;
      lastInputWasKeyboardRef.current = false;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      pointerDownRef.current = false;
      evaluate();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Shift') return;
      shiftDownRef.current = true;
      window.clearTimeout(timer);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Shift') return;
      shiftDownRef.current = false;
      lastInputWasKeyboardRef.current = true;
      evaluate();
    };

    document.addEventListener('selectionchange', onSelectionChange);
    viewer.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    viewer.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', onPointerUp);
    // Sent instead of pointerup when the browser takes over a touch, for example to scroll.
    document.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
      viewer.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      viewer.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerUp);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
    };
  }, [enabled, viewerRef]);

  return { pending, clear, popoverRef };
};

/*
 * Undo for the current operator's own highlights in this session. Each entry creates the
 * inverse operations when it is undone (with a new timestamp), so the undo is saved and
 * merged like any other change. Posted comments are permanent and cannot be undone.
 */
export type UndoEntry = {
  label: string;
  highlightIds: string[];
  inverse: (highlightId: string) => ReviewOperation;
};

const LIMIT = 20;

export const useUndo = (dispatch: (operation: ReviewOperation) => boolean) => {
  const [entries, setEntries] = useState<UndoEntry[]>([]);

  const record = useCallback((entry: UndoEntry) => {
    setEntries((current) => [...current.slice(-(LIMIT - 1)), entry]);
  }, []);

  /* A highlight that has a comment can no longer be removed, so its creation cannot be undone. */
  const forget = useCallback((highlightId: string) => {
    setEntries((current) =>
      current
        .map((entry) => ({ ...entry, highlightIds: entry.highlightIds.filter((id) => id !== highlightId) }))
        .filter((entry) => entry.highlightIds.length > 0),
    );
  }, []);

  const undo = useCallback(() => {
    const entry = entries[entries.length - 1];
    if (!entry) return null;
    if (!entry.highlightIds.map((id) => dispatch(entry.inverse(id))).some(Boolean)) return null;
    setEntries(entries.slice(0, -1));
    return entry.label;
  }, [dispatch, entries]);

  const reset = useCallback(() => setEntries([]), []);

  return { record, forget, undo, reset, lastLabel: entries[entries.length - 1]?.label ?? '' };
};

/* Every highlight is stored in one case property, so a very common word cannot be highlighted everywhere. */
const MAX_HIGHLIGHTS = 1000;

/* A highlight without a known author counts as everyone's own. */
const ownHighlights = (highlights: Highlight[], operator: Operator) =>
  highlights.filter(({ createdBy }) => !createdBy || createdBy.id === operator.id);

/*
 * What a reviewer can do with highlights: create one from a text selection or from all search
 * matches, comment on it, remove it while it has no comments, and undo that.
 */
export const useHighlightActions = ({
  review,
  highlights,
  operator,
  pdfDocument,
  t,
}: {
  review: ReviewStore;
  highlights: Highlight[];
  /* Writing needs the operator's identity: every highlight and comment records its author. */
  operator: Operator | null;
  pdfDocument: PDFDocumentProxy | null;
  t: Translate;
}) => {
  const { dispatch } = review;
  const attachmentId = review.document?.attachmentId ?? '';
  const [activeId, setActiveId] = useState('');
  const [info, setInfo] = useState('');
  // The highlight whose comment box gets the focus, after it was made with the keyboard.
  const [composeId, setComposeId] = useState('');
  const [highlighting, setHighlighting] = useState(false);

  const highlightsRef = useRef(highlights);
  const reviewDocumentRef = useRef(review.document);
  useEffect(() => {
    highlightsRef.current = highlights;
    reviewDocumentRef.current = review.document;
  }, [highlights, review.document]);
  const findHighlight = useCallback((id: string) => highlightsRef.current.find((item) => item.id === id), []);
  /* IDs of all highlights that share this comment thread. */
  const groupOf = useCallback(
    (id: string) => highlightsRef.current.filter((item) => threadId(item) === id).map((item) => item.id),
    [],
  );
  // A highlight or comment found only in the PDF is copied to the review before it is changed.
  const importFromPdf = useCallback(
    (highlightId: string) => {
      const highlight = findHighlight(highlightId);
      if (highlight && reviewDocumentRef.current) {
        importOperations(reviewDocumentRef.current, highlight).forEach((operation) => dispatch(operation));
      }
    },
    [dispatch, findHighlight],
  );

  // Undo for this operator's own highlights in this session.
  const { record, forget, reset: resetUndo, undo: undoLast, lastLabel } = useUndo(dispatch);
  useEffect(() => {
    resetUndo();
    setActiveId('');
  }, [attachmentId, resetUndo]);
  const deletion = useCallback(
    (highlightId: string, deleted: boolean, by: Operator) =>
      ({
        type: 'setHighlightDeleted',
        attachmentId,
        highlightId,
        deleted,
        by,
        at: new Date().toISOString(),
      }) as const,
    [attachmentId],
  );

  const highlightSelection = async ({ page, text, boxes, viaKeyboard }: PendingSelection) => {
    if (!operator) return;
    // Another reviewer's highlight on the same text does not prevent a new one, and neither does
    // a highlight of all matches: a single match can have its own comments.
    const duplicate = findDuplicate(
      ownHighlights(highlights, operator).filter(({ group }) => !group),
      page,
      boxes,
    );
    if (duplicate) {
      setActiveId(duplicate.id);
      setInfo(t('This passage is already highlighted.'));
      return;
    }
    const location = await locateHighlight(pdfDocument, page, boxes);
    const id = createId();
    const created = dispatch({
      type: 'addHighlight',
      attachmentId,
      highlight: {
        id,
        page,
        text,
        boxes,
        comments: [],
        createdBy: operator,
        createdAt: new Date().toISOString(),
        location,
      },
    });
    if (!created) return;
    setActiveId(id);
    if (viaKeyboard) setComposeId(id);
    record({
      label: t('highlight'),
      highlightIds: [id],
      inverse: (highlightId) => deletion(highlightId, true, operator),
    });
  };

  /* Stores every match in the PDF as a highlight of this reviewer; they share one comment thread. */
  const highlightMatches = async (matches: SearchMatch[]) => {
    if (!operator || highlighting) return;
    const grouped = ownHighlights(highlights, operator).filter(({ group }) => group);
    const usable = matches.filter(({ boxes }) => boxes.length > 0);
    if (usable.length > MAX_HIGHLIGHTS) {
      setInfo(t('{0} matches are too many to highlight at once. Search for a longer phrase.', usable.length));
      return;
    }
    const found = usable.filter(({ page, boxes }) => !findDuplicate(grouped, page, boxes));
    if (!found.length) {
      const existing = usable.length ? findDuplicate(grouped, usable[0].page, usable[0].boxes) : undefined;
      if (existing) setActiveId(threadId(existing));
      setInfo(t('You have already highlighted all matches.'));
      return;
    }
    setHighlighting(true);
    const createdAt = new Date().toISOString();
    const ids = found.map(() => createId());
    const added = await Promise.all(
      found.map(async ({ page, text, boxes }, index): Promise<Highlight> => ({
        id: ids[index],
        group: ids[0],
        page,
        text,
        boxes,
        comments: [],
        createdBy: operator,
        createdAt,
        location: await locateHighlight(pdfDocument, page, boxes),
      })),
    );
    setHighlighting(false);
    if (!dispatch({ type: 'addHighlights', attachmentId, highlights: added })) return;
    record({
      label: t('highlights'),
      highlightIds: ids,
      inverse: (highlightId) => deletion(highlightId, true, operator),
    });
    // Opens the comment box for all matches.
    setActiveId(ids[0]);
    setInfo(t('Matches highlighted: {0}.', added.length));
  };

  const addComment = useCallback(
    (highlightId: string, body: string, replyTo?: string) => {
      if (!operator) return;
      const highlight = findHighlight(highlightId);
      const comment: ReviewComment = {
        id: createId(),
        body,
        createdAt: new Date().toISOString(),
        author: operator,
        location: highlight?.location ?? (highlight ? { page: highlight.page } : undefined),
        ...(replyTo ? { replyTo } : {}),
      };
      importFromPdf(highlightId);
      if (!dispatch({ type: 'addComment', attachmentId, highlightId, comment })) return;
      groupOf(highlightId).forEach(forget);
    },
    [attachmentId, dispatch, findHighlight, forget, groupOf, importFromPdf, operator],
  );

  const removeHighlight = useCallback(
    (highlight: Highlight) => {
      if (!operator) return;
      const ids = groupOf(highlight.id);
      ids.forEach(importFromPdf);
      if (!ids.map((id) => dispatch(deletion(id, true, operator))).some(Boolean)) return;
      setActiveId((current) => (current === highlight.id ? '' : current));
      record({
        label: t('removal'),
        highlightIds: ids,
        inverse: (highlightId) => deletion(highlightId, false, operator),
      });
    },
    [deletion, dispatch, groupOf, importFromPdf, operator, record, t],
  );

  const undo = () => {
    const label = undoLast();
    if (label) setInfo(t('Undid {0}.', label));
  };

  return {
    activeId,
    setActiveId,
    composeId,
    info,
    dismissInfo: () => setInfo(''),
    highlighting,
    findHighlight,
    highlightSelection,
    highlightMatches,
    addComment,
    removeHighlight,
    undo,
    /* Names the action that undo() reverts, or '' when there is none. */
    undoLabel: lastLabel,
  };
};
