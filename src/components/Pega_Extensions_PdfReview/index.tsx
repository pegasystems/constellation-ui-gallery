import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Button, EmptyState, Icon, Progress, Text, registerIcon, withConfiguration } from '@pega/cosmos-react-core';
import * as caretLeftIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-left.icon';
import * as caretRightIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-right.icon';
import * as plusIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/plus.icon';
import * as minusIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/minus.icon';
import * as arrowLeftRightIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/arrow-left-right.icon';
import * as undoIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/undo.icon';
import * as trashIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/trash.icon';
import * as pencilIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/pencil.icon';
import * as checkIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/check.icon';
import * as warnIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/warn.icon';
import * as uploadIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/upload.icon';
import StyledPdfReview from './styles';
import '../shared/create-nonce';
import { getMappedKey } from '../shared/utils';
import {
  createId,
  findDuplicate,
  getArchive,
  importOperations,
  type Highlight,
  type ReviewComment,
} from './review-model';
import {
  createCasePersistence,
  createFormPersistence,
  toPropertyKey,
  type ReviewPersistence,
  type SaveMode,
} from './review-persistence';
import { getCurrentOperator } from './operator';
import { locateHighlight } from './text-lines';
import { LocalizationContext, createTranslate } from './localization';
import { useReviewStore } from './hooks/useReviewStore';
import { useReviewAttachment } from './hooks/useReviewAttachment';
import { usePdfDocument } from './hooks/usePdfDocument';
import { useAnnotatedPdf } from './hooks/useAnnotatedPdf';
import { useTextSelection } from './hooks/useTextSelection';
import { useUndo } from './hooks/useUndo';
import { PdfViewer, type PdfViewerHandle } from './components/PdfViewer';
import type { Size } from './components/PdfPage';
import { ReviewPanel } from './components/ReviewPanel';
import { ReviewMessages, SaveState, type Message } from './components/ReviewMessages';
import { MAX_SCALE, MIN_SCALE, ViewerToolbar } from './components/ViewerToolbar';

registerIcon(
  caretLeftIcon,
  caretRightIcon,
  plusIcon,
  minusIcon,
  arrowLeftRightIcon,
  undoIcon,
  trashIcon,
  pencilIcon,
  checkIcon,
  warnIcon,
  uploadIcon,
);

export type { Highlight } from './review-model';

export type PdfReviewProps = {
  title?: string;
  annotationsProperty?: string;
  attachmentCategory?: string;
  disableEditing?: boolean | string;
  saveMode?: SaveMode | string;
  getPConnect: () => typeof PConnect;
};

/* Pega may hand over a non-string value; compare and parse it as text. */
const asStoredText = (value: unknown) =>
  value === undefined || value === null || typeof value === 'string' ? value : JSON.stringify(value);

/* Horizontal space the viewer padding and scrollbar take from the page width, in pixels. */
const VIEWER_CHROME = 48;
const clampScale = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

