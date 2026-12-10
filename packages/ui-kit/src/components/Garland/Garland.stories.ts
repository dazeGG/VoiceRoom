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
          'A string of bulbs for the New Year season (15 December to 14 January). Decorative: `aria-hidden`, no pointer events.',
          '',
          '- Each span fits whole swags between the edges of its container. Use one span per header so the wires meet at the divider.',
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
export const AdjacentSpans: Story = {
  render: (args) => ({
    components: { Garland },
    setup: () => ({ args }),
    template: `
      <div style="display: grid; grid-template-columns: minmax(48px, 30%) 1fr; width: min(100%, 640px); min-width: 240px; overflow: auto; resize: horizontal">
        <Garland v-bind="args" />
        <Garland v-bind="args" :seed="11" />
      </div>`
  })
};
