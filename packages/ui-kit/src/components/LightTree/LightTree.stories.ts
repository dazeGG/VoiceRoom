import type { Meta, StoryObj } from '@storybook/vue3-vite';

import LightTree from './LightTree.vue';

const meta = {
  title: 'Components/Seasonal/LightTree',
  component: LightTree,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'A tree of light spirals with a star, for the New Year season. Decorative: `aria-hidden`, no pointer events.',
          '',
          '- `size` is the width; the height follows. Use it as a quiet corner piece behind the content.',
          '- `drift` draws the snow drift under the tree.',
          '- Some lights and the star pulse with `twinkle`; `prefers-reduced-motion` stills them.'
        ].join('\n')
      }
    }
  },
  args: { size: 220, drift: true, twinkle: true },
  render: (args) => ({
    components: { LightTree },
    setup: () => ({ args }),
    template: '<div style="padding: var(--space-24); background: var(--vr-bg)"><LightTree v-bind="args" /></div>'
  })
} satisfies Meta<typeof LightTree>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithoutDrift: Story = { args: { drift: false } };
export const Still: Story = { args: { twinkle: false } };
export const Small: Story = { args: { size: 120 } };
