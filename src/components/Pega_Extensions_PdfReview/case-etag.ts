/*
 * Keeps the case's eTag in the client store current after the widget writes to the case.
 *
 * Linking an attachment, saving the review JSON and deleting a replaced copy each create a
 * new version of the case on the server. An assignment that is open in the same case view
 * still holds the eTag it was loaded with, so its next refresh or submit fails with HTTP 409
 * ("Another requestor has updated the Case since it was last read"). After every write the
 * widget reads the latest eTag and stores it in the case context and its child contexts
 * (work area, open assignment), the same way the Banner component does.
 */

type EditLock = { headers?: Record<string, string> };
type ContainerEtagApi = {
  updateCaseContextEtag?: (containerName: string, etag: string) => void;
  updateRelatedContextEtag?: (containerName: string, etag: string) => void;
};

const getCaseEditLock = (caseKey: string, context: string): Promise<EditLock> => {
  const caseUtils = PCore.getCaseUtils?.() as unknown as { getCaseEditLock?: typeof getCaseEditLock } | undefined;
  if (caseUtils?.getCaseEditLock) return caseUtils.getCaseEditLock(caseKey, context);
  return (PCore.getDataApiUtils() as unknown as { getCaseEditLock: typeof getCaseEditLock }).getCaseEditLock(
    caseKey,
    context,
  );
};

/* The case context is the first two segments of a context name: "app/primary_1/workarea_1" -> "app/primary_1". */
export const caseContextName = (context: string) => context.split('/').slice(0, 2).join('/');

let latestRequest = 0;

/*
 * Stores `etag` (or, when it is not given, the eTag the case reports now) for the case shown
 * in `context`. Never throws: a failure only means an open form may need a refresh.
 */
export const syncCaseEtag = async (caseKey: string, context: string, etag?: string): Promise<void> => {
  if (!caseKey || !context) return;
  latestRequest += 1;
  const request = latestRequest;
  try {
    const value = etag || (await getCaseEditLock(caseKey, context))?.headers?.etag;
    // A slower, older request must not overwrite the eTag of a newer write.
    if (!value || request !== latestRequest) return;
    const containers = PCore.getContainerUtils() as unknown as ContainerEtagApi;
    const caseContext = caseContextName(context);
    containers.updateCaseContextEtag?.(caseContext, value);
    containers.updateRelatedContextEtag?.(caseContext, value);
  } catch (error) {
    console.info('[PdfReview] Could not refresh the case eTag:', error instanceof Error ? error.message : error);
  }
};
