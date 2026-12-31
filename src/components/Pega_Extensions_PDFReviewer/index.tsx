import {
  type ChangeEvent,
  Component,
  type ErrorInfo,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Banner,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  Flex,
  Icon,
  Progress,
  registerIcon,
  Text,
  withConfiguration,
} from '@pega/cosmos-react-core';
import * as arrowLeftRightIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/arrow-left-right.icon';
import * as caretDownIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-down.icon';
import * as caretLeftIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-left.icon';
import * as caretRightIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-right.icon';
import * as caretUpIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/caret-up.icon';
import * as checkIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/check.icon';
import * as minusIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/minus.icon';
import * as plusIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/plus.icon';
import * as searchIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/search.icon';
import * as timesIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/times.icon';
import * as trashIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/trash.icon';
import * as undoIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/undo.icon';
import * as uploadIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/upload.icon';
import * as warnIcon from '@pega/cosmos-react-core/lib/components/Icon/icons/warn.icon';
import '../shared/create-nonce';
import { PdfViewer, type PdfViewerHandle, SearchBar, ViewerToolbar } from './PdfViewer';
import { createMessages, draftOf, ReviewMessages, ReviewPanel, SaveState } from './ReviewPanel';
import {
  useAnnotatedPdf,
  useCaseAttachments,
  useHighlightActions,
  usePdfDocument,
  usePdfSearch,
  useReviewAccess,
  useReviewAttachment,
  useReviewCopies,
  useReviewStore,
  useTextSelection,
  useViewerScale,
} from './hooks';
import {
  createHighlightCache,
  createTranslate,
  getArchive,
  getCurrentOperator,
  type Highlight,
  LocalizationContext,
  shareGroupComments,
} from './utils';
import {
  createCasePersistence,
  createFallbackPersistence,
  createFormPersistence,
  type ReviewPersistence,
  type SaveMode,
  toPropertyKey,
} from './case-api';
import {
  StyledColumns,
  StyledEmptyViewer,
  StyledFileInput,
  StyledFileName,
  StyledSelectionActions,
  StyledViewerColumn,
} from './styles';

registerIcon(
  arrowLeftRightIcon,
  caretDownIcon,
  caretLeftIcon,
  caretRightIcon,
  caretUpIcon,
  checkIcon,
  minusIcon,
  plusIcon,
  searchIcon,
  timesIcon,
  trashIcon,
  undoIcon,
  uploadIcon,
  warnIcon,
);

type Props = { children: ReactNode; getPConnect?: () => typeof PConnect };
type State = { failed: boolean };

/*
 * Keeps an unexpected error in the widget inside the widget. Without it React removes the whole
 * case view. The review itself is saved after every change, so starting the widget again loses
 * at most a comment that was being typed.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[PDFReviewer] The widget stopped because of an unexpected error.', {
      message: error?.message,
      componentStack: info?.componentStack,
    });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    let t = createTranslate(null);
    try {
      t = createTranslate(this.props.getPConnect?.() ?? null);
    } catch {
      // The texts stay in English.
    }
    return (
      <div role='group'>
        <Banner
          variant='urgent'
          messages={[t('The PDF review stopped because of an unexpected error. Your saved comments are not affected.')]}
        />
        <Button onClick={() => this.setState({ failed: false })}>{t('Try again')}</Button>
      </div>
    );
  }
}

export interface PegaExtensionsPDFReviewerProps {
  /**
   * Title of the widget.
   * @default 'PDF review'
   */
  title?: string;
  /** Text property of the case that stores the highlights and comments as JSON. */
  annotationsProperty?: string;
  /**
   * Attachment category of the PDF to review. The uploaded PDF and its annotated copies are stored in it.
   * @default 'PDFReview'
   */
  attachmentCategory?: string;
  /**
   * When enabled, the review can be read but not changed.
   * @default false
   */
  disableEditing?: boolean;
  /**
   * When enabled, only the reviewer assigned to the current step of the case can add to the review.
   * @default false
   */
  restrictToAssignee?: boolean;
  /**
   * When changes are saved: immediately with the Edit details action of the case, or when the surrounding form is submitted.
   * @default 'case'
   */
  saveMode?: SaveMode;
  /** Pega connection used to read the case context, save the review, and localize texts. */
  getPConnect: () => typeof PConnect;
}

/* Pega may hand over a non-string value; compare and parse it as text. */
const asStoredText = (value: unknown) =>
  value === undefined || value === null || typeof value === 'string' ? value : JSON.stringify(value);

