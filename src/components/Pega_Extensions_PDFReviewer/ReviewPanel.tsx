import { type FormEvent, type KeyboardEvent, memo, type ReactNode, useEffect, useRef, useState } from 'react';
import { Banner, Button, DateTimeDisplay, Flex, Icon, Progress, Text, TextArea } from '@pega/cosmos-react-core';
import {
  type ArchiveEntry,
  canRemoveHighlight,
  type Highlight,
  type Operator,
  type ReviewComment,
  type TextLocation,
  threadComments,
  type ThreadEntry,
  threadId,
  type Translate,
  useTranslate,
} from './utils';
import {
  StyledComment,
  StyledCommentBody,
  StyledCommentForm,
  StyledCommentList,
  StyledHistory,
  StyledHistoryEntry,
  StyledMessages,
  StyledPanel,
  StyledPanelEmpty,
  StyledPanelHeader,
  StyledQuote,
  StyledSaveState,
  StyledThread,
} from './styles';
import type {
  ReviewAccess,
  ReviewCopies,
  ReviewStore,
  useAnnotatedPdf,
  usePdfDocument,
  useReviewAttachment,
} from './hooks';
import type { AttachmentSelection } from './case-api';

/* "p. 3 · line 12", "p. 3 · lines 12–14" or "p. 3 · line number unavailable". */
export const formatLocation = (t: Translate, location: TextLocation | undefined, page: number) => {
  const at = location ?? { page };
  const { startLine, endLine } = at;
  if (!startLine) return t('p. {0} · line number unavailable', at.page);
  if (!endLine || endLine === startLine) return t('p. {0} · line {1}', at.page, startLine);
  return t('p. {0} · lines {1}–{2}', at.page, startLine, endLine);
};

type CommentActions = {
  /* `replyTo` is the ID of the comment that is answered; without it the comment is on the highlight. */
  onAddComment: (highlightId: string, body: string, replyTo?: string) => void;
  onRemoveHighlight: (highlight: Highlight) => void;
};

type PanelProps = CommentActions & {
  highlights: Highlight[];
  activeId: string;
  operator: Operator | null;
  editable: boolean;
  /* ID of the highlight whose comment box should get the focus. */
  composeId: string;
  drafts: Record<string, string>;
  onDraftChange: (highlightId: string, text: string) => void;
  /* Selects a highlight and shows it in the PDF. */
  onShow: (id: string) => void;
  archive: ArchiveEntry[];
};

const CommentItem = ({
  comment,
  depth,
  parent,
  canReply,
  onDraftChange,
  onReply,
}: ThreadEntry & {
  canReply: boolean;
  /* Reports an unsent reply under the ID of the comment it answers. */
  onDraftChange: (commentId: string, text: string) => void;
  onReply: (comment: ReviewComment, body: string) => void;
}) => {
  const t = useTranslate();
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState('');
  const author = comment.author?.name || t('Unknown reviewer');
  const change = (value: string) => {
    setText(value);
    onDraftChange(comment.id, value);
  };
  // The form takes the focus; when it closes, the focus returns to the button that opened it.
  const buttonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const wasReplyingRef = useRef(false);
  useEffect(() => {
    if (!replying && wasReplyingRef.current) buttonRef.current?.focus({ preventScroll: true });
    wasReplyingRef.current = replying;
  }, [replying]);
  const send = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (!body) return;
    onReply(comment, body);
    change('');
    setReplying(false);
  };
  return (
    <StyledComment $depth={depth}>
      <Flex container={{ wrap: 'wrap', alignItems: 'baseline', colGap: 0.5 }}>
        <Text as='strong'>{author}</Text>
        {comment.author && <Text variant='secondary'>{t('Operator ID: {0}', comment.author.id)}</Text>}
        {comment.createdAt && (
          <Text variant='secondary'>
            <DateTimeDisplay variant='datetime' value={comment.createdAt} />
          </Text>
        )}
        {comment.edited && (
          <Text variant='secondary'>
            {t('edited by {0}', comment.edited.by.name)}{' '}
            <DateTimeDisplay variant='relative' value={comment.edited.at} />
          </Text>
        )}
        {parent && <Text variant='secondary'>{t('Reply to {0}', parent.author?.name || t('Unknown reviewer'))}</Text>}
      </Flex>
      <StyledCommentBody>{comment.body}</StyledCommentBody>
      {canReply && !replying && (
        <Flex container={{ justify: 'end', alignItems: 'center', gap: 0.5 }}>
          <Button
            ref={buttonRef}
            variant='simple'
            compact
            aria-label={t('Reply to {0}', author)}
            onClick={() => setReplying(true)}
          >
            {t('Reply')}
          </Button>
          {text.trim() && <Text variant='secondary'>{t('Unsent draft')}</Text>}
        </Flex>
      )}
      {canReply && replying && (
        <StyledCommentForm onSubmit={send}>
          <TextArea
            label={t('Your reply')}
            labelHidden
            placeholder={t('Your reply')}
            value={text}
            autoResize
            autoFocus
            onChange={(event) => change(event.target.value)}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === 'Escape') setReplying(false);
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) send(event);
            }}
          />
          <Text variant='secondary'>{t('You cannot edit or delete a comment after you add it.')}</Text>
          <Flex container={{ justify: 'end', gap: 0.5 }}>
            <Button compact onClick={() => setReplying(false)}>
              {t('Cancel')}
            </Button>
            <Button variant='primary' compact type='submit' disabled={!text.trim()}>
              {t('Post reply')}
            </Button>
          </Flex>
        </StyledCommentForm>
      )}
    </StyledComment>
  );
};

