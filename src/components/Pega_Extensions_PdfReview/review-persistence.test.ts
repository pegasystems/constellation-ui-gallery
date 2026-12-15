import { buildChangeSet, createCasePersistence, createFormPersistence, toPropertyKey } from './review-persistence';

const setupPCore = (caseUtils: Record<string, unknown>) => {
  window.PCore = {
    getCaseUtils: () => caseUtils,
    getDataApiUtils: () => ({}),
    getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
    getEnvironmentInfo: () => ({ getKeyMapping: () => '' }),
  } as unknown as typeof PCore;
};

const createPConnect = (value: unknown = '') => {
  const updateFieldValue = jest.fn();
  const pConnect = {
    getValue: jest.fn(() => value),
    getActionsApi: () => ({ updateFieldValue }),
  } as unknown as typeof PConnect;
  return { pConnect, updateFieldValue };
};

const conflict = () => Object.assign(new Error('Conflict'), { response: { status: 409 } });

test('toPropertyKey accepts the configured property reference formats', () => {
  setupPCore({});
  expect(toPropertyKey('@P .PdfReviewData')).toBe('.PdfReviewData');
  expect(toPropertyKey('.PdfReviewData')).toBe('.PdfReviewData');
  expect(toPropertyKey('PdfReviewData')).toBe('PdfReviewData');
  expect(toPropertyKey('  ')).toBe('');
});

test('buildChangeSet nests embedded page properties and refuses list references', () => {
  expect(buildChangeSet('.PdfReviewData', 'x')).toEqual({ PdfReviewData: 'x' });
  expect(buildChangeSet('.Review.Data', 'x')).toEqual({ Review: { Data: 'x' } });
  expect(() => buildChangeSet('.Reviews(1).Data', 'x')).toThrow();
});

test('form mode only writes the client store with the merged value', async () => {
  const { pConnect, updateFieldValue } = createPConnect('stored');
  const persistence = createFormPersistence(pConnect, '.PdfReviewData');
  const transform = jest.fn(() => 'next');
  await expect(persistence.commit(transform)).resolves.toBe('next');
  expect(transform).toHaveBeenCalledWith('stored');
  expect(updateFieldValue).toHaveBeenCalledWith('.PdfReviewData', 'next');
});

test('case mode saves with the eTag and merges into the server copy of the property', async () => {
  const getCaseEditLock = jest.fn().mockResolvedValue({
    headers: { etag: 'E1' },
    data: { data: { caseInfo: { content: { PdfReviewData: 'server' } } } },
  });
  const updateCaseEditFieldsData = jest.fn().mockResolvedValue({});
  setupPCore({ getCaseEditLock, updateCaseEditFieldsData });
  const { pConnect, updateFieldValue } = createPConnect('stale client copy');
  const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'ORG-WORK C-1', 'app/primary_1');
  const transform = jest.fn((latest: unknown) => latest + '+mine');

  await expect(persistence.commit(transform)).resolves.toBe('server+mine');

  expect(getCaseEditLock).toHaveBeenCalledWith('ORG-WORK C-1', 'app/primary_1');
  expect(updateCaseEditFieldsData).toHaveBeenCalledWith(
    'ORG-WORK C-1',
    { 'ORG-WORK C-1': { PdfReviewData: 'server+mine' } },
    'E1',
    'app/primary_1',
  );
  expect(updateFieldValue).toHaveBeenCalledWith('.PdfReviewData', 'server+mine', {
    removePropertyFromChangedList: true,
    skipDirtyValidation: true,
  });
});

test('case mode falls back to the client copy when the edit action returns no content', async () => {
  setupPCore({
    getCaseEditLock: jest.fn().mockResolvedValue({ headers: { etag: 'E1' }, data: {} }),
    updateCaseEditFieldsData: jest.fn().mockResolvedValue({}),
  });
  const { pConnect } = createPConnect('client');
  const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');
  await expect(persistence.commit((latest) => latest + '!')).resolves.toBe('client!');
});

test('case mode retries a conflicting save against a fresh copy', async () => {
  const getCaseEditLock = jest
    .fn()
    .mockResolvedValueOnce({
      headers: { etag: 'E1' },
      data: { data: { caseInfo: { content: { PdfReviewData: 'v1' } } } },
    })
    .mockResolvedValueOnce({
      headers: { etag: 'E2' },
      data: { data: { caseInfo: { content: { PdfReviewData: 'v2' } } } },
    });
  const updateCaseEditFieldsData = jest.fn().mockRejectedValueOnce(conflict()).mockResolvedValueOnce({});
  setupPCore({ getCaseEditLock, updateCaseEditFieldsData });
  const { pConnect } = createPConnect('');
  const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');

  await expect(persistence.commit((latest) => latest + '+mine')).resolves.toBe('v2+mine');
  expect(updateCaseEditFieldsData).toHaveBeenLastCalledWith(
    'C-1',
    { 'C-1': { PdfReviewData: 'v2+mine' } },
    'E2',
    'ctx',
  );
});

test('case mode gives up after repeated conflicts and does not touch the client store', async () => {
  setupPCore({
    getCaseEditLock: jest.fn().mockResolvedValue({ headers: { etag: 'E' }, data: {} }),
    updateCaseEditFieldsData: jest.fn().mockRejectedValue(conflict()),
  });
  const { pConnect, updateFieldValue } = createPConnect('');
  const persistence = createCasePersistence(pConnect, '.PdfReviewData', 'C-1', 'ctx');
  await expect(persistence.commit(() => 'x')).rejects.toMatchObject({ response: { status: 409 } });
  expect(updateFieldValue).not.toHaveBeenCalled();
});

test('case mode uses the deprecated data API utilities when case utilities are unavailable', async () => {
  const getCaseEditLock = jest.fn().mockResolvedValue({ headers: { etag: 'E' }, data: {} });
  const updateCaseEditFieldsData = jest.fn().mockResolvedValue({});
  window.PCore = {
    getDataApiUtils: () => ({ getCaseEditLock, updateCaseEditFieldsData }),
  } as unknown as typeof PCore;
  const { pConnect } = createPConnect('');
  await createCasePersistence(pConnect, '.P', 'C-1', 'ctx').commit(() => 'x');
  expect(updateCaseEditFieldsData).toHaveBeenCalled();
});
