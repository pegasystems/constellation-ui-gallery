import { memo, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, DateTimeDisplay, Icon, Text, TextArea } from '@pega/cosmos-react-core';
import {
  canModifyComment,
  canRemoveHighlight,
  type ArchiveEntry,
  type Highlight,
  type Operator,
  type ReviewComment,
  type TextLocation,
} from '../review-model';
import { useTranslate, type Translate } from '../localization';

/* "p. 3 · line 12", "p. 3 · lines 12–14" or "p. 3 · line number unavailable". */
export const formatLocation = (t: Translate, location: TextLocation | undefined, page: number) => {
  const at = location ?? { page };
  const { startLine, endLine } = at;
  if (!startLine) return t('p. {0} · line number unavailable', at.page);
  if (!endLine || endLine === startLine) return t('p. {0} · line {1}', at.page, startLine);
  return t('p. {0} · lines {1}–{2}', at.page, startLine, endLine);
};

export type CommentActions = {
  onAddComment: (highlightId: string, body: string) => void;
  onEditComment: (highlightId: string, comment: ReviewComment, body: string) => void;
  onDeleteComment: (highlightId: string, comment: ReviewComment) => void;
  onRemoveHighlight: (highlight: Highlight) => void;
};

type PanelProps = CommentActions & {
  highlights: Highlight[];
  activeId: string;
  operator: Operator | null;
  editable: boolean;
  drafts: Record<string, string>;
  onDraftChange: (highlightId: string, text: string) => void;
  /* Selects a highlight and shows it in the PDF. */
  onShow: (id: string) => void;
  archive: ArchiveEntry[];
};

const CommentItem = ({
  highlightId,
  comment,
  canModify,
  onEdit,
  onDelete,
}: {
  highlightId: string;
  comment: ReviewComment;
  canModify: boolean;
  onEdit: CommentActions['onEditComment'];
  onDelete: CommentActions['onDeleteComment'];
}) => {
  const t = useTranslate();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(comment.body);
  const save = (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (body && body !== comment.body) onEdit(highlightId, comment, body);
    setEditing(false);
  };
  return (
    <li className='comment'>
      <div className='comment-meta'>
        <Text variant='primary' as='strong'>
          {comment.author?.name || t('Unknown reviewer')}
        </Text>
        {comment.author && (
          <Text variant='secondary' className='operator-id'>
            {t('Operator ID: {0}', comment.author.id)}
          </Text>
        )}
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
      </div>
      {editing ? (
        <form className='comment-form' onSubmit={save}>
          <TextArea
            label={t('Edit comment')}
            labelHidden
            value={text}
            autoResize
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === 'Escape') setEditing(false);
            }}
          />
          <div className='comment-actions'>
            <Button variant='secondary' compact onClick={() => setEditing(false)}>
              {t('Cancel')}
            </Button>
            <Button variant='primary' compact type='submit' disabled={!text.trim()}>
              {t('Save')}
            </Button>
          </div>
        </form>
      ) : (
        <p className='comment-body'>{comment.body}</p>
      )}
      {canModify && !editing && (
        <div className='comment-actions'>
          <Button
            variant='simple'
            icon
            compact
            label={t('Edit comment')}
            onClick={() => {
              setText(comment.body);
              setEditing(true);
            }}
          >
            <Icon name='pencil' />
          </Button>
          <Button
            variant='simple'
            icon
            compact
            label={t('Delete comment')}
            onClick={() => onDelete(highlightId, comment)}
          >
            <Icon name='trash' />
          </Button>
        </div>
      )}
    </li>
  );
};

