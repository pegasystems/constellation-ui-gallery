import { useLayoutEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button, Flex, Text } from '@pega/cosmos-react-core';

import {
  configProps,
  createKeyMappingStubs,
  createProgressDataPageResponse,
  jobLifecycleScenarios,
  jobLifecycleTotal,
  rapidProgressSteps,
  type JobScenario,
  type ProgressStep,
} from './mock';
import { PegaExtensionsProgressBar, type PegaExtensionsProgressBarProps } from './index';

type StoryArgs = Omit<PegaExtensionsProgressBarProps, 'getPConnect'>;

/* Defined once so the widget does not see a new getPConnect, and re-subscribe, every time a story re-renders */
const getPConnect = () =>
  ({
    getValue: () => 'WORK-1',
    getLocalizedValue: (text: string) => text,
    getContextName: () => 'primary',
  }) as unknown as typeof PConnect;

const renderProgressBar = (args: StoryArgs) => <PegaExtensionsProgressBar {...args} getPConnect={getPConnect} />;

/* Fake PCore so the widget can fetch and subscribe via the messaging service in Storybook */
const stubPCore = (getData: () => Promise<unknown>) => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({ getData }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;
};

type ProgressFilter = {
  matcher: string;
  criteria: Record<string, string>;
};

type ProgressSubscription = {
  filter: ProgressFilter;
  handler: () => void;
};

type ScriptedUpdateOptions = {
  intervalMs?: number;
  max?: number;
  /** Called with the index of the step the data page now reports, after the socket advances to it. */
  onStep?: (stepIndex: number) => void;
};

/* Simulates a backend socket updating the data page before notifying the messaging service. */
const stubPCoreWithScriptedUpdates = (
  steps: ProgressStep[],
  args: StoryArgs,
  { intervalMs = 1000, max = 100, onStep }: ScriptedUpdateOptions = {},
) => {
  let step = 0;
  let nextSubscriptionId = 0;
  let socketIntervalId: number | undefined;
  const subscriptions = new Map<string, ProgressSubscription>();

  const routeSocketMessage = () => {
    const socketMessage = {
      filter: {
        matcher: 'CASE',
        criteria: { caseId: 'WORK-1' },
      },
      message: {
        datapage: 'D_ExportJobProgress',
      },
    };

    subscriptions.forEach(({ filter, handler }) => {
      if (
        filter.matcher === socketMessage.filter.matcher &&
        filter.criteria.caseId === socketMessage.filter.criteria.caseId
      ) {
        handler();
      }
    });
  };

  const startSocket = () => {
    socketIntervalId = window.setInterval(() => {
      if (step < steps.length - 1) {
        step += 1;
        onStep?.(step);
      }
      routeSocketMessage();
    }, intervalMs);
  };

  const stopSocket = () => {
    if (socketIntervalId !== undefined) {
      window.clearInterval(socketIntervalId);
      socketIntervalId = undefined;
    }
  };

  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve(createProgressDataPageResponse(args, steps[step].value, 0, max, steps[step].tone)),
    }),
    getMessagingServiceManager: () => ({
      subscribe: (filter: ProgressFilter, handler: () => void) => {
        const subscriptionId = `subscription-${nextSubscriptionId++}`;
        subscriptions.set(subscriptionId, { filter, handler });
        if (subscriptions.size === 1) startSocket();
        return subscriptionId;
      },
      unsubscribe: (subscriptionId: string) => {
        subscriptions.delete(subscriptionId);
        if (subscriptions.size === 0) stopSocket();
      },
    }),
  } as unknown as typeof PCore;
};

const stubPCoreWithRapidUpdates = (values: number[], args: StoryArgs, intervalMs = 1000) =>
  stubPCoreWithScriptedUpdates(
    values.map((value) => ({ phase: 'Running', note: '', value })),
    args,
    { intervalMs },
  );

/* Serves the next value on every fetch, as a data page polled on a timer would */
const stubPCoreWithPolling = (steps: number[], args: StoryArgs) => {
  let step = 0;
  stubPCore(() => {
    const value = steps[Math.min(step, steps.length - 1)];
    step += 1;
    return Promise.resolve(createProgressDataPageResponse(args, value, 0, 100));
  });
};

type JobLifecycleStoryArgs = StoryArgs & {
  /** Scripted run the simulated month-end statement run follows: finishes cleanly, stalls and recovers, or fails. */
  scenario: JobScenario;
};

const LIFECYCLE_STEP_INTERVAL_MS = 1500;

/* Gives every scripted update a stable id, so the append-only event log is keyed by id and not by array position */
const keyedScenarios = Object.fromEntries(
  Object.entries(jobLifecycleScenarios).map(([name, steps]) => [
    name,
    steps.map((step, index) => ({ ...step, id: `${name}-${index}` })),
  ]),
) as Record<JobScenario, (ProgressStep & { id: string })[]>;

/* One run of the job. Remount it (through its key) to start the script over. */
const JobLifecycleRun = ({ scenario, ...args }: JobLifecycleStoryArgs) => {
  const script = keyedScenarios[scenario];
  const [stepIndex, setStepIndex] = useState(0);

  /* Once per mount: installs the fake PCore whose socket walks through the script. A layout effect runs before the widget's own passive effects fetch from it. */
  useLayoutEffect(() => {
    stubPCoreWithScriptedUpdates(script, args, {
      intervalMs: LIFECYCLE_STEP_INTERVAL_MS,
      max: jobLifecycleTotal,
      onStep: setStepIndex,
    });
    /* No dependencies: the run is remounted, not updated, when its scenario changes */
  }, []);

  return (
    <Flex container={{ direction: 'column', gap: 3 }}>
      {renderProgressBar(args)}
      <Flex container={{ direction: 'column', gap: 1 }}>
        <Text variant='h3'>What the data page reported</Text>
        {/* Cosmos resets list padding, so give the numbers room instead of letting them hang outside the page */}
        <ol style={{ margin: 0, paddingInlineStart: '1.5rem' }}>
          {script.slice(0, stepIndex + 1).map(({ id, phase, note, value, tone }) => (
            <li key={id}>
              <strong>{phase}</strong>
              {value === undefined
                ? ' (no value yet)'
                : ` (${value} of ${jobLifecycleTotal}${tone ? `, tone: ${tone}` : ''})`}
              {`: ${note}`}
            </li>
          ))}
        </ol>
      </Flex>
    </Flex>
  );
};

