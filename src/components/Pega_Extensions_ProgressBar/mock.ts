import type { ProgressTone } from './utils';

export interface ProgressDataPageProps {
  valueProperty?: string;
  minProperty?: string;
  maxProperty?: string;
  toneProperty?: string;
}

/**
 * The PCore helpers behind `getMappedKey`. With no mapping this is the identity mapping used on Platform; pass a
 * mapping to rename keys the way Launchpad can, so a test can prove the widget never reads raw Platform names.
 */
export const createKeyMappingStubs = (mapping: Record<string, string> = {}) => ({
  getNameSpaceUtils: () => ({ getDefaultQualifiedName: (name: string) => name }),
  getEnvironmentInfo: () => ({ getKeyMapping: (key: string) => mapping[key] ?? key }),
});

export const configProps = {
  label: 'Export job progress',
  dataPage: 'D_ExportJobProgress',
  valueProperty: 'Value',
  minProperty: 'Min',
  maxProperty: 'Max',
  toneProperty: 'Tone',
  helperText: 'Progress is streamed by the export job several times a second.',
  testId: 'ProgressBar-12345678',
  tone: 'accent' as const,
  size: 'regular' as const,
  showValue: true,
  showFraction: true,
};

/** `value` is left out of the record when undefined, as a job that is queued but has not started reporting yet. */
export const createProgressDataPageResponse = (
  props: ProgressDataPageProps,
  value: number | undefined,
  min: number,
  max: number,
  tone?: ProgressTone,
) => {
  const record: Record<string, number | string> = {
    [props.minProperty ?? 'Min']: min,
    [props.maxProperty ?? 'Max']: max,
  };

  if (value !== undefined) {
    record[props.valueProperty ?? 'Value'] = value;
  }

  if (tone) {
    record[props.toneProperty ?? 'Tone'] = tone;
  }

  return {
    data: {
      data: [record],
    },
  };
};

/* Successive values the export job reports as it streams rapid, roughly once-a-second progress updates */
export const rapidProgressSteps = [12, 27, 41, 58, 73, 89, 100];

/** One update the simulated statement run reports on the data page. */
export interface ProgressStep {
  /** Stage the run is in, shown in the story's event log only. */
  phase: string;
  /** What happened, shown in the story's event log only. */
  note: string;
  /** Statements completed so far. Undefined while the run is queued and has not reported progress yet. */
  value?: number;
  /** Tone the run reports through the data page. Leave out to keep the configured `tone`. */
  tone?: ProgressTone;
}

export type JobScenario = 'success' | 'stalled' | 'failure';

/** Total customer statements the simulated month-end run has to produce and deliver. */
export const jobLifecycleTotal = 1200;

const queued = { phase: 'Queued', note: 'Waiting for a free processing slot, so no progress is reported yet.' };
const gathering = { phase: 'Gathering account data', note: 'Collecting balances and transactions for each customer.' };
const generating = { phase: 'Generating statements', note: 'Creating a statement document for each customer.' };
const delivering = { phase: 'Delivering', note: 'Sending each statement to the customer by their preferred channel.' };
const complete = {
  phase: 'Complete',
  note: 'All statements were delivered. The run reports the success tone.',
  tone: 'success' as const,
};

/* Scripted runs of one month-end statement run. Each entry is one data page update, in the order the run reports them. */
export const jobLifecycleScenarios: Record<JobScenario, ProgressStep[]> = {
  success: [
    queued,
    { ...gathering, value: 96 },
    { ...gathering, value: 288 },
    { ...generating, value: 480 },
    { ...generating, value: 660 },
    { ...generating, value: 840 },
    { ...delivering, value: 1020 },
    { ...delivering, value: 1140 },
    { ...complete, value: 1200 },
  ],
  stalled: [
    queued,
    { ...gathering, value: 120 },
    { ...generating, value: 336 },
    { ...generating, value: 504 },
    {
      ...generating,
      note: 'The document service is responding slowly. The run reports the warning tone.',
      value: 504,
      tone: 'warning',
    },
    {
      ...generating,
      note: 'Still waiting on the document service, so no new statements were produced.',
      value: 504,
      tone: 'warning',
    },
    { ...generating, note: 'The document service recovered. The run drops the warning tone.', value: 696 },
    { ...delivering, value: 972 },
    { ...complete, value: 1200 },
  ],
  failure: [
    queued,
    { ...gathering, value: 144 },
    { ...generating, value: 372 },
    { ...delivering, value: 588 },
    {
      ...delivering,
      note: 'The mail gateway rejected a batch and the run is retrying. It reports the warning tone.',
      value: 588,
      tone: 'warning',
    },
    {
      phase: 'Failed',
      note: 'The retry was rejected too, so delivery stopped. The run reports the danger tone and needs an operator.',
      value: 588,
      tone: 'danger',
    },
  ],
};
