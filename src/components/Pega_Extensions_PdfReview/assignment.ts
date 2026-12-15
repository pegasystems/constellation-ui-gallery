/*
 * Who may review at the current step of a sequential workflow (for example MD1 -> MD2 -> MD3).
 *
 * The order of the reviewers is defined by the Pega case type. Pega lists the open
 * assignments of the case in the case information; after a reviewer submits, the list holds
 * the assignment of the next one, and this check follows it.
 */
import type { Operator } from './review-model';

type CaseAssignment = {
  /* Pega sends "true" or "false" as text. */
  canPerform?: boolean | string;
  assigneeInfo?: { ID?: string; type?: string };
};

/*
 * True when an open assignment belongs to the operator. An assignment in a work queue has no
 * single owner, so there Pega's own answer (canPerform) decides.
 */
export const isCurrentAssignee = (assignments: unknown, operator: Operator | null): boolean => {
  if (!operator || !Array.isArray(assignments)) return false;
  return assignments.some((assignment: CaseAssignment | null) => {
    const { ID, type } = assignment?.assigneeInfo ?? {};
    if (ID && (!type || type.toLowerCase() === 'worklist')) return ID === operator.id;
    return String(assignment?.canPerform) === 'true';
  });
};
