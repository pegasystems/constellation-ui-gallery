import { createUID, Text, withConfiguration } from '@pega/cosmos-react-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import '../shared/create-nonce';
import { getMappedKey } from '../shared/utils';

import {
  StyledProgressBar,
  StyledProgressFill,
  StyledProgressHeader,
  StyledProgressFraction,
  StyledProgressRail,
  StyledProgressStatus,
  StyledProgressTrack,
  StyledProgressValue,
} from './styles';
import {
  DEFAULT_REFRESH_INTERVAL_SECONDS,
  formatProgressNumber,
  getPercentage,
  getProgressStatus,
  getRefreshIntervalMs,
  isProgressTone,
  isProgressUpdateStrategy,
  normalizeProgress,
  toFiniteNumber,
  type ProgressSize,
  type ProgressTone,
  type ProgressUpdateStrategy,
} from './utils';

export interface PegaExtensionsProgressBarProps {
  /** Label shown above the progress bar. */
  label: string;
  /** Shows a never-ending progress animation and skips the data page and all refresh strategies. */
  indeterminateOnly?: boolean;
  /** Name of the data page that returns the progress record (the first record if it returns a list). Fetched according to `updateStrategy`. Ignored when `indeterminateOnly` is set. */
  dataPage?: string;
  /** When the data page is fetched: `messaging` on each PCore messaging service update, `interval` on a timer, or `onLoad` once on mount. */
  updateStrategy?: ProgressUpdateStrategy;
  /** Seconds between data page fetches when `updateStrategy` is `interval`. Defaults to 30; values below 10 are raised to 10. */
  refreshIntervalSeconds?: number;
  /** Data page property holding the current progress value. */
  valueProperty?: string;
  /** Data page property holding the minimum progress value. Defaults to 0 when missing. */
  minProperty?: string;
  /** Data page property holding the maximum progress value. Defaults to the minimum plus 100 when missing or not greater than the minimum. */
  maxProperty?: string;
  /** Data page property holding the progress tone (`accent`, `success`, `warning` or `danger`). A valid value overrides the `tone` prop. */
  toneProperty?: string;
  /** Supporting text shown below the label. */
  helperText?: string;
  /** Test identifier. */
  testId?: string;
  /** Default tone of the progress fill, used until or unless the data page provides one. */
  tone?: ProgressTone;
  /** Height of the progress track. */
  size?: ProgressSize;
  /** Shows the status label and the percentage above the bar. Hidden while the progress is indeterminate. */
  showValue?: boolean;
  /** Shows the completed fraction (for example `20 of 80 completed`) below the bar. Hidden while the progress is indeterminate. */
  showFraction?: boolean;
  getPConnect: () => typeof PConnect;
}

/** The id of the case the widget is on, or undefined on a page that has no case context. */
const getCaseID = (pConn: typeof PConnect): string | undefined => {
  try {
    return pConn.getValue(PCore.getConstants().CASE_INFO.CASE_INFO_ID) || undefined;
  } catch {
    return undefined;
  }
};

/** Fills `{name}` placeholders, so a translator can reorder the words of a whole phrase. */
const fillPhrase = (phrase: string, values: Record<string, string>) =>
  phrase.replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);