const Thread = memo(
  ({
    highlight,
    active,
    operator,
    editable,
    draft,
    onDraftChange,
    onShow,
    onAddComment,
    onEditComment,
    onDeleteComment,
    onRemoveHighlight,
  }: Omit<PanelProps, 'highlights' | 'activeId' | 'drafts' | 'archive'> & {
    highlight: Highlight;
    active: boolean;
    draft: string;
  }) => {
    const t = useTranslate();
    const ref = useRef<HTMLElement>(null);
    // Bring the thread into view when it is selected from the PDF.
    useEffect(() => {
      if (active) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, [active]);
    const canComment = editable && operator !== null;
    const submit = (event: FormEvent) => {
      event.preventDefault();
      const body = draft.trim();
      if (!body) return;
      onAddComment(highlight.id, body);
      onDraftChange(highlight.id, '');
    };
    return (
      <article
        ref={ref}
        className={active ? 'thread active' : 'thread'}
        data-thread-id={highlight.id}
        aria-current={active ? 'true' : undefined}
        tabIndex={-1}
      >
        <div className='thread-head'>
          <button
            type='button'
            className='location-button'
            onClick={() => onShow(highlight.id)}
            aria-label={t('Show highlight on {0}', formatLocation(t, highlight.location, highlight.page))}
          >
            {formatLocation(t, highlight.location, highlight.page)}
          </button>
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
        </div>
        {highlight.createdBy && <Text variant='secondary'>{t('Highlighted by {0}', highlight.createdBy.name)}</Text>}
        {highlight.text && <blockquote>{highlight.text}</blockquote>}
        {highlight.comments.length > 0 && (
          <ul className='comment-list' aria-label={t('Comments')}>
            {highlight.comments.map((comment) => (
              <CommentItem
                key={comment.id}
                highlightId={highlight.id}
                comment={comment}
                canModify={editable && canModifyComment(comment, operator)}
                onEdit={onEditComment}
                onDelete={onDeleteComment}
              />
            ))}
          </ul>
        )}
        {active && canComment && (
          <form className='comment-form' onSubmit={submit}>
            <TextArea
              label={t('Add a comment')}
              labelHidden
              placeholder={t('Add a comment')}
              value={draft}
              autoResize
              onChange={(event) => onDraftChange(highlight.id, event.target.value)}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event as unknown as FormEvent);
              }}
            />
            <div className='comment-actions'>
              <Button variant='primary' compact type='submit' disabled={!draft.trim()}>
                {t('Add comment')}
              </Button>
            </div>
          </form>
        )}
        {!active && draft.trim() && <Text variant='secondary'>{t('Unsent draft')}</Text>}
      </article>
    );
  },
);

const History = ({ archive }: { archive: ArchiveEntry[] }) => {
  const t = useTranslate();
  if (!archive.length) return null;
  return (
    <details className='history'>
      <summary>{t('Review history ({0})', archive.length)}</summary>
      {archive.map((entry) => (
        <section className='history-entry' key={entry.attachmentId + entry.archivedAt}>
          <Text variant='primary' as='strong'>
            {entry.fileName || t('Unnamed PDF')}
          </Text>
          <div>
            <Text variant='secondary'>
              {t('Replaced')} <DateTimeDisplay variant='datetime' value={entry.archivedAt} /> ·{' '}
              {t('{0} highlights', entry.highlights.length)}
            </Text>
          </div>
          {entry.highlights.map((highlight) => (
            <div key={highlight.id}>
              <Text variant='secondary'>{formatLocation(t, highlight.location, highlight.page)}</Text>
              <blockquote>{highlight.text}</blockquote>
              <ul className='comment-list'>
                {highlight.comments.map((comment) => (
                  <li className='comment' key={comment.id}>
                    <Text variant='primary' as='strong'>
                      {comment.author?.name || t('Unknown reviewer')}
                    </Text>{' '}
                    {comment.author && (
                      <Text variant='secondary' className='operator-id'>
                        {t('Operator ID: {0}', comment.author.id)}
                      </Text>
                    )}
                    <p className='comment-body'>{comment.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </details>
  );
};

/* Highlights in document order with their comment threads, followed by the history of replaced PDFs. */
export const ReviewPanel = memo(({ highlights, activeId, drafts, archive, ...rest }: PanelProps) => {
  const t = useTranslate();
  const ordered = [...highlights].sort((a, b) => a.page - b.page || (a.boxes[0]?.top ?? 0) - (b.boxes[0]?.top ?? 0));
  const count = highlights.reduce((sum, item) => sum + item.comments.length, 0);
  return (
    <aside className='comments' aria-label={t('Review comments')}>
      <div className='panel-heading'>
        <Text variant='h3'>{t('Comments')}</Text>
        <Text variant='secondary'>{t('{0} highlights · {1} comments', highlights.length, count)}</Text>
      </div>
      {ordered.length === 0 && (
        <div className='panel-empty'>
          <Text variant='secondary'>
            {rest.editable
              ? t('Select text in the PDF and choose Highlight to start a comment thread.')
              : t('No highlights yet.')}
          </Text>
        </div>
      )}
      {ordered.map((highlight) => (
        <Thread
          key={highlight.id}
          highlight={highlight}
          active={highlight.id === activeId}
          draft={drafts[highlight.id] ?? ''}
          {...rest}
        />
      ))}
      <History archive={archive} />
    </aside>
  );
});
