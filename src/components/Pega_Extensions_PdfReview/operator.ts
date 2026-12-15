import type { Operator } from './review-model';

/*
 * The signed-in Pega operator, read from PCore.getEnvironmentInfo(). Returns null when
 * Pega does not provide an operator ID; the widget then does not allow new comments,
 * because every comment must record who wrote it.
 */
export const getCurrentOperator = (): Operator | null => {
  const environment = PCore.getEnvironmentInfo?.();
  const id = environment?.getOperatorIdentifier?.();
  if (!id) return null;
  return { id, name: environment?.getOperatorName?.() || id };
};