const Thread = memo(function Thread({
  highlight,
  occurrences,
  active,
  compose,
  operator,
  editable,
  draft,
  onDraftChange,
  onShow,
  onAddComment,
  onRemoveHighlight,
}: Omit<PanelProps, 'highlights' | 'activeId' | 'composeId' | 'drafts' | 'archive'> & {
  highlight: Highlight;
  occurrences: number;
  active: boolean;
  compose: boolean;
  draft: string;
}) {
  const t = useTranslate();
  const ref = useRef<HTMLElement>(null);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  // Bring the thread into view when it is selected from the PDF.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [active]);
  useEffect(() => {
    if (compose) textAreaRef.current?.focus({ preventScroll: true });
  }, [compose]);
  const canComment = editable && operator !== null;
  const location = occurrences > 1 ? t('p. all · line all') : formatLocation(t, highlight.location, highlight.page);
  const submit = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    onAddComment(highlight.id, body);
    onDraftChange(highlight.id, '');
  };
  return (
    <StyledThread ref={ref} $active={active} aria-current={active ? 'true' : undefined} tabIndex={-1}>
      <Flex container={{ justify: 'between', alignItems: 'start', gap: 0.5 }}>
        <Button variant='link' onClick={() => onShow(highlight.id)} aria-label={t('Show highlight on {0}', location)}>
          {location}
        </Button>
        {editable && canRemoveHighlight(highlight, operator) && (
          <Button
            variant='simple'
            icon
            compact
            label={t('Remove highlight')}
            onClick={() => onRemoveHighlight(highlight)}
          >
            <Icon name='trash' />
          </Button>
        )}
      </Flex>
      <Flex container={{ direction: 'column' }}>
        {highlight.createdBy && <Text variant='secondary'>{t('Highlighted by {0}', highlight.createdBy.name)}</Text>}
        {occurrences > 1 && <Text variant='secondary'>{t('{0} matches in this PDF', occurrences)}</Text>}
      </Flex>
      {highlight.text && <StyledQuote $shortened={!active}>{highlight.text}</StyledQuote>}
      {highlight.comments.length > 0 && (
        <StyledCommentList aria-label={t('Comments')}>
          {threadComments(highlight.comments).map((entry) => (
            <CommentItem
              key={entry.comment.id}
              {...entry}
              canReply={canComment}
              onDraftChange={onDraftChange}
              onReply={(comment, body) => onAddComment(highlight.id, body, comment.id)}
            />
          ))}
        </StyledCommentList>
      )}
      {active && canComment && (
        <StyledCommentForm onSubmit={submit}>
          <TextArea
            ref={textAreaRef}
            label={t('Add a comment')}
            labelHidden
            placeholder={t('Add a comment')}
            value={draft}
            autoResize
            onChange={(event) => onDraftChange(highlight.id, event.target.value)}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event);
            }}
          />
          <Text variant='secondary'>{t('You cannot edit or delete a comment after you add it.')}</Text>
          <Flex container={{ justify: 'end' }}>
            <Button variant='primary' compact type='submit' disabled={!draft.trim()}>
              {t('Add comment')}
            </Button>
          </Flex>
        </StyledCommentForm>
      )}
      {!(active && canComment) && draft.trim() && <Text variant='secondary'>{t('Unsent draft')}</Text>}
    </StyledThread>
  );
});

