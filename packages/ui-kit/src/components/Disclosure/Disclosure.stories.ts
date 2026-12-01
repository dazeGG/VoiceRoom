import type { Meta, StoryObj } from '@storybook/vue3-vite';
import Disclosure from './Disclosure.vue';

const meta = {
  title: 'Components/Structure/Disclosure',
  component: Disclosure,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'A titled part of a panel that opens and closes in place, such as the shared rooms in a profile.',
          '',
          '- Closed by default, so the actions below it stay in view; `defaultOpen` starts it open.',
          '- `count` says how many items are inside. Put the list itself in the default slot.'
        ].join('\n')
      }
    }
  },
  args: { title: 'Общие комнаты', count: 2 },
  render: (args) => ({
    components: { Disclosure },
    setup: () => ({ args }),
    template: `<Disclosure v-bind="args"><p style="margin: 0; padding: 8px">Настолки</p><p style="margin: 0; padding: 8px">Вечерний стрим</p></Disclosure>`
  })
} satisfies Meta<typeof Disclosure>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };
