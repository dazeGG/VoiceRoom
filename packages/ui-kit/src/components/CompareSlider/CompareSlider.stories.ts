import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { userEvent, within } from 'storybook/test';
import { ref } from 'vue';
import CompareSlider from './CompareSlider.vue';

type Args = { label: string; modelValue: number };

const meta = {
  title: 'Components/Inputs/CompareSlider',
  component: CompareSlider,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Two pictures of the same size on one spot with a divider between them: `before` on the left, `after` on the right.',
          '',
          '- Give it pictures without controls of their own: the slider covers them.',
          '- `v-model` is the share of the width taken by `before`, 0–100, 50 by default.',
          '- `label` names the slider. Arrows, Home, End, a drag and a tap move it; a phone still scrolls the page vertically.'
        ].join('\n')
      }
    }
  },
  args: { label: 'Граница между старой и новой темой', modelValue: 50 },
  render: (args: Args) => ({
    components: { CompareSlider },
    setup: () => ({ args, value: ref(args.modelValue) }),
    template: `
      <div style="width: min(100vw - var(--space-32), calc(var(--space-64) * 8))">
        <CompareSlider :label="args.label" v-model="value">
          <template #before>
            <div style="display: grid; aspect-ratio: 2 / 1; place-items: center; background: var(--vr-surface-3)">Было</div>
          </template>
          <template #after>
            <div style="display: grid; aspect-ratio: 2 / 1; place-items: center; background: var(--vr-surface); border: calc(var(--space-2) / 2) solid var(--vr-line)">Станет</div>
          </template>
        </CompareSlider>
      </div>
    `
  })
} satisfies Meta<Args>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const AllAfter: Story = { args: { modelValue: 0 } };
export const AllBefore: Story = { args: { modelValue: 100 } };
export const Focused: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    within(canvasElement).getByRole('slider').focus();
  }
};
