import type { Meta, StoryObj } from '@storybook/vue3-vite';

import Garland from './Garland.vue';

const meta = {
  title: 'Components/Seasonal/Garland',
  component: Garland,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'An uneven string of bulbs for the New Year season (15 December to 14 January). Decorative: `aria-hidden`, no pointer events.',
          '',
          '- It fills the width of its container and clips there; place it on a divider line (the sidebar header, the room top bar) and let it hang.',
          '- The default is still. In a call nothing moves: do not set `twinkle` there.',
          '- `seed` picks another arrangement of the same bulbs.',
          '- Colours are the `--vr-festive-bulb-*` tokens and do not follow the theme. `prefers-reduced-motion` stills `twinkle`.'
        ].join('\n')
      }
    }
  },
  args: { seed: 7 },
  render: (args) => ({
    components: { Garland },
    setup: () => ({ args }),
    template:
      '<div style="width: 640px; border-top: 1px solid var(--vr-line); background: var(--vr-surface)"><Garland v-bind="args" /></div>'
  })
} satisfies Meta<typeof Garland>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Still: Story = {};
export const Twinkle: Story = { args: { twinkle: true } };
export const OtherSeed: Story = { args: { seed: 11 } };
