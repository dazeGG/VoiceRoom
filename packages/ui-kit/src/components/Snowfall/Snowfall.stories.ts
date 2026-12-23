import type { Meta, StoryObj } from '@storybook/vue3-vite';

import Snowfall from './Snowfall.vue';

const meta = {
  title: 'Components/Seasonal/Snowfall',
  component: Snowfall,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Slow snow for the New Year season. Decorative: `aria-hidden`, no pointer events.',
          '',
          '- It fills the nearest positioned parent and sits behind the content; give the content its own stacking above it.',
          '- Use it on screens without a call only: voice is the one thing that gets the CPU.',
          '- `count` sets the dots; `crystals` adds a few large snowflakes.',
          '- Flakes sway at individual rates, and a passing gust moves the whole scatter.',
          '- `prefers-reduced-motion` or `setDecorMotion(false)` stops the fall and leaves the flakes in place.'
        ].join('\n')
      }
    }
  },
  args: { count: 34, crystals: true },
  render: (args) => ({
    components: { Snowfall },
    setup: () => ({ args }),
    template:
      '<div style="position: relative; width: 640px; height: 240px; border: 1px solid var(--vr-line); border-radius: var(--radius-16); background: var(--vr-bg); overflow: hidden"><Snowfall v-bind="args" /></div>'
  })
} satisfies Meta<typeof Snowfall>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const DotsOnly: Story = { args: { crystals: false } };
export const Dense: Story = { args: { count: 80 } };