export const PegaExtensionsPdfReview = ({
  title = 'PDF review',
  annotationsProperty = '',
  attachmentCategory = 'PDFReview',
  disableEditing = false,
  saveMode = 'case',
  getPConnect,
}: PdfReviewProps) => {
  const pConnect = useMemo(() => getPConnect(), [getPConnect]);
  const t = useMemo(() => createTranslate(pConnect), [pConnect]);
  const operator = useMemo(() => getCurrentOperator(), []);
  const caseInfo = pConnect.getValue(PCore.getConstants().CASE_INFO.CASE_INFO) as
    { ID?: string; status?: string } | undefined;
  const caseId: string = caseInfo?.ID || pConnect.getValue(PCore.getConstants().CASE_INFO.CASE_INFO_ID) || '';
  const context = pConnect.getContextName();
  const mode: SaveMode = saveMode === 'form' ? 'form' : 'case';
  // In case mode, changes are saved with the case's Edit details action. When Pega lists
  // the actions this operator may run on the case and Edit details is not among them, the
  // review is read-only. When the list is not available, the server decides on save.
  const availableActions = pConnect.getValue(PCore.getConstants().CASE_INFO.AVAILABLEACTIONS);
  const mayEditCase =
    mode === 'form' ||
    !Array.isArray(availableActions) ||
    availableActions.some((action: { ID?: string }) => action?.ID === getMappedKey('pyUpdateCaseDetails'));
  // Pega passes readOnly=true to all components in case Details. Use a
  // separate widget setting so reviews remain interactive in that view.
  const canEdit = disableEditing !== true && disableEditing !== 'true' && mayEditCase;
  // Pega resolves PROPERTY settings to their case values before passing props.
  // The raw configuration retains the reference needed to write the JSON back.
  const configuredProperty = pConnect.getRawConfigProps?.()?.annotationsProperty || annotationsProperty;
  const key = configuredProperty ? toPropertyKey(String(configuredProperty)) : '';

  const persistence = useMemo<ReviewPersistence | null>(() => {
    if (!key) return null;
    if (mode === 'form') return createFormPersistence(pConnect, key);
    return caseId ? createCasePersistence(pConnect, key, caseId, context) : null;
  }, [caseId, context, key, mode, pConnect]);

  const review = useReviewStore({
    storedValue: asStoredText(key ? pConnect.getValue(key) : ''),
    persistence,
    canEdit,
  });
  const attachment = useReviewAttachment({
    review,
    caseId,
    context,
    category: attachmentCategory,
    enabled: Boolean(key),
  });
  const pdf = usePdfDocument(attachment.pdf.bytes);

  const annotatedPdf = useAnnotatedPdf({
    review,
    bytes: attachment.pdf.bytes,
    embedded: pdf.embedded,
    annotatedAvailable: attachment.annotatedAvailable,
    registerUpload: attachment.registerUpload,
    caseId,
    context,
    category: attachmentCategory,
  });

  const { dispatch, editable } = review;
  const { highlights } = annotatedPdf;
  const reviewAttachmentId = review.document?.attachmentId ?? '';
  const archive = useMemo(() => (review.document ? getArchive(review.document) : []), [review.document]);
  // Writing needs the operator's identity: every highlight and comment records its author.
  const canWrite = editable && operator !== null;

  const [activeId, setActiveId] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [info, setInfo] = useState('');
  const onDraftChange = useCallback(
    (id: string, text: string) => setDrafts((current) => ({ ...current, [id]: text })),
    [],
  );

  // Highlights are drawn only on the PDF they belong to.
  const showOnPdf = attachment.shownAttachment !== null;
  const highlightsByPage = useMemo(() => {
    const byPage = new Map<number, Highlight[]>();
    if (!showOnPdf) return byPage;
    highlights.forEach((item) => byPage.set(item.page, [...(byPage.get(item.page) ?? []), item]));
    return byPage;
  }, [highlights, showOnPdf]);
  const highlightsRef = useRef(highlights);
  useEffect(() => {
    highlightsRef.current = highlights;
  }, [highlights]);

  // A highlight or comment found only in the PDF is copied to the review before it is changed.
  const reviewDocumentRef = useRef(review.document);
  useEffect(() => {
    reviewDocumentRef.current = review.document;
  }, [review.document]);
  const importFromPdf = useCallback(
    (highlightId: string) => {
      const highlight = highlightsRef.current.find((item) => item.id === highlightId);
      if (highlight && reviewDocumentRef.current) {
        importOperations(reviewDocumentRef.current, highlight).forEach((operation) => dispatch(operation));
      }
    },
    [dispatch],
  );

  // Viewer: zoom, fit-to-width and page navigation.
  const viewerRef = useRef<PdfViewerHandle>(null);
  const viewerElementRef = useMemo(
    () => ({
      get current() {
        return viewerRef.current?.element ?? null;
      },
    }),
    [],
  );
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [baseSize, setBaseSize] = useState<Size | null>(null);
  const [viewerWidth, setViewerWidth] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const hasDocument = Boolean(pdf.document);
  useEffect(() => {
    const element = viewerRef.current?.element;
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
  }, [hasDocument]);
  const fittedScale =
    baseSize && viewerWidth > VIEWER_CHROME
      ? clampScale(Math.floor(((viewerWidth - VIEWER_CHROME) / baseSize.width) * 100) / 100)
      : 1;
  const scale = fitWidth ? fittedScale : zoom;
  const onScale = useCallback((value: number) => {
    setFitWidth(false);
    setZoom(clampScale(value));
  }, []);
  const onFitWidth = useCallback(() => setFitWidth(true), []);
  const onPage = useCallback((page: number) => viewerRef.current?.scrollToPage(page), []);

  // Undo for this operator's own actions in this session.
  const undo = useUndo(dispatch);
  const { record, reset: resetUndo } = undo;
  useEffect(() => {
    resetUndo();
    setActiveId('');
  }, [reviewAttachmentId, resetUndo]);

  // Text selection -> contextual "Highlight" action.
  const selection = useTextSelection(viewerElementRef, canWrite && showOnPdf && Boolean(reviewAttachmentId));
  const { pending, clear: clearSelection, popoverRef } = selection;
  const highlightButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  useEffect(() => {
    if (pending?.viaKeyboard) highlightButtonRef.current?.focus();
  }, [pending]);

  const activate = useCallback((id: string) => setActiveId(id), []);
  const showHighlight = useCallback((id: string) => {
    setActiveId(id);
    const item = highlightsRef.current.find((highlight) => highlight.id === id);
    if (item) viewerRef.current?.scrollToHighlight(item);
  }, []);

  const createHighlight = async () => {
    if (!pending || !operator) return;
    const { page, text, boxes } = pending;
    clearSelection();
    const duplicate = findDuplicate(highlights, page, boxes);
    if (duplicate) {
      setActiveId(duplicate.id);
      setInfo(t('This passage is already highlighted.'));
      return;
    }
    const location = await locateHighlight(pdf.document, page, boxes);
    const id = createId();
    const created = dispatch({
      type: 'addHighlight',
      attachmentId: reviewAttachmentId,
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
    record({
      label: t('highlight'),
      inverse: () => ({
        type: 'setHighlightDeleted',
        attachmentId: reviewAttachmentId,
        highlightId: id,
        deleted: true,
        by: operator,
        at: new Date().toISOString(),
      }),
    });
  };

  const onAddComment = useCallback(
    (highlightId: string, body: string) => {
      if (!operator) return;
      const highlight = highlightsRef.current.find((item) => item.id === highlightId);
      const comment: ReviewComment = {
        id: createId(),
        body,
        createdAt: new Date().toISOString(),
        author: operator,
        location: highlight?.location ?? (highlight ? { page: highlight.page } : undefined),
      };
      importFromPdf(highlightId);
      if (!dispatch({ type: 'addComment', attachmentId: reviewAttachmentId, highlightId, comment })) return;
      record({
        label: t('comment'),
        inverse: () => ({
          type: 'setCommentDeleted',
          attachmentId: reviewAttachmentId,
          highlightId,
          commentId: comment.id,
          deleted: true,
          by: operator,
          at: new Date().toISOString(),
        }),
      });
    },
    [dispatch, importFromPdf, operator, record, reviewAttachmentId, t],
  );

  const onEditComment = useCallback(
    (highlightId: string, comment: ReviewComment, body: string) => {
      if (!operator) return;
      const target = { attachmentId: reviewAttachmentId, highlightId, commentId: comment.id };
      const at = new Date().toISOString();
      importFromPdf(highlightId);
      if (!dispatch({ type: 'editComment', ...target, body, by: operator, at })) return;
      record({
        label: t('edit'),
        inverse: () => ({
          type: 'editComment',
          ...target,
          body: comment.body,
          by: operator,
          at: new Date().toISOString(),
        }),
      });
    },
    [dispatch, importFromPdf, operator, record, reviewAttachmentId, t],
  );

  const onDeleteComment = useCallback(
    (highlightId: string, comment: ReviewComment) => {
      if (!operator) return;
      const target = { attachmentId: reviewAttachmentId, highlightId, commentId: comment.id };
      const stamp = () => ({ by: operator, at: new Date().toISOString() });
      importFromPdf(highlightId);
      if (!dispatch({ type: 'setCommentDeleted', ...target, deleted: true, ...stamp() })) return;
      record({
        label: t('deletion'),
        inverse: () => ({ type: 'setCommentDeleted', ...target, deleted: false, ...stamp() }),
      });
    },
    [dispatch, importFromPdf, operator, record, reviewAttachmentId, t],
  );

  const onRemoveHighlight = useCallback(
    (highlight: Highlight) => {
      if (!operator) return;
      const target = { attachmentId: reviewAttachmentId, highlightId: highlight.id };
      const stamp = () => ({ by: operator, at: new Date().toISOString() });
      importFromPdf(highlight.id);
      if (!dispatch({ type: 'setHighlightDeleted', ...target, deleted: true, ...stamp() })) return;
      setActiveId((current) => (current === highlight.id ? '' : current));
      record({
        label: t('removal'),
        inverse: () => ({ type: 'setHighlightDeleted', ...target, deleted: false, ...stamp() }),
      });
    },
    [dispatch, importFromPdf, operator, record, reviewAttachmentId, t],
  );

  const runUndo = () => {
    const label = undo.undo();
    if (label) setInfo(t('Undid {0}.', label));
  };
  // Ctrl+Z / Cmd+Z undoes the last action, except while typing in a field.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.key === 'Escape' && pending) {
      clearSelection();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z' &&
      !target.closest('input, textarea, [contenteditable="true"]') &&
      undo.lastLabel
    ) {
      event.preventDefault();
      runUndo();
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const { requestUpload, confirmReplace, setMessage } = attachment;
  const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) requestUpload(file);
  };
  const onConfirmReplace = () => {
    void confirmReplace().then((uploaded) => {
      if (uploaded) setDrafts({});
    });
  };

  const loadingPdf =
    attachment.pdf.status === 'loading' || (Boolean(attachment.pdf.bytes) && !pdf.document && !pdf.error);
  const uploadDisabled = attachment.uploading || loadingPdf || !key || review.status === 'invalid' || !editable;
  const messages: Message[] = [];
  if (attachment.message) {
    messages.push({
      text: t(attachment.message),
      variant: attachment.message === 'PDF attached to this case.' ? 'success' : 'warning',
      onDismiss: () => setMessage(''),
    });
  }
  if (info) messages.push({ text: info, variant: 'info', onDismiss: () => setInfo('') });
  if (attachment.listStatus === 'error' || attachment.pdf.status === 'error') {
    messages.push({ text: t('Could not load the case PDF.'), variant: 'urgent' });
  }
  if (pdf.error) messages.push({ text: t('This PDF could not be opened: {0}', pdf.error), variant: 'urgent' });
  if (key && mode === 'case' && !caseId && canEdit) {
    messages.push({ text: t('Changes can be saved once the case has been created.'), variant: 'info' });
  }
  if (editable && !operator) {
    messages.push({
      text: t('Your operator ID is not available, so you can read this review but not add or change comments.'),
      variant: 'info',
    });
  }
  if (!mayEditCase && disableEditing !== true && disableEditing !== 'true') {
    messages.push({
      text: t('You do not have permission to edit this case, so the review is read-only.'),
      variant: 'info',
    });
  }

  if (pdf.document && !pdf.embedded) {
    messages.push({
      text: t(
        'Highlights and comments cannot be saved inside this PDF, for example because it is encrypted. They are saved in the case only.',
      ),
      variant: 'warning',
    });
  }
  if (annotatedPdf.outdated && !editable && /^Resolved/i.test(caseInfo?.status ?? '')) {
    messages.push({
      text: t('This case is closed, but its attached PDF does not contain all highlights and comments.'),
      variant: 'warning',
    });
  }

  return (
    <LocalizationContext.Provider value={t}>
      {/* Keyboard shortcuts (Escape, Ctrl+Z) for the whole widget; every action also has a button. */}
      <StyledPdfReview aria-label={title} onKeyDown={onKeyDown}>
        <header>
          <div>
            <Text variant='h2'>{title}</Text>
            {review.document?.fileName && (
              <Text variant='secondary' className='file-name'>
                {review.document.fileName}
              </Text>
            )}
          </div>
          <div className='toolbar-actions banner-actions'>
            {key && <SaveState review={review} formMode={mode === 'form'} updatingPdf={annotatedPdf.busy} />}
            {canWrite && undo.lastLabel && (
              <Button variant='secondary' compact onClick={runUndo} label={t('Undo {0}', undo.lastLabel)}>
                <Icon name='undo' /> {t('Undo')}
              </Button>
            )}
            {canEdit && (
              <>
                <input
                  ref={fileInputRef}
                  className='upload-input'
                  type='file'
                  accept='application/pdf,.pdf'
                  aria-label={t('Upload PDF')}
                  tabIndex={-1}
                  onChange={onUpload}
                  disabled={uploadDisabled}
                />
                <Button
                  variant='secondary'
                  compact
                  disabled={uploadDisabled}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon name='upload' /> {t('Upload PDF')}
                </Button>
              </>
            )}
          </div>
        </header>
        {!key && <p role='alert'>{t("Configure an annotations text property in this widget's settings.")}</p>}
        <ReviewMessages
          review={review}
          selection={attachment.selection}
          category={attachmentCategory}
          messages={messages}
          replacement={attachment.replacement}
          uploading={attachment.uploading}
          uploadProgress={attachment.progress}
          pdfFailed={annotatedPdf.failed}
          onRetryPdf={() => void annotatedPdf.retry()}
          onConfirmReplace={onConfirmReplace}
          onCancelReplace={attachment.cancelReplace}
        />
        <div className='review-columns'>
          <div className='viewer-column'>
            <ViewerToolbar
              scale={scale}
              fitWidth={fitWidth}
              page={currentPage}
              pageCount={pdf.document?.numPages ?? 0}
              onScale={onScale}
              onFitWidth={onFitWidth}
              onPage={onPage}
            />
            <PdfViewer
              ref={viewerRef}
              document={pdf.document}
              engine={pdf.engine}
              scale={scale}
              highlightsByPage={highlightsByPage}
              ownsHighlights={pdf.embedded !== null}
              activeId={activeId}
              onActivate={activate}
              onBaseSize={setBaseSize}
              onCurrentPageChange={setCurrentPage}
              label={t('PDF document')}
              empty={
                <div className='viewer-empty'>
                  {loadingPdf ? (
                    <Progress variant='ring' placement='block' message={t('Loading PDF…')} />
                  ) : (
                    <EmptyState
                      message={
                        canEdit ? t('Upload a PDF to start a review.') : t('No PDF has been attached for review.')
                      }
                    />
                  )}
                </div>
              }
            >
              {pending && (
                <div
                  ref={popoverRef}
                  className='selection-popover'
                  role='toolbar'
                  aria-label={t('Selected text')}
                  style={{ top: pending.anchor.top, left: pending.anchor.left }}
                >
                  <Button ref={highlightButtonRef} variant='primary' compact onClick={() => void createHighlight()}>
                    {t('Highlight')}
                  </Button>
                  <Button variant='secondary' compact onClick={clearSelection}>
                    {t('Cancel')}
                  </Button>
                </div>
              )}
            </PdfViewer>
          </div>
          <ReviewPanel
            highlights={highlights}
            activeId={activeId}
            operator={operator}
            editable={editable}
            drafts={drafts}
            onDraftChange={onDraftChange}
            onShow={showHighlight}
            onAddComment={onAddComment}
            onEditComment={onEditComment}
            onDeleteComment={onDeleteComment}
            onRemoveHighlight={onRemoveHighlight}
            archive={archive}
          />
        </div>
      </StyledPdfReview>
    </LocalizationContext.Provider>
  );
};

export default withConfiguration(PegaExtensionsPdfReview);
