import type { Meta, StoryObj } from '@storybook/react-webpack5';
import { CaseTypeExplorer, type CaseTypeExplorerProps } from './index';
import { installPCore, inventoryRows, SUMMARY_PAGE, type Scenario } from './demo.fixtures';

type StoryArgs = CaseTypeExplorerProps & { scenario: Scenario };

const meta = {
  title: 'Widgets/Case Type Explorer',
  component: CaseTypeExplorer,
  parameters: { layout: 'fullscreen' },
  argTypes: {
    getPConnect: { table: { disable: true } },
    scenario: { table: { disable: true } },
  },
  render: ({ scenario, ...args }: StoryArgs) => {
    const { getPConnect } = installPCore(scenario);
    return <CaseTypeExplorer {...args} getPConnect={getPConnect} />;
  },
} satisfies Meta<StoryArgs>;

export default meta;
type Story = StoryObj<StoryArgs>;

const base = { heading: 'Case Type Explorer', rulePage: 'D_CaseTypeExplorer', height: 'auto' };

/** On a case: lifecycle stages come from the case, rules from the inventory. */
export const OnCase: Story = { args: { ...base, scenario: { onCase: true } } as StoryArgs };

/** The report also returns ruleset columns and descriptions, and an AI summary data page is configured. */
export const WithRuleSets: Story = {
  args: { ...base, summaryPage: SUMMARY_PAGE, scenario: { onCase: true, rows: inventoryRows(true) } } as StoryArgs,
};

/** On a page: no case, so no lifecycle; the class comes from the settings. */
export const OnPage: Story = {
  args: { ...base, initialClass: 'MyOrg-MotorIns-Work-MotorInsuranceClaim', scenario: {} } as StoryArgs,
};

/** The data page refuses access: the widget explains the cause and offers retry and XML import. */
export const AccessDenied: Story = {
  args: { ...base, scenario: { fail: { status: 403, message: 'Access denied' } } } as StoryArgs,
};

/** The data page returns only part of the inventory. */
export const Truncated: Story = { args: { ...base, scenario: { onCase: true, truncated: true } } as StoryArgs };
