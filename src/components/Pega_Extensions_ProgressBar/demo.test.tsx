import type { ReactElement } from 'react';
import { act, render, screen } from '@testing-library/react';
import { composeStories } from '@storybook/react';
import '@testing-library/jest-dom';

import * as DemoStories from './demo.stories';
import { createKeyMappingStubs } from './mock';
import { PegaExtensionsProgressBar, type PegaExtensionsProgressBarProps } from './index';

const { Default, Complete, AtRisk, Continuous, PollingInterval, JobLifecycle } = composeStories(DemoStories);

test('loads its first value from the data page and renders accessible values', async () => {
  render(<Default />);

  const progress = await screen.findByRole('progressbar', { name: 'Export job progress' });
  expect(progress).toHaveAttribute('aria-valuenow', '12');
  expect(progress).toHaveAttribute('aria-valuemax', '100');
  expect(screen.getByText('12%')).toBeVisible();
  expect(screen.getByText('On track')).toBeVisible();
  expect(screen.getByText('12 of 100 completed')).toBeVisible();
});

test('refreshes the data page after a socket message reaches the messaging service', async () => {
  jest.useFakeTimers();
  try {
    render(<Default />);

    const progress = await screen.findByRole('progressbar', { name: 'Export job progress' });
    expect(await screen.findByText('12%')).toBeVisible();
    expect(progress).toHaveAttribute('aria-valuenow', '12');

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(progress).toHaveAttribute('aria-valuenow', '27');
    expect(screen.getByText('27%')).toBeVisible();
  } finally {
    jest.useRealTimers();
  }
});

test('can hide the completed fraction', async () => {
  render(<Default showFraction={false} />);

  await screen.findByRole('progressbar', { name: 'Export job progress' });
  expect(await screen.findByText('12%')).toBeVisible();
  expect(screen.queryByText('12 of 100 completed')).not.toBeInTheDocument();
});

test('renders completion state', async () => {
  render(<Complete />);

  const progress = await screen.findByRole('progressbar', { name: 'Backup job progress' });
  expect(progress).toHaveAttribute('aria-valuenow', '100');
  expect(progress).toHaveAttribute('aria-valuetext', '100% complete');
  expect(screen.getByText('100 of 100 completed')).toBeVisible();
});

test('renders an at-risk state', async () => {
  render(<AtRisk />);

  const progress = await screen.findByRole('progressbar', { name: 'Sync job progress' });
  expect(progress).toHaveAttribute('aria-valuemin', '20');
  expect(progress).toHaveAttribute('aria-valuemax', '100');
  expect(progress).toHaveAttribute('aria-valuenow', '42');
  expect(screen.getByText('22 of 80 completed')).toBeVisible();
  expect(screen.getByText('At risk')).toBeVisible();
});

test('stays indeterminate until the data page resolves', () => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({ getData: () => new Promise(() => {}) }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  render(
    <PegaExtensionsProgressBar label='Import job progress' dataPage='D_ImportJobProgress' getPConnect={getPConnect} />,
  );

  const progress = screen.getByRole('progressbar', { name: 'Import job progress' });
  expect(progress).not.toHaveAttribute('aria-valuenow');
  expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
  expect(screen.queryByText(/completed/)).not.toBeInTheDocument();
});

test('runs continuously with no data page or PCore involved', () => {
  delete (window as { PCore?: typeof PCore }).PCore;

  render(<Continuous />);

  const progress = screen.getByRole('progressbar', { name: 'Indexing job' });
  expect(progress).not.toHaveAttribute('aria-valuenow');
  expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
});

test('offsets progress from a non-zero minimum reported by the data page', async () => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 50, Min: 20, Max: 100 }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  render(<PegaExtensionsProgressBar label='Gauge progress' dataPage='D_GaugeProgress' getPConnect={getPConnect} />);

  const progress = await screen.findByRole('progressbar', { name: 'Gauge progress' });
  expect(progress).toHaveAttribute('aria-valuemin', '20');
  expect(progress).toHaveAttribute('aria-valuemax', '100');
  expect(progress).toHaveAttribute('aria-valuenow', '50');
  expect(await screen.findByText('38%')).toBeVisible();
});

test('lets the data page override the static tone', async () => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 30, Max: 100, Tone: 'danger' }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  render(
    <PegaExtensionsProgressBar label='Failing job' tone='accent' dataPage='D_FailingJob' getPConnect={getPConnect} />,
  );

  expect(await screen.findByText('Needs attention')).toBeVisible();
});

