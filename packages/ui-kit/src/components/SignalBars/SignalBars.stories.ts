import type { Meta, StoryObj } from '@storybook/vue3-vite';
import SignalBars from './SignalBars.vue';

const meta = {
  title: 'Components/Feedback/SignalBars',
  component: SignalBars,
  tags: ['autodocs'],
  args: { level: 3 },
  parameters: {
    docs: {
      description: {
        component:
          'Decorative signal quality indicator. Pair it with visible text. Levels 0–3 show unavailable, poor, fair and good quality.'
      }
    }
  }
} satisfies Meta<typeof SignalBars>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Good: Story = {};
export const Fair: Story = { args: { level: 2 } };
export const Poor: Story = { args: { level: 1 } };
export const Unavailable: Story = { args: { level: 0 } };
