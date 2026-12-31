import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button, Flex, Option, Select, Text } from '@pega/cosmos-react-core';
import { assignmentOf, configProps, connectCase, createCase, reviewers, sampleReview } from './mock';
import type { Operator } from './utils';
import { PegaExtensionsPDFReviewer, type PegaExtensionsPDFReviewerProps } from './index';

type StoryArgs = Omit<PegaExtensionsPDFReviewerProps, 'getPConnect'>;

/* One in-memory case for all stories: highlights, comments, and uploads are kept until the page is reloaded */
const server = createCase(sampleReview, [
  {
    ID: sampleReview.attachmentId,
    category: configProps.attachmentCategory,
    name: 'SamplePDF',
    fileName: 'SamplePDF.pdf',
    createTime: '2026-01-01T00:00:00Z',
    bytes: async () => (await fetch('./SamplePDF.pdf')).arrayBuffer(),
  },
]);

/* Opens the case as the given operator; without an assignee no step of the case is open */
const PDFReviewerSession = ({
  operator,
  assignee,
  args,
}: {
  operator: Operator;
  assignee?: Operator;
  args: StoryArgs;
}) => {
  /* Connected once, so the widget does not see a new getPConnect every time the story re-renders */
  const [getPConnect] = useState(() => {
    server.operator = operator;
    server.install();
    return connectCase(server, { assignments: () => (assignee ? [assignmentOf(assignee, operator)] : []) });
  });
  return <PegaExtensionsPDFReviewer {...args} getPConnect={getPConnect} />;
};

/* Every story installs its own fake PCore, so on the Docs page an example is rendered in a frame of its own */
const inOwnFrame = (iframeHeight: number) => ({ docs: { story: { inline: false, iframeHeight } } });

/* Controls that only apply while the review can be changed, so they follow the Designer's visibility rules */
const whenEditable = { arg: 'disableEditing', eq: false } as const;

const meta = {
  title: 'Widgets/PDF Reviewer',
  component: PegaExtensionsPDFReviewer,
  args: {
    getPConnect: connectCase(server),
  },
  argTypes: {
    restrictToAssignee: { if: whenEditable },
    saveMode: { if: whenEditable },
    getPConnect: { table: { disable: true } },
  },
} satisfies Meta<typeof PegaExtensionsPDFReviewer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => <PDFReviewerSession operator={reviewers[0]} args={args} />,
  args: configProps,
};

/* Three reviewers work on the case one after the other; "Submit step" routes the case to the next one */
const SequentialReviewDemo = (args: StoryArgs) => {
  const [step, setStep] = useState(0);
  const [signedIn, setSignedIn] = useState(0);
  const assignee = reviewers.at(step);
  return (
    <Flex container={{ direction: 'column', gap: 2 }}>
      <Flex container={{ alignItems: 'end', wrap: 'wrap', gap: 2 }}>
        <Select
          label='Signed in as'
          value={String(signedIn)}
          onChange={(event) => setSignedIn(Number(event.target.value))}
        >
          {reviewers.map(({ id, name }, index) => (
            <Option key={id} value={String(index)}>
              {name}
            </Option>
          ))}
        </Select>
        <Text>Assigned to: {assignee?.name ?? 'nobody, the review is complete'}</Text>
        <Button
          disabled={signedIn !== step}
          onClick={() => {
            setStep(step + 1);
            setSignedIn(Math.min(step + 1, reviewers.length - 1));
          }}
        >
          Submit step
        </Button>
      </Flex>
      <PDFReviewerSession key={`${step}-${signedIn}`} operator={reviewers[signedIn]} assignee={assignee} args={args} />
    </Flex>
  );
};

export const SequentialReview: Story = {
  parameters: inOwnFrame(900),
  render: (args) => <SequentialReviewDemo {...args} />,
  args: {
    ...configProps,
    restrictToAssignee: true,
  },
};
