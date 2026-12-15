import { useEffect, useState, type FormEvent } from 'react';
import { Button, Icon, Text } from '@pega/cosmos-react-core';
import { useTranslate } from '../localization';

export const MIN_SCALE = 0.5;
export const MAX_SCALE = 3;
const STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export const zoomStep = (scale: number, direction: 1 | -1) => {
  const next =
    direction > 0
      ? STEPS.find((step) => step > scale + 0.001)
      : [...STEPS].reverse().find((step) => step < scale - 0.001);
  return next ?? (direction > 0 ? MAX_SCALE : MIN_SCALE);
};

type ToolbarProps = {
  scale: number;
  fitWidth: boolean;
  page: number;
  pageCount: number;
  onScale: (scale: number) => void;
  onFitWidth: () => void;
  onPage: (page: number) => void;
};

/* Zoom, fit-to-width and page navigation for the PDF viewer. */
export const ViewerToolbar = ({ scale, fitWidth, page, pageCount, onScale, onFitWidth, onPage }: ToolbarProps) => {
  const t = useTranslate();
  const [typed, setTyped] = useState(String(page));
  useEffect(() => setTyped(String(page)), [page]);
  const go = (event: FormEvent) => {
    event.preventDefault();
    const target = Math.min(pageCount, Math.max(1, Math.round(Number(typed)) || page));
    setTyped(String(target));
    onPage(target);
  };
  const disabled = pageCount === 0;
  return (
    <div className='toolbar' role='toolbar' aria-label={t('PDF viewer controls')}>
      <div className='group'>
        <Button
          variant='simple'
          icon
          compact
          label={t('Previous page')}
          disabled={disabled || page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <Icon name='caret-left' />
        </Button>
        <form onSubmit={go} className='group'>
          <input
            className='page-input'
            aria-label={t('Page number')}
            inputMode='numeric'
            value={disabled ? '' : typed}
            disabled={disabled}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={go}
          />
          <Text variant='secondary'>{t('of {0}', pageCount)}</Text>
        </form>
        <Button
          variant='simple'
          icon
          compact
          label={t('Next page')}
          disabled={disabled || page >= pageCount}
          onClick={() => onPage(page + 1)}
        >
          <Icon name='caret-right' />
        </Button>
      </div>
      <span className='spacer' />
      <div className='group'>
        <Button
          variant='simple'
          icon
          compact
          label={t('Zoom out')}
          disabled={disabled || scale <= MIN_SCALE}
          onClick={() => onScale(zoomStep(scale, -1))}
        >
          <Icon name='minus' />
        </Button>
        <span className='zoom-value' aria-live='polite'>
          {Math.round(scale * 100)}%
        </span>
        <Button
          variant='simple'
          icon
          compact
          label={t('Zoom in')}
          disabled={disabled || scale >= MAX_SCALE}
          onClick={() => onScale(zoomStep(scale, 1))}
        >
          <Icon name='plus' />
        </Button>
        <Button
          variant='simple'
          icon
          compact
          label={t('Fit to width')}
          aria-pressed={fitWidth}
          disabled={disabled}
          onClick={onFitWidth}
        >
          <Icon name='arrow-left-right' />
        </Button>
      </div>
    </div>
  );
};
