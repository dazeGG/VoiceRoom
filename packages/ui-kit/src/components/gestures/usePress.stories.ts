import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';
import Card from '../Card/Card.vue';
import { usePress } from './use-press';

const meta = {
  title: 'Components/Gestures/usePress',
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Long press and double tap for touch and pen; the mouse keeps its own click and context menu.',
          '',
          '- Spread the returned handlers with `v-bind`.',
          '- A movement over 8px or a scroll cancels the press; the click that follows a long press is swallowed.',
          '- A double tap on a button or link inside the element does not count.',
          '- Offer the same actions from a button or a menu: a gesture is never the only way.'
        ].join('\n')
      }
    }
  },
  render: () => ({
    components: { Card },
    setup() {
      const last = ref('Нажмите и удерживайте или коснитесь дважды.');
      const press = usePress({
        onLongPress: () => (last.value = 'Долгое нажатие'),
        onDoubleTap: () => (last.value = 'Двойное касание')
      });
      return { last, press };
    },
    template: '<div v-bind="press"><Card>{{ last }}</Card></div>'
  })
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