test('ignores an invalid tone reported by the data page', async () => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 30, Max: 100, Tone: 'not-a-tone' }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  render(
    <PegaExtensionsProgressBar label='Steady job' tone='accent' dataPage='D_SteadyJob' getPConnect={getPConnect} />,
  );

  expect(await screen.findByText('On track')).toBeVisible();
});

test('falls back to the static tone when the tone property no longer resolves', async () => {
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 30, Max: 100, Tone: 'danger' }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe: () => 'subscription-id',
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  const { rerender } = render(
    <PegaExtensionsProgressBar label='Job' tone='accent' dataPage='D_Job' getPConnect={getPConnect} />,
  );
  expect(await screen.findByText('Needs attention')).toBeVisible();

  rerender(
    <PegaExtensionsProgressBar
      label='Job'
      tone='accent'
      toneProperty='MissingField'
      dataPage='D_Job'
      getPConnect={getPConnect}
    />,
  );
  expect(await screen.findByText('On track')).toBeVisible();
});

test('subscribes to and unsubscribes from the PCore messaging service', () => {
  const subscribe = jest.fn(() => 'subscription-id');
  const unsubscribe = jest.fn();
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 10, Max: 100 }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe,
      unsubscribe,
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  const { unmount } = render(
    <PegaExtensionsProgressBar label='Live export progress' dataPage='D_ExportJobProgress' getPConnect={getPConnect} />,
  );

  expect(subscribe).toHaveBeenCalledWith(
    { matcher: 'CASE', criteria: { caseId: 'WORK-1' } },
    expect.any(Function),
    'primary',
  );

  unmount();

  expect(unsubscribe).toHaveBeenCalledWith('subscription-id');
});

test('falls back to polling when the messaging service is unavailable', () => {
  jest.useFakeTimers();
  try {
    const getData = jest.fn(() => Promise.resolve({ data: { data: [{ Value: 10, Max: 100 }] } }));
    window.PCore = {
      ...createKeyMappingStubs(),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData }),
      getMessagingServiceManager: () => {
        throw new Error('Messaging service not initialized');
      },
    } as unknown as typeof PCore;

    const getPConnect = () =>
      ({
        getValue: () => 'WORK-1',
        getLocalizedValue: (text: string) => text,
        getContextName: () => 'primary',
      }) as unknown as typeof PConnect;

    const { unmount } = render(
      <PegaExtensionsProgressBar label='Export progress' dataPage='D_ExportJobProgress' getPConnect={getPConnect} />,
    );

    expect(getData).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(30000);
    });
    expect(getData).toHaveBeenCalledTimes(2);

    unmount();
    act(() => {
      jest.advanceTimersByTime(60000);
    });
    expect(getData).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

test('loads once and never subscribes when the update strategy is onLoad', async () => {
  jest.useFakeTimers();
  try {
    const subscribe = jest.fn(() => 'subscription-id');
    const getData = jest.fn(() => Promise.resolve({ data: { data: [{ Value: 35, Max: 100 }] } }));
    window.PCore = {
      ...createKeyMappingStubs(),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData }),
      getMessagingServiceManager: () => ({ subscribe, unsubscribe: () => {} }),
    } as unknown as typeof PCore;

    const getPConnect = () =>
      ({
        getValue: () => 'WORK-1',
        getLocalizedValue: (text: string) => text,
        getContextName: () => 'primary',
      }) as unknown as typeof PConnect;

    render(
      <PegaExtensionsProgressBar
        label='Report progress'
        dataPage='D_ReportProgress'
        updateStrategy='onLoad'
        getPConnect={getPConnect}
      />,
    );

    expect(await screen.findByText('35%')).toBeVisible();
    await act(async () => {
      jest.advanceTimersByTime(60000);
    });

    expect(getData).toHaveBeenCalledTimes(1);
    expect(subscribe).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('polls the data page on the configured interval and stops when unmounted', async () => {
  jest.useFakeTimers();
  try {
    const subscribe = jest.fn(() => 'subscription-id');
    const getData = jest.fn(() => Promise.resolve({ data: { data: [{ Value: 10, Max: 100 }] } }));
    window.PCore = {
      ...createKeyMappingStubs(),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData }),
      getMessagingServiceManager: () => ({ subscribe, unsubscribe: () => {} }),
    } as unknown as typeof PCore;

    const getPConnect = () =>
      ({
        getValue: () => 'WORK-1',
        getLocalizedValue: (text: string) => text,
        getContextName: () => 'primary',
      }) as unknown as typeof PConnect;

    const { unmount } = render(
      <PegaExtensionsProgressBar
        label='Polled progress'
        dataPage='D_PolledProgress'
        updateStrategy='interval'
        refreshIntervalSeconds={10}
        getPConnect={getPConnect}
      />,
    );

    expect(getData).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(20000);
    });
    expect(getData).toHaveBeenCalledTimes(3);

    unmount();
    await act(async () => {
      jest.advanceTimersByTime(10000);
    });
    expect(getData).toHaveBeenCalledTimes(3);
    expect(subscribe).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('shows each value a polling interval delivers', async () => {
  jest.useFakeTimers();
  try {
    render(<PollingInterval />);

    const progress = await screen.findByRole('progressbar', { name: 'Polled export progress' });
    expect(await screen.findByText('12%')).toBeVisible();
    expect(progress).toHaveAttribute('aria-valuenow', '12');

    await act(async () => {
      jest.advanceTimersByTime(10000);
    });
    expect(progress).toHaveAttribute('aria-valuenow', '27');
  } finally {
    jest.useRealTimers();
  }
});