const History = ({ archive }: { archive: ArchiveEntry[] }) => {
  const t = useTranslate();
  if (!archive.length) return null;
  return (
    <StyledHistory>
      <summary>{t('Review history ({0})', archive.length)}</summary>
      {archive.map((entry) => (
        <StyledHistoryEntry key={entry.attachmentId + entry.archivedAt}>
          <Text as='strong'>{entry.fileName || t('Unnamed PDF')}</Text>
          <div>
            <Text variant='secondary'>
              {t('Replaced')} <DateTimeDisplay variant='datetime' value={entry.archivedAt} /> ·{' '}
              {t('Highlights: {0}', entry.highlights.length)}
            </Text>
          </div>
          {entry.highlights.map((highlight) => (
            <div key={highlight.id}>
              <Text variant='secondary'>{formatLocation(t, highlight.location, highlight.page)}</Text>
              <StyledQuote>{highlight.text}</StyledQuote>
              <StyledCommentList>
                {threadComments(highlight.comments).map(({ comment, depth }) => (
                  <StyledComment key={comment.id} $depth={depth}>
                    <Text as='strong'>{comment.author?.name || t('Unknown reviewer')}</Text>{' '}
                    {comment.author && <Text variant='secondary'>{t('Operator ID: {0}', comment.author.id)}</Text>}
                    <StyledCommentBody>{comment.body}</StyledCommentBody>
                  </StyledComment>
                ))}
              </StyledCommentList>
            </div>
          ))}
        </StyledHistoryEntry>
      ))}
    </StyledHistory>
  );
};

/*
 * The text typed for a highlight or comment. IDs come from PDF files, so an ID such as
 * "constructor" must not find a property of Object.prototype.
 */
export const draftOf = (drafts: Record<string, string>, id: string): string =>
  Object.prototype.hasOwnProperty.call(drafts, id) && typeof drafts[id] === 'string' ? drafts[id] : '';

/* Highlights in document order with their comment threads, followed by the history of replaced PDFs. */
export const ReviewPanel = memo(function ReviewPanel({
  highlights,
  activeId,
  composeId,
  drafts,
  archive,
  ...rest
}: PanelProps) {
  const t = useTranslate();
  // Highlights that share a thread are listed once.
  const occurrences = new Map<string, number>();
  highlights.forEach((item) => occurrences.set(threadId(item), (occurrences.get(threadId(item)) ?? 0) + 1));
  const threads = highlights.filter((item) => threadId(item) === item.id);
  const ordered = [...threads].sort((a, b) => a.page - b.page || (a.boxes[0]?.top ?? 0) - (b.boxes[0]?.top ?? 0));
  const count = threads.reduce((sum, item) => sum + item.comments.length, 0);
  return (
    <StyledPanel aria-label={t('Review comments')}>
      <StyledPanelHeader>
        <Text variant='h3'>{t('Comments')}</Text>
        <Text variant='secondary'>{t('Highlights: {0} · Comments: {1}', highlights.length, count)}</Text>
      </StyledPanelHeader>
      {ordered.length === 0 && (
        <StyledPanelEmpty>
          <Text variant='secondary'>
            {rest.editable
              ? t('Select text in the PDF and choose Highlight to start a comment thread.')
              : t('No highlights yet.')}
          </Text>
        </StyledPanelEmpty>
      )}
      {ordered.map((highlight) => (
        <Thread
          key={highlight.id}
          highlight={highlight}
          occurrences={occurrences.get(highlight.id) ?? 1}
          active={highlight.id === activeId}
          compose={highlight.id === composeId}
          draft={draftOf(drafts, highlight.id)}
          {...rest}
        />
      ))}
      <History archive={archive} />
    </StyledPanel>
  );
});

export type Message = {
  text: string;
  variant: 'success' | 'info' | 'warning' | 'urgent';
  onDismiss?: () => void;
};

