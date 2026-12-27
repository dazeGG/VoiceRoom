import type { Meta, StoryObj } from '@storybook/vue3-vite';

import Fireworks from './Fireworks.vue';

const meta = {
  title: 'Components/Seasonal/Fireworks',
  component: Fireworks,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'The salute of the New Year greeting: a volley of ten bursts, then a calmer one that goes on. Decorative: `aria-hidden`, no pointer events.',
          '',
          '- It fills the nearest positioned parent and sits behind the content; give the content its own stacking above it.',
          '- `elapsed` is the clock: seconds since midnight. The bursts stand on the seconds of the `new-year` sound.',
          '- The bursts keep to the sides, where the greeting has no words.',
          '- It goes on for as long as it is mounted; whoever shows it takes it away.',
          '- `prefers-reduced-motion` or `setDecorMotion(false)` shows nothing.'
        ].join('\n')
      }
    }
  },
  render: () => ({
    components: { Fireworks },
    setup: () => {
      const start = performance.now();
      return { elapsed: () => (performance.now() - start) / 1000 - 1 };
    },
    template:
      '<div style="position: relative; width: 640px; height: 360px; border: 1px solid var(--vr-line); border-radius: var(--radius-16); background: var(--vr-bg); overflow: hidden"><Fireworks :elapsed="elapsed" /></div>'
  }),
  args: { elapsed: () => 0 }
} satisfies Meta<typeof Fireworks>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
