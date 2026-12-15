import type { Meta, StoryObj } from '@storybook/react-webpack5';
import { PegaExtensionsPdfReview } from './index';

/* Storybook stand-ins for the signed-in Pega operator and a second reviewer. */
const storybookOperator = { id: 'storybook.reviewer', name: 'Storybook Reviewer' };
const otherReviewer = { id: 'storybook.colleague', name: 'Storybook Colleague' };

const sample = JSON.stringify({
  version: 1,
  attachmentId: 'sample-pdf',
  fileName: 'SamplePDF.pdf',
  highlights: [
    {
      id: 'example',
      page: 1,
      text: 'Select any word or line to start a discussion.',
      boxes: [],
      createdBy: otherReviewer,
      location: { page: 1, startLine: 2, endLine: 2 },
      comments: [
        // Saved before authors were recorded: shown as read-only.
        { id: 'legacy', body: 'A comment without author details.', createdAt: '2026-01-05T09:30:00.000Z' },
        {
          id: 'colleague',
          body: 'Comment by another reviewer.',
          createdAt: '2026-01-06T14:10:00.000Z',
          author: otherReviewer,
          location: { page: 1, startLine: 2, endLine: 2 },
        },
      ],
    },
  ],
});

/* In-memory stand-in for the case, so saved changes survive re-renders of the story. */
const caseContent: Record<string, string> = { PdfReviewData: sample };
type StoredAttachment = { ID: string; category: string; fileName: string; createTime: string; bytes?: ArrayBuffer };
const caseAttachments: StoredAttachment[] = [
  { ID: 'sample-pdf', category: 'PDFReview', fileName: 'SamplePDF.pdf', createTime: '2026-01-01T00:00:00Z' },
];
const uploads = new Map<string, { name: string; bytes: ArrayBuffer }>();
let eTag = 1;

const meta = {
  title: 'Widgets/PDF review and comments',
  component: PegaExtensionsPdfReview,
  render: (args) => {
    window.PCore = {
      getConstants: () => ({
        CASE_INFO: { CASE_INFO: 'caseInfo', CASE_INFO_ID: 'caseId', AVAILABLEACTIONS: 'caseInfo.availableActions' },
      }),
      getAttachmentUtils: () => ({
        getCaseAttachments: async () =>
          caseAttachments.map(({ ID, category, fileName, createTime }) => ({ ID, category, fileName, createTime })),
        downloadAttachment: async (id: string) => {
          const stored = caseAttachments.find((item) => item.ID === id);
          if (stored?.bytes) return { data: stored.bytes };
          return { data: await (await fetch('./SamplePDF.pdf')).arrayBuffer() };
        },
        uploadAttachment: async (file: File) => {
          const ID = 'storybook-pdf-' + Date.now();
          uploads.set(ID, { name: file.name, bytes: await file.arrayBuffer() });
          return { ID };
        },
        linkAttachmentsToCase: async (_caseId: string, items: { ID: string; category: string; name: string }[]) => {
          items.forEach((item) =>
            caseAttachments.push({
              ID: item.ID,
              category: item.category,
              fileName: item.name,
              createTime: new Date().toISOString(),
              bytes: uploads.get(item.ID)?.bytes,
            }),
          );
        },
      }),
      getCaseUtils: () => ({
        getCaseEditLock: async () => ({
          headers: { etag: String(eTag) },
          data: { data: { caseInfo: { content: { ...caseContent } } } },
        }),
        updateCaseEditFieldsData: async (_caseId: string, changeSet: Record<string, Record<string, string>>) => {
          Object.assign(caseContent, Object.values(changeSet)[0]);
          eTag += 1;
          return {};
        },
      }),
      getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
      getEnvironmentInfo: () => ({
        getKeyMapping: (key: string) => key,
        getOperatorIdentifier: () => storybookOperator.id,
        getOperatorName: () => storybookOperator.name,
      }),
    } as unknown as typeof PCore;
    return (
      <PegaExtensionsPdfReview
        {...args}
        getPConnect={() =>
          ({
            getValue: (key: string) => {
              if (key === 'caseInfo') return { ID: 'SAMPLE-1' };
              if (key === '.PdfReviewData') return caseContent.PdfReviewData;
              if (key === 'caseInfo.availableActions') return [{ ID: 'pyUpdateCaseDetails' }];
              return '';
            },
            getContextName: () => 'storybook',
            getLocalizedValue: (text: string) => text,
            getActionsApi: () => ({ updateFieldValue: () => undefined }),
          }) as unknown as typeof PConnect
        }
      />
    );
  },
} satisfies Meta<typeof PegaExtensionsPdfReview>;

export default meta;
type Story = StoryObj<typeof PegaExtensionsPdfReview>;

export const Default: Story = {
  args: {
    title: 'PDF review',
    annotationsProperty: '@P .PdfReviewData',
    attachmentCategory: 'PDFReview',
    disableEditing: false,
    saveMode: 'case',
    getPConnect: () => ({}) as typeof PConnect,
  },
};
