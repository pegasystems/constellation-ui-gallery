/*
 * Reads the rule inventory data page. Two Pega APIs can serve a list data page and each
 * fails in different set-ups, so both are tried. Every failure is classified so the widget
 * can say what went wrong and how to fix it, instead of a bare "failed".
 */
import { getMappedKey } from '../shared/utils';

export const LOAD_TIMEOUT_MS = 30000;

export type FailureKind = 'access' | 'missing' | 'rejected' | 'server' | 'network' | 'timeout' | 'empty' | 'unknown';

export type Attempt = { api: string; kind: FailureKind; status?: number; detail: string };

export class InventoryError extends Error {
  readonly kind: FailureKind;

  readonly attempts: Attempt[];

  constructor(kind: FailureKind, attempts: Attempt[]) {
    super(describeFailure(kind).title);
    this.name = 'InventoryError';
    this.kind = kind;
    this.attempts = attempts;
  }
}

export function describeFailure(kind: FailureKind): { title: string; fix: string } {
  switch (kind) {
    case 'access':
      return {
        title: 'You do not have access to the rule inventory.',
        fix: 'Give your access group read access to the data page and its source report, then retry.',
      };
    case 'missing':
      return {
        title: 'The rule inventory data page was not found.',
        fix: 'Check the data page name in the widget settings and that it is in this application.',
      };
    case 'rejected':
      return {
        title: 'Pega rejected the request for the rule inventory.',
        fix: 'Make the data page a list data page that needs no parameters, sourced from a report definition.',
      };
    case 'server':
      return {
        title: 'The server failed while reading the rule inventory.',
        fix: 'Retry. If it keeps failing, check the Pega logs.',
      };
    case 'network':
      return { title: 'The server could not be reached.', fix: 'Check your connection and retry.' };
    case 'timeout':
      return {
        title: `The rule inventory did not load within ${LOAD_TIMEOUT_MS / 1000} seconds.`,
        fix: 'Retry, or filter the report to fewer rulesets so it returns faster.',
      };
    case 'empty':
      return {
        title: 'The rule inventory has no rules.',
        fix: 'Check that the report returns pyClass, pyClassName and pyRuleName for your rulesets.',
      };
    default:
      return { title: 'The rule inventory could not be read.', fix: 'Retry, or import rule XML instead.' };
  }
}

type HttpLike = { response?: { status?: number; data?: unknown }; status?: number; message?: string; code?: string };

function statusOf(error: unknown): number | undefined {
  const value = error as HttpLike;
  const status = value?.response?.status ?? value?.status;
  return typeof status === 'number' ? status : undefined;
}

function detailOf(error: unknown): string {
  const value = error as HttpLike;
  const data = value?.response?.data as
    { localizedValue?: string; errorDetails?: { localizedValue?: string }[] } | undefined;
  const fromServer = [data?.localizedValue, ...(data?.errorDetails || []).map((item) => item?.localizedValue)]
    .filter(Boolean)
    .join(' · ');
  if (fromServer) return fromServer;
  if (error instanceof Error && error.message) return error.message;
  return typeof error === 'string' ? error : 'No detail returned.';
}

export function classify(error: unknown): FailureKind {
  if (error instanceof InventoryError) return error.kind;
  if ((error as Error)?.name === 'TimeoutError') return 'timeout';
  const status = statusOf(error);
  if (status === 401 || status === 403) return 'access';
  if (status === 404) return 'missing';
  if (status === 400 || status === 422) return 'rejected';
  if (status !== undefined && status >= 500) return 'server';
  const value = error as HttpLike;
  if (status === 0 || value?.code === 'ERR_NETWORK' || /network/i.test(value?.message || '')) return 'network';
  return 'unknown';
}

/* The most useful kind to report when both APIs fail. */
const PRIORITY: FailureKind[] = ['access', 'missing', 'rejected', 'timeout', 'server', 'network', 'empty', 'unknown'];

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`No answer after ${ms / 1000} seconds.`);
      error.name = 'TimeoutError';
      reject(error);
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type Rows = { rows: unknown[]; truncated: boolean; api: string };

/** Finds the result list in the shapes the two APIs return. */
export function rowsFrom(response: unknown): { rows: unknown[]; truncated: boolean } | null {
  if (Array.isArray(response)) return { rows: response, truncated: false };
  if (!response || typeof response !== 'object') return null;
  const value = response as Record<string, unknown>;
  for (const key of ['pxResults', 'data']) {
    const inner = value[key];
    if (Array.isArray(inner)) return { rows: inner, truncated: value.hasMoreResults === true };
    if (inner && typeof inner === 'object') {
      const nested = rowsFrom(inner);
      if (nested) return { rows: nested.rows, truncated: nested.truncated || value.hasMoreResults === true };
    }
  }
  return null;
}

export async function loadInventory(dataPage: string, context: string, timeoutMs = LOAD_TIMEOUT_MS): Promise<Rows> {
  const name = getMappedKey(dataPage);
  const calls: { api: string; run: () => Promise<unknown> }[] = [
    { api: 'Data view API', run: () => PCore.getDataApiUtils().getData(name, {}, context) },
    {
      api: 'Data page API',
      run: () => PCore.getDataPageUtils().getPageDataAsync(name, context, undefined, { invalidateCache: true }),
    },
  ];
  const attempts: Attempt[] = [];
  for (const call of calls) {
    try {
      const found = rowsFrom(await withTimeout(Promise.resolve().then(call.run), timeoutMs));
      if (!found) {
        attempts.push({ api: call.api, kind: 'unknown', detail: 'The response has no result list.' });
        continue;
      }
      if (!found.rows.length) {
        attempts.push({ api: call.api, kind: 'empty', detail: 'The result list is empty.' });
        continue;
      }
      return { ...found, api: call.api };
    } catch (error) {
      attempts.push({ api: call.api, kind: classify(error), status: statusOf(error), detail: detailOf(error) });
    }
  }
  const kind = PRIORITY.find((candidate) => attempts.some((item) => item.kind === candidate)) || 'unknown';
  throw new InventoryError(kind, attempts);
}