/* The messages about the PDF, its annotated copies and what this operator may do, most recent action first. */
export const createMessages = ({
  t,
  review,
  access,
  attachment,
  copies,
  pdf,
  annotatedPdf,
  hasOperator,
  needsCase,
  info,
  onDismissInfo,
}: {
  t: Translate;
  review: ReviewStore;
  access: ReviewAccess;
  attachment: ReturnType<typeof useReviewAttachment>;
  copies: ReviewCopies;
  pdf: ReturnType<typeof usePdfDocument>;
  annotatedPdf: ReturnType<typeof useAnnotatedPdf>;
  hasOperator: boolean;
  /* True when changes can only be saved after the case has been created. */
  needsCase: boolean;
  info: string;
  onDismissInfo: () => void;
}): Message[] => {
  const messages: Message[] = [];
  if (attachment.message) {
    messages.push({
      text: t(attachment.message),
      variant: attachment.message === 'PDF attached to this case.' ? 'success' : 'warning',
      onDismiss: () => attachment.setMessage(''),
    });
  }
  if (info) messages.push({ text: info, variant: 'info', onDismiss: onDismissInfo });
  if (attachment.pdf.denied) {
    messages.push({
      text: t('Access to the case PDF was denied (HTTP 403). Check attachment access with your administrator.'),
      variant: 'urgent',
    });
  } else if (attachment.listStatus === 'error') {
    // The list of attachments failed, not a PDF: say so, as the advice differs.
    const { listFailure } = attachment;
    messages.push({
      text:
        listFailure === 401 || listFailure === 403
          ? t(
              'Access to the case attachments was denied (HTTP {0}). Check attachment access with your administrator.',
              String(listFailure),
            )
          : t('The case attachments could not be loaded. Try again.'),
      variant: 'urgent',
    });
  } else if (attachment.pdf.status === 'error') {
    messages.push({ text: t('Could not load the case PDF.'), variant: 'urgent' });
  }
  if (pdf.error) messages.push({ text: t('This PDF could not be opened: {0}', pdf.error), variant: 'urgent' });
  if (needsCase) {
    messages.push({ text: t('Changes can be saved once the case has been created.'), variant: 'info' });
  }
  if (review.editable && !hasOperator) {
    messages.push({
      text: t('Your operator ID is not available, so you can read this review but not add or change comments.'),
      variant: 'info',
    });
  }
  if (access.canEdit && access.maySaveInFile && (access.isRefused || copies.savedInFile)) {
    messages.push({
      text: t(
        'Pega does not let you change the details of this case any more. New highlights and comments are saved in the annotated PDF that is attached to the case.',
      ),
      variant: 'info',
    });
  }
  if (copies.unconfirmed) {
    messages.push({
      text: t(
        'Your comments are in an annotated PDF on this case, but Pega lists that file under another name or category. They may not be shown when the case is opened again. Tell your administrator.',
      ),
      variant: 'warning',
    });
  }
  if (copies.denied || attachment.copyDenied) {
    messages.push({
      text: t(
        'Access to an annotated PDF was denied (HTTP 403). Some comments may be missing. Check attachment access with your administrator.',
      ),
      variant: 'warning',
    });
  } else if (copies.unread > 0) {
    messages.push({
      text: t('An annotated PDF on this case could not be read, so some comments may be missing here.'),
      variant: 'warning',
    });
  }
  if (access.refusal) {
    messages.push({
      text: t(
        'Pega did not allow the Edit details action on this case (status: {0}, response: {1}), so you can read the review but not add to it.',
        access.caseStatus || '-',
        access.refusal.status ?? '-',
      ),
      variant: 'info',
    });
  }
  if (access.waitsForOthers) {
    messages.push({
      text: t(
        'This review step is not assigned to you, so you can read the review but not add to it. Your administrator can let everyone add comments at any time, with the assigned-reviewer setting of this widget.',
      ),
      variant: 'info',
    });
  }
  if (review.status === 'invalid' && pdf.document) {
    messages.push({
      text: t('Only the highlights and comments stored in the attached PDF are shown.'),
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
  if (annotatedPdf.outdated && !annotatedPdf.busy && !(review.editable && access.mayEditCase) && access.isResolved) {
    messages.push({
      text: t('This case is closed, but its attached PDF does not contain all highlights and comments.'),
      variant: 'warning',
    });
  }
  return messages;
};

type SaveStateProps = {
  review: ReviewStore;
  formMode: boolean;
  /* True while the annotated copy of the PDF does not yet contain the saved changes. */
  updatingPdf: boolean;
  /* True while a comment was typed but not added. */
  hasDraft: boolean;
};

/* Saved, saving or unsaved state of the review, shown next to the title. */
export const SaveState = ({ review, formMode, updatingPdf, hasDraft }: SaveStateProps) => {
  const t = useTranslate();
  let tone: 'success' | 'warn' | undefined;
  let icon: ReactNode = null;
  let text = '';
  if (review.saveStatus === 'saving') {
    text = t('Saving…');
    icon = <Progress variant='ring' placement='inline' />;
  } else if (review.unsavedCount > 0) {
    text = t('Unsaved changes: {0}', review.unsavedCount);
    tone = 'warn';
  } else if (updatingPdf) {
    text = t('Updating the annotated PDF…');
    icon = <Progress variant='ring' placement='inline' />;
  } else if (hasDraft) {
    text = t('You have a comment that is not added yet');
    tone = 'warn';
  } else if (review.saveStatus === 'saved' && !review.notices.length) {
    text = formMode ? t('Changes kept; submit the form to save them') : t('All changes saved');
    tone = 'success';
  }
  if (tone) icon = <Icon name={tone === 'success' ? 'check' : 'warn'} />;
  return (
    <StyledSaveState role='status' $tone={tone}>
      {icon}
      {text}
    </StyledSaveState>
  );
};

type ReviewMessagesProps = {
  review: ReviewStore;
  selection: AttachmentSelection;
  category: string;
  messages: Message[];
  replacement: File | null;
  uploadProgress: number | null;
  uploading: boolean;
  pdfFailed: boolean;
  onRetryPdf: () => void;
  onConfirmReplace: () => void;
  onCancelReplace: () => void;
};

/* Status, warning and error messages about the review data and its PDF. */
export const ReviewMessages = ({
  review,
  selection,
  category,
  messages,
  replacement,
  uploadProgress,
  uploading,
  pdfFailed,
  onRetryPdf,
  onConfirmReplace,
  onCancelReplace,
}: ReviewMessagesProps) => {
  const t = useTranslate();
  const fileName = review.document?.fileName;
  return (
    <StyledMessages>
      {replacement && (
        <Flex container={{ direction: 'column', gap: 0.5 }} role='alertdialog' aria-label={t('Replace PDF')}>
          <Banner
            variant='warning'
            headingText={t('Replace {0}?', fileName || t('the current PDF'))}
            messages={[
              t(
                '{0} starts a new review. The current highlights ({1}) and their comments move to the review history and stay readable there.',
                replacement.name,
                review.highlights.length,
              ),
            ]}
          />
          <Flex container={{ gap: 0.5 }}>
            <Button variant='primary' onClick={onConfirmReplace}>
              {t('Replace PDF')}
            </Button>
            <Button onClick={onCancelReplace}>{t('Cancel')}</Button>
          </Flex>
        </Flex>
      )}
      {uploading && (
        <Progress
          variant='bar'
          placement='block'
          value={uploadProgress ?? undefined}
          message={uploadProgress === null ? t('Uploading PDF…') : t('Uploading PDF… {0}%', uploadProgress)}
        />
      )}
      {review.status === 'invalid' && (
        <Banner
          variant='urgent'
          headingText={t('The saved review could not be read')}
          messages={[t(review.invalidReason), t('Editing is turned off so that the saved data is not overwritten.')]}
        />
      )}
      {review.saveStatus === 'error' && (
        <Flex container={{ direction: 'column', alignItems: 'start', gap: 0.5 }} role='alert'>
          <Banner
            variant='urgent'
            headingText={t('{0} change(s) are not saved.', review.unsavedCount)}
            messages={[t(review.saveError || 'The review could not be saved.')]}
          />
          <Button onClick={() => void review.retry()}>{t('Retry saving')}</Button>
        </Flex>
      )}
      {pdfFailed && (
        <Flex container={{ direction: 'column', alignItems: 'start', gap: 0.5 }} role='alert'>
          <Banner
            variant='urgent'
            headingText={t('The annotated PDF could not be updated.')}
            messages={[
              t(
                'Your saved highlights and comments are kept in the case, but the attached PDF does not contain them yet.',
              ),
            ]}
          />
          <Button onClick={onRetryPdf}>{t('Retry updating the PDF')}</Button>
        </Flex>
      )}
      {review.notices.length > 0 && (
        <Banner
          variant='warning'
          headingText={t('Some changes could not be applied')}
          messages={[
            ...new Set(
              review.notices.map(({ reason, text }) =>
                text ? t(reason) + ' ' + t('Your comment was not saved. Copy it if you need it: {0}', text) : t(reason),
              ),
            ),
          ]}
          onDismiss={review.dismissNotices}
        />
      )}
      {selection.kind === 'missing' && (
        <Banner
          variant='warning'
          messages={[
            t(
              'The PDF for this review {0} is no longer attached to the case. Its highlights and comments are listed without the document.',
              fileName ? '(' + fileName + ')' : '',
            ),
          ]}
        />
      )}
      {selection.kind === 'ambiguous' && (
        <Banner
          variant='info'
          messages={[
            t(
              'This review is not linked to a specific PDF and the case has {0} PDFs in the {1} category, so no PDF is shown.',
              selection.candidates,
              category,
            ),
          ]}
        />
      )}
      {messages.map((message) => (
        <Banner key={message.text} variant={message.variant} messages={[message.text]} onDismiss={message.onDismiss} />
      ))}
    </StyledMessages>
  );
};