const JobLifecycleDemo = (args: JobLifecycleStoryArgs) => {
  const [run, setRun] = useState(0);

  return (
    <Flex container={{ direction: 'column', gap: 3 }}>
      <JobLifecycleRun key={`${args.scenario}-${run}`} {...args} />
      <Flex container={{ justify: 'start' }}>
        <Button onClick={() => setRun((current) => current + 1)}>Replay</Button>
      </Flex>
    </Flex>
  );
};

/* The Docs page renders every story in one window, and each story installs its own fake PCore there, so the examples would overwrite each other's data. Rendering an example in its own frame keeps its PCore to itself. */
const inOwnFrame = (iframeHeight: number) => ({ docs: { story: { inline: false, iframeHeight } } });

/* Controls that only apply while the widget reads a data page, so they follow the Designer's visibility rules */
const whenNotIndeterminate = { arg: 'indeterminateOnly', eq: false } as const;

const meta = {
  title: 'Widgets/Progress Bar',
  component: PegaExtensionsProgressBar,
  args: {
    indeterminateOnly: false,
    getPConnect,
  },
  argTypes: {
    dataPage: { if: whenNotIndeterminate },
    updateStrategy: { if: whenNotIndeterminate },
    refreshIntervalSeconds: {
      control: { type: 'number', min: 10 },
      if: { arg: 'updateStrategy', eq: 'interval' },
    },
    valueProperty: { if: whenNotIndeterminate },
    minProperty: { if: whenNotIndeterminate },
    maxProperty: { if: whenNotIndeterminate },
    toneProperty: { if: whenNotIndeterminate },
    showValue: { if: whenNotIndeterminate },
    showFraction: { if: whenNotIndeterminate },
    getPConnect: { table: { disable: true } },
  },
} satisfies Meta<typeof PegaExtensionsProgressBar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => {
    stubPCoreWithRapidUpdates(rapidProgressSteps, args);
    return renderProgressBar(args);
  },
  args: configProps,
};

export const PollingInterval: Story = {
  parameters: inOwnFrame(170),
  render: (args) => {
    stubPCoreWithPolling(rapidProgressSteps, args);
    return renderProgressBar(args);
  },
  args: {
    ...configProps,
    label: 'Polled export progress',
    updateStrategy: 'interval',
    refreshIntervalSeconds: 10,
    helperText: 'The data page is fetched every few seconds, whether or not anything changed.',
  },
};

export const LoadOnce: Story = {
  parameters: inOwnFrame(170),
  render: (args) => {
    stubPCore(() => Promise.resolve(createProgressDataPageResponse(args, 64, 0, 100)));
    return renderProgressBar(args);
  },
  args: {
    ...configProps,
    label: 'Report progress',
    updateStrategy: 'onLoad',
    helperText: 'Fetched once when the page opens; reload the page to see newer progress.',
  },
};

export const Complete: Story = {
  parameters: inOwnFrame(170),
  render: (args) => {
    stubPCore(() => Promise.resolve(createProgressDataPageResponse(args, 100, 0, 100)));
    return renderProgressBar(args);
  },
  args: {
    ...configProps,
    label: 'Backup job progress',
    tone: 'success',
    helperText: 'The backup job finished processing all records.',
  },
};

export const AtRisk: Story = {
  parameters: inOwnFrame(190),
  render: (args) => {
    stubPCore(() => Promise.resolve(createProgressDataPageResponse(args, 42, 20, 100, 'warning')));
    return renderProgressBar(args);
  },
  args: {
    ...configProps,
    label: 'Sync job progress',
    valueProperty: 'Completed',
    minProperty: 'Start',
    maxProperty: 'Total',
    toneProperty: 'Status',
    tone: 'accent',
    size: 'large',
    helperText: 'Updates have slowed; the sync job may be stalled.',
  },
};

/* Walks one month-end statement run from queued to delivered, and lets the data page drive the tone */
export const JobLifecycle: StoryObj<JobLifecycleStoryArgs> = {
  parameters: inOwnFrame(480),
  render: (args) => <JobLifecycleDemo {...args} />,
  argTypes: {
    scenario: {
      options: ['success', 'stalled', 'failure'],
      labels: {
        success: 'Finishes cleanly',
        stalled: 'Stalls, then recovers',
        failure: 'Fails',
      },
      control: {
        type: 'inline-radio',
      },
    },
  },
  args: {
    ...configProps,
    label: 'Month-end statement run',
    dataPage: 'D_StatementRunProgress',
    helperText:
      'Statements are gathered, generated and delivered in stages. The run reports its own tone, so the bar warns before it fails.',
    size: 'large',
    scenario: 'success',
  },
};

export const Continuous: Story = {
  parameters: inOwnFrame(110),
  /* indeterminateOnly mode never fetches or subscribes */
  render: (args) => renderProgressBar(args),
  args: {
    ...configProps,
    label: 'Indexing job',
    indeterminateOnly: true,
    dataPage: undefined,
    helperText: 'Runs continuously while the indexing job is in progress.',
  },
};
