import { Banner, Button, Icon, Progress } from '@pega/cosmos-react-core';
import type { AttachmentSelection } from '../attachments';
import type { ReviewStore } from '../hooks/useReviewStore';
import { useTranslate } from '../localization';

export type Message = { text: string; variant: 'urgent' | 'warning' | 'success' | 'info'; onDismiss?: () => void };

/* Saved, saving or unsaved state of the review, shown next to the title. */
export const SaveState = ({
  review,
  formMode,
  updatingPdf,
}: {
  review: ReviewStore;
  formMode: boolean;
  /* True while the annotated copy of the PDF does not yet contain the saved changes. */
  updatingPdf: boolean;
}) => {
  const t = useTranslate();
  if (review.saveStatus === 'saving') {
    return (
      <span className='save-state' role='status'>
        <Progress variant='ring' placement='inline' message={t('Saving…')} />
        {t('Saving…')}
      </span>
    );
  }
  if (review.unsavedCount > 0) {
    return (
      <span className='save-state unsaved' role='status'>
        <Icon name='warn' />
        {t('{0} unsaved changes', review.unsavedCount)}
      </span>
    );
  }
  if (updatingPdf) {
    return (
      <span className='save-state' role='status'>
        <Progress variant='ring' placement='inline' message={t('Updating the annotated PDF…')} />
        {t('Updating the annotated PDF…')}
      </span>
    );
  }
  if (review.saveStatus === 'saved') {
    return (
      <span className='save-state saved' role='status'>
        <Icon name='check' />
        {formMode ? t('Changes kept; submit the form to save them') : t('All changes saved')}
      </span>
    );
  }
  return <span className='save-state' role='status' />;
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
}: {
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
}) => {
  const t = useTranslate();
  const fileName = review.document?.fileName;
  const highlightCount = review.highlights.length;
  return (
    <div className='banners'>
      {replacement && (
        <div role='alertdialog' aria-label={t('Replace PDF')}>
          <Banner
            variant='warning'
            headingText={t('Replace {0}?', fileName || t('the current PDF'))}
            messages={[
              t(
                '{0} starts a new review. The {1} current highlights and their comments move to the review history and stay readable there.',
                replacement.name,
                highlightCount,
              ),
            ]}
          />
          <div className='banner-actions'>
            <Button variant='primary' onClick={onConfirmReplace}>
              {t('Replace PDF')}
            </Button>
            <Button variant='secondary' onClick={onCancelReplace}>
              {t('Cancel')}
            </Button>
          </div>
        </div>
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
          messages={[
            t(review.invalidReason ?? ''),
            t('Editing is turned off so that the saved data is not overwritten.'),
          ]}
        />
      )}
      {review.saveStatus === 'error' && (
        <div role='alert'>
          <Banner
            variant='urgent'
            headingText={t('{0} change(s) are not saved.', review.unsavedCount)}
            messages={[t(review.saveError || 'The review could not be saved.')]}
          />
          <div className='banner-actions'>
            <Button variant='secondary' onClick={() => void review.retry()}>
              {t('Retry saving')}
            </Button>
          </div>
        </div>
      )}
      {pdfFailed && (
        <div role='alert'>
          <Banner
            variant='urgent'
            headingText={t('The annotated PDF could not be updated.')}
            messages={[
              t(
                'Your saved highlights and comments are kept in the case, but the attached PDF does not contain them yet.',
              ),
            ]}
          />
          <div className='banner-actions'>
            <Button variant='secondary' onClick={onRetryPdf}>
              {t('Retry updating the PDF')}
            </Button>
          </div>
        </div>
      )}
      {review.notice.length > 0 && (
        <Banner
          variant='warning'
          headingText={t('Some changes could not be applied')}
          messages={review.notice.map((reason) => t(reason))}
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
    </div>
  );
};
