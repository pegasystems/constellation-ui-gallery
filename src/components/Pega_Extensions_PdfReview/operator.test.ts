import { getCurrentOperator } from './operator';

test('reads the operator from the Pega environment', () => {
  window.PCore = {
    getEnvironmentInfo: () => ({ getOperatorIdentifier: () => 'rev@motorins', getOperatorName: () => 'Rita Reviewer' }),
  } as unknown as typeof PCore;
  expect(getCurrentOperator()).toEqual({ id: 'rev@motorins', name: 'Rita Reviewer' });
});

test('uses the ID as name when Pega provides no name, and nothing without an ID', () => {
  window.PCore = {
    getEnvironmentInfo: () => ({ getOperatorIdentifier: () => 'rev@motorins', getOperatorName: () => undefined }),
  } as unknown as typeof PCore;
  expect(getCurrentOperator()).toEqual({ id: 'rev@motorins', name: 'rev@motorins' });
  window.PCore = { getEnvironmentInfo: () => ({ getOperatorIdentifier: () => undefined }) } as unknown as typeof PCore;
  expect(getCurrentOperator()).toBeNull();
});