test('subscribes to data page updates when used on a page without a case context', async () => {
  const subscribe = jest.fn(() => 'subscription-id');
  const unsubscribe = jest.fn();
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({
      getData: () => Promise.resolve({ data: { data: [{ Value: 10, Max: 100 }] } }),
    }),
    getMessagingServiceManager: () => ({
      subscribe,
      unsubscribe,
    }),
  } as unknown as typeof PCore;

  const getPConnect = () =>
    ({
      getValue: () => undefined,
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  render(
    <PegaExtensionsProgressBar label='Live export progress' dataPage='D_ExportJobProgress' getPConnect={getPConnect} />,
  );
  await act(async () => {});

  expect(subscribe).toHaveBeenCalledWith(
    { matcher: 'DATAPAGE_UPDATED', criteria: { datapage: 'D_ExportJobProgress' } },
    expect.any(Function),
    'primary',
  );
});

test('keeps the newest progress when an older read finishes last', async () => {
  const resolvers: Array<(value: unknown) => void> = [];
  const getData = jest.fn(() => new Promise((resolve) => resolvers.push(resolve)));
  let publish: () => void = () => {};
  window.PCore = {
    ...createKeyMappingStubs(),
    getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
    getDataApiUtils: () => ({ getData }),
    getMessagingServiceManager: () => ({
      subscribe: (_filter: unknown, handler: () => void) => {
        publish = handler;
        return 'subscription-id';
      },
      unsubscribe: () => {},
    }),
  } as unknown as typeof PCore;
  const getPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;
  const record = (value: number) => ({ data: { data: [{ Value: value, Min: 0, Max: 100 }] } });

  render(
    <PegaExtensionsProgressBar label='Ordered progress' dataPage='D_ExportJobProgress' getPConnect={getPConnect} />,
  );
  /* A second update arrives while the first read is still in flight */
  await act(async () => {
    publish();
  });
  expect(getData).toHaveBeenCalledTimes(2);

  await act(async () => {
    resolvers[1](record(60));
  });
  await act(async () => {
    resolvers[0](record(20));
  });

  expect(screen.getByRole('progressbar', { name: 'Ordered progress' })).toHaveAttribute('aria-valuenow', '60');
});

describe('data handling', () => {
  const createPConnect = () =>
    ({
      getValue: () => 'WORK-1',
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  const stubPCore = (getData: jest.Mock, subscribe: jest.Mock = jest.fn(() => 'subscription-id')) => {
    window.PCore = {
      ...createKeyMappingStubs(),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData }),
      getMessagingServiceManager: () => ({ subscribe, unsubscribe: () => {} }),
    } as unknown as typeof PCore;
    return subscribe;
  };
  const respondWith = (record: Record<string, unknown>) => jest.fn(() => Promise.resolve({ data: { data: [record] } }));
  const mount = async (record: Record<string, unknown>, props: Partial<PegaExtensionsProgressBarProps> = {}) => {
    stubPCore(respondWith(record));
    render(
      <PegaExtensionsProgressBar
        label='Data progress'
        dataPage='D_Progress'
        updateStrategy='onLoad'
        getPConnect={createPConnect}
        {...props}
      />,
    );
    await act(async () => {});
    return screen.getByRole('progressbar', { name: 'Data progress' });
  };

  test('never reads near-complete work as complete', async () => {
    const progress = await mount({ Value: 1199, Min: 0, Max: 1200 });

    expect(progress).toHaveAttribute('aria-valuenow', '1199');
    expect(progress).toHaveAttribute('aria-valuetext', '99% complete, On track');
    expect(screen.getByText('99%')).toBeVisible();
    expect(screen.getByText('On track')).toBeVisible();
    expect(screen.queryByText('Complete')).not.toBeInTheDocument();
    expect(screen.getByText('1199 of 1200 completed')).toBeVisible();
  });

  test('puts the status in the spoken value, even when the status is not shown', async () => {
    const progress = await mount({ Value: 42, Max: 100, Tone: 'warning' }, { showValue: false });

    expect(screen.queryByText('At risk')).not.toBeInTheDocument();
    expect(progress).toHaveAttribute('aria-valuetext', '42% complete, At risk');
  });

  test.each([
    ['null', null],
    ['an empty string', ''],
    ['text that is not a number', 'n/a'],
  ])('stays in the continuous state when the value is %s', async (_name, badValue) => {
    const progress = await mount({ Value: badValue, Min: 0, Max: 100 });

    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  test('falls back to the default range when the minimum and maximum are unusable', async () => {
    const progress = await mount({ Value: 30, Min: null, Max: 'abc' });

    expect(progress).toHaveAttribute('aria-valuemin', '0');
    expect(progress).toHaveAttribute('aria-valuemax', '100');
    expect(screen.getByText('30 of 100 completed')).toBeVisible();
  });

  test('hides floating-point noise in the completed count', async () => {
    await mount({ Value: 0.1 + 0.2, Min: 0, Max: 200000 });

    expect(screen.getByText('0.3 of 200000 completed')).toBeVisible();
  });

  test('stays in the continuous state when the first read fails', async () => {
    stubPCore(jest.fn(() => Promise.reject(new Error('No such data page'))));
    render(
      <PegaExtensionsProgressBar
        label='Data progress'
        dataPage='D_Missing'
        updateStrategy='onLoad'
        getPConnect={createPConnect}
      />,
    );
    await act(async () => {});

    const progress = screen.getByRole('progressbar', { name: 'Data progress' });
    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
  });

  test('keeps the last known progress when a later read fails', async () => {
    const getData = jest
      .fn()
      .mockResolvedValueOnce({ data: { data: [{ Value: 40, Max: 100 }] } })
      .mockRejectedValue(new Error('Network error'));
    let publish: () => void = () => {};
    const subscribe = jest.fn((_filter: unknown, handler: () => void) => {
      publish = handler;
      return 'subscription-id';
    });
    stubPCore(getData, subscribe);
    render(<PegaExtensionsProgressBar label='Data progress' dataPage='D_Progress' getPConnect={createPConnect} />);
    await act(async () => {});
    await act(async () => {
      publish();
    });

    expect(getData).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('progressbar', { name: 'Data progress' })).toHaveAttribute('aria-valuenow', '40');
  });

  test('does not read again or resubscribe when Pega hands the widget a new PConnect', async () => {
    const getData = respondWith({ Value: 10, Max: 100 });
    const subscribe = stubPCore(getData);
    const { rerender } = render(
      <PegaExtensionsProgressBar label='Data progress' dataPage='D_Progress' getPConnect={() => createPConnect()} />,
    );
    await act(async () => {});

    rerender(
      <PegaExtensionsProgressBar label='Data progress' dataPage='D_Progress' getPConnect={() => createPConnect()} />,
    );
    rerender(
      <PegaExtensionsProgressBar label='Data progress' dataPage='D_Progress' getPConnect={() => createPConnect()} />,
    );
    await act(async () => {});

    expect(getData).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  test('does not restart a polling timer when Pega hands the widget a new PConnect', async () => {
    jest.useFakeTimers();
    try {
      const getData = respondWith({ Value: 10, Max: 100 });
      stubPCore(getData);
      const { rerender } = render(
        <PegaExtensionsProgressBar
          label='Data progress'
          dataPage='D_Progress'
          updateStrategy='interval'
          refreshIntervalSeconds={10}
          getPConnect={() => createPConnect()}
        />,
      );
      await act(async () => {});

      /* Store activity re-renders the widget more often than the interval, which must not postpone the next read */
      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(4000);
        });
        rerender(
          <PegaExtensionsProgressBar
            label='Data progress'
            dataPage='D_Progress'
            updateStrategy='interval'
            refreshIntervalSeconds={10}
            getPConnect={() => createPConnect()}
          />,
        );
      }

      expect(getData).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test('forgets the old progress when another data page is configured', async () => {
    const first = respondWith({ Value: 70, Max: 100 });
    stubPCore(first);
    const { rerender } = render(
      <PegaExtensionsProgressBar
        label='Data progress'
        dataPage='D_First'
        updateStrategy='onLoad'
        getPConnect={createPConnect}
      />,
    );
    await act(async () => {});
    expect(screen.getByRole('progressbar', { name: 'Data progress' })).toHaveAttribute('aria-valuenow', '70');

    stubPCore(jest.fn(() => new Promise(() => {})));
    rerender(
      <PegaExtensionsProgressBar
        label='Data progress'
        dataPage='D_Second'
        updateStrategy='onLoad'
        getPConnect={createPConnect}
      />,
    );
    await act(async () => {});

    const progress = screen.getByRole('progressbar', { name: 'Data progress' });
    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
  });

  /* These are the sample records shown in Docs.mdx, so the documented results stay true */
  test.each([
    [
      'running, with an empty tone and an extra property',
      { RunId: 'RUN-2026-12', Value: 480, Min: 0, Max: 1200, Tone: '' },
      ['On track', '40%', '480 of 1200 completed'],
    ],
    ['slowed down', { Value: 504, Min: 0, Max: 1200, Tone: 'warning' }, ['At risk', '42%', '504 of 1200 completed']],
    ['failed', { Value: 588, Min: 0, Max: 1200, Tone: 'danger' }, ['Needs attention', '49%', '588 of 1200 completed']],
    ['finished', { Value: 1200, Min: 0, Max: 1200, Tone: 'success' }, ['Complete', '1200 of 1200 completed']],
  ])('shows what the docs say for the %s sample record', async (_name, record, expectedTexts) => {
    await mount(record);

    expectedTexts.forEach((text) => expect(screen.getAllByText(text)[0]).toBeVisible());
  });

  test('shows what the docs say for the sample record that has no value yet', async () => {
    const progress = await mount({ Min: 0, Max: 1200 });

    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
  });

  test('shows what the docs say for the sample record with custom property names', async () => {
    const progress = await mount(
      { Completed: 42, Start: 20, Total: 100, Status: 'warning' },
      { valueProperty: 'Completed', minProperty: 'Start', maxProperty: 'Total', toneProperty: 'Status' },
    );

    expect(progress).toHaveAttribute('aria-valuetext', '28% complete, At risk');
    expect(screen.getByText('22 of 80 completed')).toBeVisible();
  });

  test('ignores a tone that is not one of the four documented ones', async () => {
    await mount({ Value: 10, Max: 100, Tone: 'urgent' });

    expect(screen.getByText('On track')).toBeVisible();
  });
});

describe('environment key mapping', () => {
  const mapping = {
    D_ExportJobProgress: 'D_MappedProgress',
    Value: 'mappedValue',
    Min: 'mappedMin',
    Max: 'mappedMax',
    Tone: 'mappedTone',
  };
  const getPConnect = () =>
    ({
      getValue: () => undefined,
      getLocalizedValue: (text: string) => text,
      getContextName: () => 'primary',
    }) as unknown as typeof PConnect;

  test('requests the mapped data page and reads the mapped property names', async () => {
    const getData = jest.fn(() =>
      Promise.resolve({
        /* The raw Platform names carry decoy values the widget must not read */
        data: {
          data: [{ mappedValue: 30, mappedMin: 0, mappedMax: 60, mappedTone: 'warning', Value: 99, Tone: 'danger' }],
        },
      }),
    );
    window.PCore = {
      ...createKeyMappingStubs(mapping),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData }),
      getMessagingServiceManager: () => ({ subscribe: () => 'subscription-id', unsubscribe: () => {} }),
    } as unknown as typeof PCore;

    render(
      <PegaExtensionsProgressBar
        label='Mapped progress'
        dataPage='D_ExportJobProgress'
        updateStrategy='onLoad'
        getPConnect={getPConnect}
      />,
    );

    const progress = await screen.findByRole('progressbar', { name: 'Mapped progress' });
    await screen.findByText('50%');
    expect(getData).toHaveBeenCalledWith('D_MappedProgress', {}, 'primary');
    expect(progress).toHaveAttribute('aria-valuenow', '30');
    expect(progress).toHaveAttribute('aria-valuemax', '60');
    expect(screen.getByText('At risk')).toBeVisible();
  });

  test('subscribes to the mapped data page name when there is no case context', () => {
    const subscribe = jest.fn(() => 'subscription-id');
    window.PCore = {
      ...createKeyMappingStubs(mapping),
      getConstants: () => ({ CASE_INFO: { CASE_INFO_ID: 'caseInfoID' } }),
      getDataApiUtils: () => ({ getData: () => new Promise(() => {}) }),
      getMessagingServiceManager: () => ({ subscribe, unsubscribe: () => {} }),
    } as unknown as typeof PCore;

    render(
      <PegaExtensionsProgressBar label='Mapped progress' dataPage='D_ExportJobProgress' getPConnect={getPConnect} />,
    );

    expect(subscribe).toHaveBeenCalledWith(
      { matcher: 'DATAPAGE_UPDATED', criteria: { datapage: 'D_MappedProgress' } },
      expect.any(Function),
      'primary',
    );
  });
});

describe('job lifecycle example', () => {
  const advanceSteps = async (steps: number) => {
    for (let i = 0; i < steps; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(1500);
      });
    }
  };

  /* Lets the first data page read settle inside act, so its state updates are not reported as stray */
  const renderRun = async (ui: ReactElement) => {
    render(ui);
    await act(async () => {});
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('starts indeterminate while the run is queued, then reports statements out of the total', async () => {
    await renderRun(<JobLifecycle />);

    const progress = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).toHaveAttribute('aria-valuetext', 'In progress');
    expect(screen.getByText(/Waiting for a free processing slot/)).toBeVisible();

    await advanceSteps(1);

    expect(progress).toHaveAttribute('aria-valuenow', '96');
    expect(progress).toHaveAttribute('aria-valuemax', '1200');
    expect(screen.getByText('8%')).toBeVisible();
    expect(screen.getByText('96 of 1200 completed')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  test('finishes cleanly with the success tone', async () => {
    await renderRun(<JobLifecycle scenario='success' />);

    const progress = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    await advanceSteps(8);

    expect(progress).toHaveAttribute('aria-valuenow', '1200');
    expect(progress).toHaveAttribute('aria-valuetext', '100% complete');
    expect(screen.getByText('1200 of 1200 completed')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(9);
    expect(screen.getByText(/tone: success/)).toBeVisible();
  });

  test('warns while the run stalls, then recovers once the data page drops the tone', async () => {
    await renderRun(<JobLifecycle scenario='stalled' />);

    const progress = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    await advanceSteps(4);

    expect(progress).toHaveAttribute('aria-valuenow', '504');
    expect(screen.getByText('At risk')).toBeVisible();

    await advanceSteps(2);

    expect(progress).toHaveAttribute('aria-valuenow', '696');
    expect(screen.getByText('On track')).toBeVisible();
    expect(screen.queryByText('At risk')).not.toBeInTheDocument();
  });

  test('stops with the danger tone when the run fails', async () => {
    await renderRun(<JobLifecycle scenario='failure' />);

    const progress = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    await advanceSteps(5);

    expect(progress).toHaveAttribute('aria-valuenow', '588');
    expect(screen.getByText('Needs attention')).toBeVisible();

    await advanceSteps(3);

    expect(progress).toHaveAttribute('aria-valuenow', '588');
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
  });

  test('starts the run over when replayed', async () => {
    await renderRun(<JobLifecycle />);

    const progress = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    await advanceSteps(2);
    expect(progress).toHaveAttribute('aria-valuenow', '288');

    await act(async () => {
      screen.getByRole('button', { name: 'Replay' }).click();
    });

    const restarted = await screen.findByRole('progressbar', { name: 'Month-end statement run' });
    expect(restarted).not.toHaveAttribute('aria-valuenow');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});
