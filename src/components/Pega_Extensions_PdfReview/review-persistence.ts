/*
 * Writes the review JSON to the case.
 *
 * - 'form': getActionsApi().updateFieldValue(). Per the PCore typedefs this only stores
 *   the value in the client Redux store; it reaches the server when the user submits
 *   the surrounding assignment form. Use it only when the widget is part of a form.
 * - 'case': saves immediately through the case edit-details action, the same mechanism
 *   KanbanBoard and GanttChart use: getCaseEditLock() returns an eTag, then
 *   updateCaseEditFieldsData() writes the property with that eTag. A conflicting
 *   update (HTTP 409/412) is retried against the latest copy.
 *
 * Both modes call `transform` with the latest stored JSON so that pending changes are
 * merged into it instead of overwriting it.
 */
import { getMappedKey } from '../shared/utils';
import { syncCaseEtag } from './case-etag';

export type SaveMode = 'case' | 'form';

export type ReviewPersistence = {
  mode: SaveMode;
  commit: (transform: (latestRaw: unknown) => string) => Promise<string>;
};

/* Accepts "@P .Prop", ".Prop" or "Prop"; names without a leading dot are key-mapped for Launchpad. */
export const toPropertyKey = (value: string): string => {
  const source = value.trim().replace(/^@P\s+/, '');
  if (!source) return '';
  return source.startsWith('.') ? source : getMappedKey(source);
};

/* ".Review.Data" -> { Review: { Data: value } }; list references are not supported. */
export const buildChangeSet = (propertyKey: string, value: string): Record<string, unknown> => {
  const path = propertyKey.replace(/^\./, '').split('.');
  if (path.some((segment) => !segment || segment.includes('('))) {
    throw new Error('The annotations property must be a case property or a property of an embedded page.');
  }
  return path.reduceRight<Record<string, unknown>>((inner, segment, index) => {
    return index === path.length - 1 ? { [segment]: value } : { [segment]: inner };
  }, {});
};

const readPath = (source: unknown, propertyKey: string): unknown =>
  propertyKey
    .replace(/^\./, '')
    .split('.')
    .reduce<unknown>(
      (current, segment) =>
        current && typeof current === 'object' ? (current as Record<string, unknown>)[segment] : undefined,
      source,
    );

type HttpError = { response?: { status?: number } };
const isConflict = (error: unknown) => {
  const status = (error as HttpError)?.response?.status;
  return status === 409 || status === 412;
};

type CaseEditApi = {
  getCaseEditLock: (caseID: string, context: string) => Promise<{ headers?: Record<string, string>; data?: unknown }>;
  updateCaseEditFieldsData: (
    caseID: string,
    changeSet: Record<string, unknown>,
    eTag: string,
    context: string,
  ) => Promise<unknown>;
};

/* Prefer the current PCore.getCaseUtils() API; getDataApiUtils() holds the deprecated equivalent. */
const caseEditApi = (): CaseEditApi => {
  const caseUtils = PCore.getCaseUtils?.() as unknown as Partial<CaseEditApi> | undefined;
  if (caseUtils?.getCaseEditLock && caseUtils?.updateCaseEditFieldsData) return caseUtils as CaseEditApi;
  return PCore.getDataApiUtils() as unknown as CaseEditApi;
};

export const createFormPersistence = (pConnect: typeof PConnect, propertyKey: string): ReviewPersistence => ({
  mode: 'form',
  commit: async (transform) => {
    const next = transform(pConnect.getValue(propertyKey));
    pConnect.getActionsApi().updateFieldValue(propertyKey, next);
    return next;
  },
});

export const MAX_SAVE_ATTEMPTS = 3;

export const createCasePersistence = (
  pConnect: typeof PConnect,
  propertyKey: string,
  caseKey: string,
  context: string,
): ReviewPersistence => ({
  mode: 'case',
  commit: async (transform) => {
    const api = caseEditApi();
    for (let attempt = 1; ; attempt += 1) {
      const lock = await api.getCaseEditLock(caseKey, context);
      const eTag = lock?.headers?.etag;
      if (!eTag) throw new Error('The case did not return an edit token (eTag).');
      // The edit action returns the current case content for the fields in its view.
      // Use it as the merge base so changes saved by other users are kept; fall back to
      // the client store when the response does not include the property.
      const serverValue = readPath((lock.data as any)?.data?.caseInfo?.content, propertyKey);
      const latest = serverValue !== undefined ? serverValue : pConnect.getValue(propertyKey);
      const next = transform(latest);
      let response: unknown;
      try {
        response = await api.updateCaseEditFieldsData(
          caseKey,
          { [caseKey]: buildChangeSet(propertyKey, next) },
          eTag,
          context,
        );
      } catch (error) {
        if (isConflict(error) && attempt < MAX_SAVE_ATTEMPTS) continue;
        throw error;
      }
      // The save made a new case version: give an open assignment the new eTag.
      await syncCaseEtag(caseKey, context, (response as { headers?: Record<string, string> })?.headers?.etag);
      // Keep the client store in step so the value survives a re-render or re-mount of
      // the widget. It is already saved, so do not mark the form dirty.
      pConnect.getActionsApi().updateFieldValue(propertyKey, next, {
        removePropertyFromChangedList: true,
        skipDirtyValidation: true,
      });
      return next;
    }
  },
});

export const describeSaveError = (error: unknown): string => {
  const status = (error as HttpError)?.response?.status;
  if (status === 409 || status === 412) return 'The case was changed by someone else at the same time.';
  if (status === 403 || status === 401) return 'You do not have permission to update this case.';
  if (status === 404) return 'The case or its Edit details action could not be found.';
  if (status === 422 || status === 400) {
    return 'The case rejected the review data. Check that the annotations property is in the Edit details view.';
  }
  return error instanceof Error && error.message ? error.message : 'The review could not be saved.';
};
