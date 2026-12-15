import { caseContextName, syncCaseEtag } from './case-etag';

const setup = (getCaseEditLock: jest.Mock) => {
  const updateCaseContextEtag = jest.fn();
  const updateRelatedContextEtag = jest.fn();
  (globalThis as any).PCore = {
    getCaseUtils: () => ({ getCaseEditLock }),
    getDataApiUtils: () => ({}),
    getContainerUtils: () => ({ updateCaseContextEtag, updateRelatedContextEtag }),
  } as unknown as typeof PCore;
  return { updateCaseContextEtag, updateRelatedContextEtag };
};

test('caseContextName keeps the case container', () => {
  expect(caseContextName('app/primary_1/workarea_1')).toBe('app/primary_1');
  expect(caseContextName('app/primary_1')).toBe('app/primary_1');
});

test('stores the eTag the case reports in the case and related contexts', async () => {
  const lock = jest.fn().mockResolvedValue({ headers: { etag: '"E2"' } });
  const containers = setup(lock);
  await syncCaseEtag('ORG-WORK C-1', 'app/primary_1');
  expect(lock).toHaveBeenCalledWith('ORG-WORK C-1', 'app/primary_1');
  expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"E2"');
  expect(containers.updateRelatedContextEtag).toHaveBeenCalledWith('app/primary_1', '"E2"');
});

test('uses a given eTag without reading the case', async () => {
  const lock = jest.fn();
  const containers = setup(lock);
  await syncCaseEtag('ORG-WORK C-1', 'app/primary_1/workarea_1', '"E3"');
  expect(lock).not.toHaveBeenCalled();
  expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"E3"');
});

test('an older request does not overwrite a newer eTag', async () => {
  let releaseOld: (value: unknown) => void = () => undefined;
  const lock = jest.fn().mockReturnValueOnce(new Promise((resolve) => (releaseOld = resolve)));
  const containers = setup(lock);
  const old = syncCaseEtag('ORG-WORK C-1', 'app/primary_1');
  await syncCaseEtag('ORG-WORK C-1', 'app/primary_1', '"NEW"');
  releaseOld({ headers: { etag: '"OLD"' } });
  await old;
  expect(containers.updateCaseContextEtag).toHaveBeenCalledTimes(1);
  expect(containers.updateCaseContextEtag).toHaveBeenCalledWith('app/primary_1', '"NEW"');
});

test('never throws', async () => {
  setup(jest.fn().mockRejectedValue(new Error('offline')));
  await expect(syncCaseEtag('ORG-WORK C-1', 'app/primary_1')).resolves.toBeUndefined();
});
