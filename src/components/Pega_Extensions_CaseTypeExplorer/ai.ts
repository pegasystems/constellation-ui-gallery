/*
 * Optional AI summaries, produced inside Pega. The widget never sends rule content anywhere: it
 * asks a data page that the application team builds, for example on a Connect-GenAI rule. That
 * data page takes the parameter RuleKey (the rule's instance key) and returns a page with a text
 * property Summary. Summaries are requested one at a time, only when a rule is opened, and kept
 * for the session.
 */
import { getMappedKey } from '../shared/utils';
import { classify, describeFailure } from './load';

export const AI_TIMEOUT_MS = 60000;

const cache = new Map<string, Promise<string>>();

export class SummaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SummaryError';
  }
}

/** Finds Summary in the page, or in the first result of a list response. */
export function summaryFrom(response: unknown): string {
  const pick = (value: unknown): string => {
    if (!value || typeof value !== 'object') return '';
    const record = value as Record<string, unknown>;
    if (typeof record.Summary === 'string') return record.Summary.trim();
    for (const key of ['data', 'pxResults']) {
      const inner = record[key];
      const found = Array.isArray(inner) ? pick(inner[0]) : pick(inner);
      if (found) return found;
    }
    return '';
  };
  return pick(response);
}

export function loadAiSummary(
  dataPage: string,
  context: string,
  ruleKey: string,
  timeoutMs = AI_TIMEOUT_MS,
): Promise<string> {
  const id = `${dataPage}|${ruleKey}`;
  const known = cache.get(id);
  if (known) return known;
  const request = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new SummaryError(`No summary after ${timeoutMs / 1000} seconds. Try again later.`)),
      timeoutMs,
    );
    Promise.resolve()
      .then(() => PCore.getDataPageUtils().getPageDataAsync(getMappedKey(dataPage), context, { RuleKey: ruleKey }))
      .then((response) => {
        clearTimeout(timer);
        const text = summaryFrom(response);
        if (text) resolve(text);
        else reject(new SummaryError(`${dataPage} returned no Summary text for this rule.`));
      })
      .catch((error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof SummaryError
            ? error
            : new SummaryError(describeFailure(classify(error)).title.replace('rule inventory', 'summary')),
        );
      });
  });
  cache.set(id, request);
  // A failure is not kept, so the next attempt asks again.
  request.catch(() => cache.delete(id));
  return request;
}

/** For tests. */
export function clearSummaryCache() {
  cache.clear();
}