export function PegaExtensionsProgressBar(props: PegaExtensionsProgressBarProps) {
  const {
    label,
    indeterminateOnly = false,
    dataPage,
    updateStrategy: updateStrategyProp = 'messaging',
    refreshIntervalSeconds = DEFAULT_REFRESH_INTERVAL_SECONDS,
    valueProperty = 'Value',
    minProperty = 'Min',
    maxProperty = 'Max',
    toneProperty = 'Tone',
    helperText,
    testId,
    tone = 'accent',
    size = 'regular',
    showValue = true,
    showFraction = true,
    getPConnect,
  } = props;

  const pConn = getPConnect();
  /* Strings, not getPConnect itself: Pega can hand the widget a new PConnect on store changes, which must not restart the refresh */
  const contextName = pConn.getContextName();
  const caseID = getCaseID(pConn);
  const localize = (text: string) => pConn.getLocalizedValue?.(text) || text;
  const [id] = useState(() => createUID());
  const [value, setValue] = useState<number | undefined>(undefined);
  const [min, setMin] = useState<number | undefined>(undefined);
  const [max, setMax] = useState<number | undefined>(undefined);
  const [dataPageTone, setDataPageTone] = useState<ProgressTone | undefined>(undefined);
  /* Counts reads, so a slow older read cannot overwrite the result of a newer one */
  const latestReadRef = useRef(0);

  const loadFromDataPage = useCallback(() => {
    if (indeterminateOnly || !dataPage) return;
    latestReadRef.current += 1;
    const thisRead = latestReadRef.current;
    /* The data page and the property names come from the Designer, so map them for the current environment */
    const valueKey = getMappedKey(valueProperty);
    const minKey = getMappedKey(minProperty);
    const maxKey = getMappedKey(maxProperty);
    const toneKey = getMappedKey(toneProperty);
    PCore.getDataApiUtils()
      .getData(getMappedKey(dataPage), {}, contextName)
      .then((response: any) => {
        if (thisRead !== latestReadRef.current) return;
        const data = response?.data?.data;
        const record = Array.isArray(data) ? data[0] : data;
        if (record) {
          /* The record is the source of truth: a value that is missing, null, or not a number means no value yet */
          setValue(toFiniteNumber(record[valueKey]));
          setMin(toFiniteNumber(record[minKey]));
          setMax(toFiniteNumber(record[maxKey]));
          setDataPageTone(isProgressTone(record[toneKey]) ? record[toneKey] : undefined);
        }
      })
      .catch(() => {});
  }, [indeterminateOnly, dataPage, valueProperty, minProperty, maxProperty, toneProperty, contextName]);

  /* Another data page or other property names mean the progress read so far no longer applies */
  useEffect(() => {
    setValue(undefined);
    setMin(undefined);
    setMax(undefined);
    setDataPageTone(undefined);
  }, [dataPage, valueProperty, minProperty, maxProperty, toneProperty, indeterminateOnly]);

  /* A read that finishes after the widget is gone must not update it */
  useEffect(
    () => () => {
      latestReadRef.current += 1;
    },
    [],
  );

  const updateStrategy = isProgressUpdateStrategy(updateStrategyProp) ? updateStrategyProp : 'messaging';

  useEffect(() => {
    if (indeterminateOnly || !dataPage) return undefined;

    if (updateStrategy === 'onLoad') {
      loadFromDataPage();
      return undefined;
    }

    const startPolling = () => {
      loadFromDataPage();
      const intervalId = window.setInterval(loadFromDataPage, getRefreshIntervalMs(refreshIntervalSeconds));
      return () => {
        window.clearInterval(intervalId);
      };
    };

    if (updateStrategy === 'interval') return startPolling();

    /* Messaging: on a case, listen for that case's updates; on a page (no case context), listen for the data page itself */
    const filter: { matcher: string; criteria: Record<string, string> } = caseID
      ? { matcher: 'CASE', criteria: { caseId: caseID } }
      : { matcher: 'DATAPAGE_UPDATED', criteria: { datapage: getMappedKey(dataPage) } };

    let subscriptionId: string;
    try {
      subscriptionId = PCore.getMessagingServiceManager().subscribe(filter, loadFromDataPage, contextName);
    } catch {
      /* Messaging service unavailable: fall back to polling */
      return startPolling();
    }
    loadFromDataPage();
    return () => {
      try {
        PCore.getMessagingServiceManager().unsubscribe(subscriptionId);
      } catch {
        /* Messaging service already gone */
      }
    };
  }, [indeterminateOnly, dataPage, updateStrategy, refreshIntervalSeconds, loadFromDataPage, caseID, contextName]);

  const indeterminate = indeterminateOnly || value === undefined;
  const effectiveTone = dataPageTone ?? tone;
  const normalizedMin = Number.isFinite(min) ? (min as number) : 0;
  const normalizedMax = Number.isFinite(max) && (max as number) > normalizedMin ? (max as number) : normalizedMin + 100;
  const normalizedValue = normalizeProgress(value ?? normalizedMin, normalizedMin, normalizedMax);
  const percentage = getPercentage(normalizedValue, normalizedMin, normalizedMax);
  const completedValue = normalizedValue - normalizedMin;
  const totalValue = normalizedMax - normalizedMin;
  const progressText = percentage === 100 ? localize('Complete') : `${percentage}%`;
  const fractionText = fillPhrase(localize('{completed} of {total} completed'), {
    completed: formatProgressNumber(completedValue),
    total: formatProgressNumber(totalValue),
  });
  const statusText = localize(getProgressStatus(percentage, effectiveTone));
  const percentText = fillPhrase(localize('{percentage}% complete'), { percentage: String(percentage) });
  /* The status is part of the spoken value, so it still reaches screen reader users when it is not shown or only a color tells it */
  let ariaValueText = percentText;
  if (indeterminate) ariaValueText = localize('In progress');
  else if (percentage < 100) ariaValueText = `${percentText}, ${statusText}`;
  const progressId = `${id}-progress`;
  const helperId = `${id}-helper`;

  return (
    <StyledProgressBar data-testid={testId}>
      <Text variant='h3'>{label}</Text>
      {helperText && (
        <Text id={helperId} variant='secondary'>
          {helperText}
        </Text>
      )}
      {showValue && !indeterminate && (
        <StyledProgressHeader>
          <StyledProgressStatus $tone={effectiveTone}>{statusText}</StyledProgressStatus>
          <StyledProgressValue>{progressText}</StyledProgressValue>
        </StyledProgressHeader>
      )}
      <StyledProgressRail>
        <StyledProgressTrack
          id={progressId}
          role='progressbar'
          aria-label={label}
          aria-describedby={helperText ? helperId : undefined}
          aria-valuemin={normalizedMin}
          aria-valuemax={normalizedMax}
          aria-valuenow={indeterminate ? undefined : normalizedValue}
          aria-valuetext={ariaValueText}
          $size={size}
        >
          <StyledProgressFill
            $complete={percentage === 100 && !indeterminate}
            $indeterminate={indeterminate}
            $percentage={percentage}
            $tone={effectiveTone}
          />
        </StyledProgressTrack>
        {showFraction && !indeterminate && <StyledProgressFraction>{fractionText}</StyledProgressFraction>}
      </StyledProgressRail>
    </StyledProgressBar>
  );
}

export default withConfiguration(PegaExtensionsProgressBar);
