import type { Meta, StoryObj } from '@storybook/react-webpack5';
import { PegaExtensionsRequirementChecklist } from './index';

const meta = {
  title: 'Widgets/Requirement Checklist',
  component: PegaExtensionsRequirementChecklist,
  argTypes: {
    items: { control: 'text' },
    persistCompletion: { control: 'boolean' },
    disabled: { control: 'boolean' },
  },
} satisfies Meta<typeof PegaExtensionsRequirementChecklist>;

export default meta;
type Story = StoryObj<typeof PegaExtensionsRequirementChecklist>;

export const Default: Story = {
  render: (args) => {
    window.PCore = {
      getNameSpaceUtils: () => ({
        getDefaultQualifiedName: (key: string) => key,
      }),
      getEnvironmentInfo: () => ({
        getKeyMapping: (key: string) => key,
      }),
    } as unknown as typeof PCore;

    return (
      <PegaExtensionsRequirementChecklist
        {...args}
        getPConnect={() =>
          ({
            getValue: () => '',
            getActionsApi: () => ({
              updateFieldValue: () => {},
            }),
          }) as unknown as typeof PConnect
        }
      />
    );
  },
  args: {
    title: 'Customer information',
    description: 'Collect all required details before continuing.',
    items: 'Collect customer identity\nConfirm contact details\nCollect required documents\nComplete final review',
    completedItemsProperty: '',
    persistCompletion: false,
    disabled: false,
  },
};