/* A setting can arrive as text. */
const isOn = (value: boolean | string | undefined) => value === true || value === 'true';

const getCaseID = (pConnect: typeof PConnect): string =>
  pConnect.getValue(PCore.getConstants().CASE_INFO.CASE_INFO_ID) || '';

const PDFReview = ({
  title = 'PDF review',
  annotationsProperty = '',
  attachmentCategory = 'PDFReview',
  disableEditing = false,
  restrictToAssignee = false,
  saveMode = 'case',
  getPConnect,
}: PegaExtensionsPDFReviewerProps) => {
  const pConnect = useMemo(() => getPConnect(), [getPConnect]);
  const t = useMemo(() => createTranslate(pConnect), [pConnect]);
  const operator = useMemo(() => getCurrentOperator(), []);
  const caseId = getCaseID(pConnect);
  const context = pConnect.getContextName();
  const mode: SaveMode = saveMode === 'form' ? 'form' : 'case';
  // Pega resolves PROPERTY settings to their case values. The raw configuration
  // retains the reference needed to write the review back.
  const configuredProperty = pConnect.getRawConfigProps?.()?.annotationsProperty || annotationsProperty;
  const key = configuredProperty ? toPropertyKey(String(configuredProperty)) : '';

  // Pega passes readOnly=true to all components in case Details. A separate setting is used
  // here, so that reviews remain interactive in that view.
  const access = useReviewAccess({
    pConnect,
    caseId,
    mode,
    editingEnabled: !isOn(disableEditing),
    restrictToAssignee: isOn(restrictToAssignee),
    operator,
  });
  const { canEdit, canMaintain, mayEditCase, maySaveInFile, isClosed, isRefused } = access;

  const storedValue = asStoredText(key ? pConnect.getValue(key) : '');
  const attachments = useCaseAttachments(key ? caseId : '', context);
  const copies = useReviewCopies({
    storedValue,
    attachments: attachments.items,
    listStatus: attachments.status,
    caseId,
    context,
    category: attachmentCategory,
  });
  const { saveToFile, takeOver } = copies;

  const persistence = useMemo<ReviewPersistence | null>(() => {
    if (!key) return null;
    if (mode === 'form') return createFormPersistence(pConnect, key);
    if (!caseId) return null;
    const inCase = { ...createCasePersistence(pConnect, key, caseId, context), prepare: takeOver };
    if (!maySaveInFile) return inCase;
    return createFallbackPersistence(inCase, {
      readStored: () => pConnect.getValue(key),
      saveToFile,
      isRefused,
      isClosed,
    });
  }, [caseId, context, isClosed, isRefused, key, maySaveInFile, mode, pConnect, saveToFile, takeOver]);

  const review = useReviewStore({ storedValue, persistence, canEdit, canMaintain, carried: copies.carried });
  const attachment = useReviewAttachment({
    review,
    attachments,
    copies,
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
    newestCopyTime: attachment.newestCopyTime,
    expired: copies.expired,
    isRedundant: copies.isRedundant,
    registerUpload: attachment.registerUpload,
    caseId,
    context,
    category: attachmentCategory,
  });

  const [reuse] = useState(createHighlightCache);
  const highlights = useMemo(
    () => reuse(shareGroupComments(annotatedPdf.highlights)),
    [annotatedPdf.highlights, reuse],
  );
  const archive = useMemo(() => (review.document ? getArchive(review.document) : []), [review.document]);
  const hasReviewPdf = Boolean(review.document?.attachmentId);
  const canWrite = review.editable && operator !== null;
  const actions = useHighlightActions({ review, highlights, operator, pdfDocument: pdf.document, t });
  const { activeId, findHighlight, setActiveId } = actions;

  // Highlights are drawn only on the PDF they belong to.
  const showOnPdf = attachment.shownAttachment !== null;
  const highlightsByPage = useMemo(() => {
    const byPage = new Map<number, Highlight[]>();
    if (!showOnPdf) return byPage;
    highlights.forEach((item) => byPage.set(item.page, [...(byPage.get(item.page) ?? []), item]));
    return byPage;
  }, [highlights, showOnPdf]);

  // Viewer: zoom, fit to width, and page navigation.
  const viewerRef = useRef<HTMLElement>(null);
  const viewerHandleRef = useRef<PdfViewerHandle>(null);
  const { scale, fitWidth, onScale, onFitWidth, setBaseSize } = useViewerScale(viewerRef, Boolean(pdf.document));
  const [currentPage, setCurrentPage] = useState(1);
  const onPage = useCallback((page: number) => viewerHandleRef.current?.scrollToPage(page), []);
  const showHighlight = useCallback(
    (id: string) => {
      setActiveId(id);
      const item = findHighlight(id);
      if (item) viewerHandleRef.current?.scrollToHighlight(item);
    },
    [findHighlight, setActiveId],
  );

  // Text selection -> contextual "Highlight" action.
  const {
    pending,
    clear: clearSelection,
    popoverRef,
  } = useTextSelection(viewerRef, canWrite && showOnPdf && hasReviewPdf);
  const highlightButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  useEffect(() => {
    if (pending?.viaKeyboard) highlightButtonRef.current?.focus();
  }, [pending]);
  const onHighlight = () => {
    if (!pending) return;
    clearSelection();
    void actions.highlightSelection(pending);
  };

  // Search. Matches are temporary until they are highlighted.
  const [searchOpen, setSearchOpen] = useState(false);
  const search = usePdfSearch(showOnPdf ? pdf.document : null, searchOpen);
  const { current: currentMatch, visit: matchVisit } = search;
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  useEffect(() => {
    if (currentMatch) viewerHandleRef.current?.scrollToHighlight(currentMatch);
  }, [currentMatch, matchVisit]);

  // Escape cancels the selection. Ctrl+Z / Cmd+Z undoes the last action, except while typing in a field.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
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
      actions.undoLabel
    ) {
      event.preventDefault();
      actions.undo();
    }
  };

  // A comment that was typed but not added is not saved anywhere.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const onDraftChange = useCallback(
    (id: string, text: string) => setDrafts((current) => ({ ...current, [id]: text })),
    [],
  );
  const hasDraft =
    canWrite &&
    highlights.some(
      ({ id, comments }) =>
        draftOf(drafts, id).trim() || comments.some((comment) => draftOf(drafts, comment.id).trim()),
    );
  useEffect(() => {
    if (!hasDraft) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDraft]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) attachment.requestUpload(file);
  };
  const onConfirmReplace = () => {
    void attachment.confirmReplace().then((uploaded) => {
      if (uploaded) setDrafts({});
    });
  };

  const loadingPdf =
    attachment.pdf.status === 'loading' || (Boolean(attachment.pdf.bytes) && !pdf.document && !pdf.error);
  const loadingList = attachment.listStatus === 'loading' || (attachment.listStatus === 'ready' && !copies.ready);
  const canReload = attachment.listStatus === 'error' || attachment.pdf.status === 'error';
  const cannotShow =
    canReload ||
    Boolean(pdf.error) ||
    attachment.selection.kind === 'missing' ||
    attachment.selection.kind === 'ambiguous';
  const canUpload = canEdit && mayEditCase;
  const uploadDisabled =
    attachment.uploading ||
    loadingPdf ||
    // An upload needs the attachment list to find the new file; see uploadPdf().
    attachment.listStatus === 'error' ||
    !key ||
    review.status === 'invalid' ||
    !review.editable;
  let emptyMessage = t('No PDF has been attached for review.');
  if (cannotShow) emptyMessage = t('The PDF cannot be shown. See the message above.');
  else if (canUpload) emptyMessage = t('Upload a PDF to start a review.');

  const messages = createMessages({
    t,
    review,
    access,
    attachment,
    copies,
    pdf,
    annotatedPdf,
    hasOperator: operator !== null,
    needsCase: Boolean(key) && mode === 'case' && !caseId && canEdit,
    info: actions.info,
    onDismissInfo: actions.dismissInfo,
  });

  return (
    <LocalizationContext.Provider value={t}>
      {/* Keyboard shortcuts (Escape, Ctrl+Z) for the whole widget; every action also has a button. */}
      <Card as='section' role='region' aria-label={title} onKeyDown={onKeyDown}>
        <CardHeader
          actions={
            <Flex container={{ wrap: 'wrap', alignItems: 'center', justify: 'end', gap: 1 }}>
              {key && (
                <SaveState
                  review={review}
                  formMode={mode === 'form'}
                  updatingPdf={annotatedPdf.busy}
                  hasDraft={hasDraft}
                />
              )}
              {canWrite && actions.undoLabel && (
                <Button compact onClick={actions.undo} label={t('Undo {0}', actions.undoLabel)}>
                  <Icon name='undo' /> {t('Undo')}
                </Button>
              )}
              {canUpload && !copies.savedInFile && (
                <>
                  <StyledFileInput
                    ref={fileInputRef}
                    type='file'
                    accept='application/pdf,.pdf'
                    aria-label={t('Upload PDF')}
                    tabIndex={-1}
                    onChange={onUpload}
                    disabled={uploadDisabled}
                  />
                  <Button compact disabled={uploadDisabled} onClick={() => fileInputRef.current?.click()}>
                    <Icon name='upload' /> {t('Upload PDF')}
                  </Button>
                </>
              )}
            </Flex>
          }
        >
          <div>
            <Text variant='h2'>{title}</Text>
            {review.document?.fileName && (
              <StyledFileName variant='secondary'>{review.document.fileName}</StyledFileName>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!key && (
            <Text as='p' role='alert'>
              {t("Configure an annotations text property in this widget's settings.")}
            </Text>
          )}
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
          <StyledColumns>
            <StyledViewerColumn>
              <ViewerToolbar
                scale={scale}
                fitWidth={fitWidth}
                page={currentPage}
                pageCount={pdf.document?.numPages ?? 0}
                onScale={onScale}
                onFitWidth={onFitWidth}
                onPage={onPage}
                searchOpen={searchOpen}
                onToggleSearch={() => setSearchOpen((open) => !open)}
              />
              {searchOpen && (
                <SearchBar
                  search={search}
                  canHighlight={canWrite && hasReviewPdf}
                  highlighting={actions.highlighting}
                  onHighlightAll={() => void actions.highlightMatches(search.matches)}
                  onClose={closeSearch}
                />
              )}
              <PdfViewer
                ref={viewerHandleRef}
                viewerRef={viewerRef}
                document={pdf.document}
                engine={pdf.engine}
                scale={scale}
                highlightsByPage={highlightsByPage}
                ownsHighlights={pdf.embedded !== null}
                activeId={activeId}
                onActivate={setActiveId}
                matchesByPage={search.byPage}
                currentMatchId={currentMatch?.id}
                onBaseSize={setBaseSize}
                onCurrentPageChange={setCurrentPage}
                label={t('PDF document')}
                empty={
                  <StyledEmptyViewer>
                    {loadingPdf || loadingList ? (
                      <Progress variant='ring' placement='block' message={t('Loading PDF…')} />
                    ) : (
                      <>
                        <EmptyState message={emptyMessage} />
                        {/* EmptyState has no actions; the button is placed below it. */}
                        {canReload && <Button onClick={attachment.reload}>{t('Try again')}</Button>}
                      </>
                    )}
                  </StyledEmptyViewer>
                }
              >
                {pending && (
                  <StyledSelectionActions
                    ref={popoverRef}
                    role='toolbar'
                    aria-label={t('Selected text')}
                    style={{ top: pending.anchor.top, left: pending.anchor.left }}
                  >
                    <Button ref={highlightButtonRef} variant='primary' compact onClick={onHighlight}>
                      {t('Highlight')}
                    </Button>
                    <Button compact onClick={clearSelection}>
                      {t('Cancel')}
                    </Button>
                  </StyledSelectionActions>
                )}
              </PdfViewer>
            </StyledViewerColumn>
            <ReviewPanel
              highlights={highlights}
              activeId={activeId}
              operator={operator}
              editable={review.editable}
              composeId={actions.composeId}
              drafts={drafts}
              onDraftChange={onDraftChange}
              onShow={showHighlight}
              onAddComment={actions.addComment}
              onRemoveHighlight={actions.removeHighlight}
              archive={archive}
            />
          </StyledColumns>
        </CardContent>
      </Card>
    </LocalizationContext.Provider>
  );
};

/*
 * Everything in the widget belongs to one case. If Pega shows another case in the same place, the
 * key makes React start over, so that nothing of one case is written into the other.
 */
const CasePDFReview = (props: PegaExtensionsPDFReviewerProps) => (
  <PDFReview key={getCaseID(props.getPConnect())} {...props} />
);

/* The boundary is outside CasePDFReview, so that an error while reading the case ID is caught too. */
export function PegaExtensionsPDFReviewer(props: PegaExtensionsPDFReviewerProps) {
  return (
    <ErrorBoundary getPConnect={props.getPConnect}>
      <CasePDFReview {...props} />
    </ErrorBoundary>
  );
}

export default withConfiguration(PegaExtensionsPDFReviewer);
