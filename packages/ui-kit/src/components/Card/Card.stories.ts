import type { Meta, StoryObj } from '@storybook/vue3-vite';
import Card from './Card.vue';

const meta = {
  title: 'Components/Structure/Card',
  component: Card,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Own surface for grouped content that is not nested inside another card.',
          '',
          '- Use radius 16 and padding 16.',
          '- Do not nest a card inside a card. Separate the contents with `--vr-line`.',
          '- `variant: beta` is the VoiceRoom R surface, for its invitation only; a soft light follows a mouse.',
          '- `variant: dashed` draws a dashed outline without a fill, for an optional invitation such as the feedback card in the sidebar.'
        ].join('\n')
      }
    }
  },
  args: { as: 'article' },
  render: (args) => ({
    components: { Card },
    setup: () => ({ args }),
    template: `<Card v-bind="args"><p>Сводка по комнате</p></Card>`
  })
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Plain: Story = { args: { as: 'div' } };
export const Section: Story = { args: { as: 'section' } };
export const Dashed: Story = { args: { as: 'div', variant: 'dashed' } };
export const Beta: Story = { args: { variant: 'beta' } };
