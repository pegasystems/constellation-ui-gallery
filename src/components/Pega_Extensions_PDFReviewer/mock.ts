/**
 * The PCore helpers behind `getMappedKey`. With no mapping this is the identity mapping used on Platform; pass a
 * mapping to rename keys the way Launchpad can, so a test can prove the widget never relies on raw Platform names.
 */
import type { Operator, ReviewDocument } from './utils';

export const createKeyMappingStubs = (mapping: Record<string, string> = {}) => ({
  getNameSpaceUtils: () => ({ getDefaultQualifiedName: (name: string) => name }),
  getEnvironmentInfo: () => ({ getKeyMapping: (key: string) => mapping[key] ?? key }),
});

export const configProps = {
  title: 'PDF review',
  annotationsProperty: '@P .PdfReviewData',
  attachmentCategory: 'PDFReview',
  disableEditing: false,
  restrictToAssignee: false,
  saveMode: 'case' as const,
};

export const CASE_ID = 'ORG-WORK C-1';
export const reviewers: Operator[] = [
  { id: 'rita@example.com', name: 'Rita Reviewer' },
  { id: 'olaf@example.com', name: 'Olaf Other' },
  { id: 'mina@example.com', name: 'Mina Manager' },
];

/** A review of `SamplePDF.pdf` with one highlight that another reviewer commented on. */
export const sampleReview: ReviewDocument = {
  version: 1,
  attachmentId: 'LINK-ATTACHMENT SAMPLE',
  fileName: 'SamplePDF.pdf',
  highlights: [
    {
      id: 'example',
      page: 1,
      text: 'This is a sample pdf document',
      boxes: [{ left: 0.118, top: 0.093, width: 0.24, height: 0.015 }],
      createdBy: reviewers[1],
      location: { page: 1, startLine: 1, endLine: 1 },
      comments: [
        {
          id: 'colleague',
          body: 'Is this the final wording?',
          createdAt: '2026-01-06T14:10:00.000Z',
          author: reviewers[1],
          location: { page: 1, startLine: 1, endLine: 1 },
        },
      ],
    },
  ],
};

/** An assignment of the case as Pega lists it: "true" and "false" are sent as text. */
export const assignmentOf = (assignee: Operator, signedIn: Operator) => ({
  canPerform: String(assignee.id === signedIn.id),
  assigneeInfo: { ID: assignee.id, type: 'worklist' },
});

export type StoredAttachment = {
  ID: string;
  category: string;
  name: string;
  fileName: string;
  createTime: string;
  bytes: Uint8Array | (() => Promise<ArrayBuffer>);
};

const refusal = (status: number) => Object.assign(new Error('refused'), { response: { status } });

const readFile = (file: File) =>
  new Promise<Uint8Array>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(file);
  });

/**
 * An in-memory case for stories and tests that behaves like Pega Infinity: uploads get a temporary ID, linked files
 * are listed under a LINK-ATTACHMENT ID, and the case is written with an eTag. `install` makes it the current PCore.
 */
export const createCase = (
  review: unknown,
  attachments: StoredAttachment[],
  { property = 'PdfReviewData', mapping = {} }: { property?: string; mapping?: Record<string, string> } = {},
) => {
  const uploads = new Map<string, Uint8Array>();
  let sequence = 0;
  const server = {
    /* The property that stores the review, as the case names it. */
    propertyName: property,
    property: review ? JSON.stringify(review) : '',
    attachments: [...attachments],
    eTag: 1,
    failUploads: 0,
    /* Pega refuses the Edit details action, for example on a closed case. */
    refuseEdit: false,
    /* Pega offers the action, but refuses the save itself. */
    refuseSave: false,
    refuseAttachments: false,
    downloads: [] as string[],
    /* Errors for the next saves of the case, in order. */
    saveErrors: [] as unknown[],
    /* Pega may list an attachment in another way than it was added. */
    listAs: (item: StoredAttachment): StoredAttachment => item,
    linkedCases: [] as string[],
    operator: reviewers[0],
    actions: [{ ID: mapping.pyUpdateCaseDetails ?? 'pyUpdateCaseDetails' }],
    status: 'New',
    assignments: undefined as unknown,
    install: () => {
      const keyMapping = createKeyMappingStubs(mapping);
      window.PCore = {
        ...keyMapping,
        getEnvironmentInfo: () => ({
          ...keyMapping.getEnvironmentInfo(),
          getOperatorIdentifier: () => server.operator.id,
          getOperatorName: () => server.operator.name,
        }),
        getConstants: () => ({
          CASE_INFO: {
            CASE_INFO: 'caseInfo',
            CASE_INFO_ID: 'caseInfo.ID',
            AVAILABLEACTIONS: 'caseInfo.availableActions',
            ASSIGNMENTS: 'caseInfo.assignments',
          },
        }),
        getAttachmentUtils: () => ({
          getCaseAttachments: async () =>
            server.attachments.map((item) => ({ ...server.listAs(item), bytes: undefined })),
          downloadAttachment: async (id: string) => {
            const found = server.attachments.find((item) => item.ID === id);
            // What a user sees who opens a deleted file from a list that was not refreshed.
            if (!found) throw refusal(404);
            server.downloads.push(id);
            return { data: typeof found.bytes === 'function' ? await found.bytes() : found.bytes };
          },
          uploadAttachment: async (file: File) => {
            if (server.refuseAttachments) throw refusal(403);
            if (server.failUploads > 0) {
              server.failUploads -= 1;
              throw new Error('offline');
            }
            sequence += 1;
            const ID = '00000000-0000-4000-8000-' + String(sequence).padStart(12, '0');
            uploads.set(ID, await readFile(file));
            return { ID };
          },
          linkAttachmentsToCase: async (caseId: string, items: { ID: string; category: string; name: string }[]) => {
            server.linkedCases.push(caseId);
            items.forEach((item) =>
              server.attachments.unshift({
                ID: 'LINK-ATTACHMENT ' + caseId + '!' + item.ID.slice(-4),
                category: item.category,
                name: item.name,
                fileName: item.name + '.pdf',
                createTime: new Date().toISOString(),
                bytes: uploads.get(item.ID) as Uint8Array,
              }),
            );
          },
          deleteAttachment: async (id: string) => {
            server.attachments = server.attachments.filter((item) => item.ID !== id);
          },
        }),
        getCaseUtils: () => ({
          getCaseEditLock: async () => {
            if (server.refuseEdit) throw refusal(403);
            return {
              headers: { etag: String(server.eTag) },
              data: { data: { caseInfo: { content: { [property]: server.property } } } },
            };
          },
          updateCaseEditFieldsData: async (
            caseId: string,
            changes: Record<string, Record<string, string>>,
            eTag: string,
          ) => {
            if (server.refuseSave) throw refusal(403);
            if (server.saveErrors.length) throw server.saveErrors.shift();
            if (eTag !== String(server.eTag)) throw refusal(409);
            server.property = changes[caseId][property];
            server.eTag += 1;
          },
        }),
        getDataApiUtils: () => ({}),
        getContainerUtils: () => ({
          updateCaseContextEtag: () => undefined,
          updateRelatedContextEtag: () => undefined,
        }),
      } as unknown as typeof PCore;
    },
  };
  server.install();
  return server;
};

export type MockCase = ReturnType<typeof createCase>;

/** Opens the case in a new browser session: the property has the value of that moment until the case is opened again. */
export const connectCase = (
  server: MockCase,
  {
    caseId = CASE_ID,
    configured = '@P .' + server.propertyName,
    assignments = () => server.assignments,
  }: { caseId?: string; configured?: string; assignments?: () => unknown } = {},
) => {
  const { property } = server;
  const pConnect = {
    getValue: (key: string) => {
      if (key === 'caseInfo') return { ID: caseId, status: server.status };
      if (key === 'caseInfo.ID') return caseId;
      if (key === 'caseInfo.availableActions') return server.actions;
      if (key === 'caseInfo.assignments') return assignments();
      return key.replace(/^\./, '') === server.propertyName ? property : '';
    },
    getContextName: () => 'primary',
    getLocalizedValue: (text: string) => text,
    getRawConfigProps: () => ({ annotationsProperty: configured }),
    getActionsApi: () => ({ updateFieldValue: () => undefined }),
  } as unknown as typeof PConnect;
  return () => pConnect;
};
