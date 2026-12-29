import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';
import StoryIcon from '../../../.storybook/StoryIcon.vue';
import Card from '../Card/Card.vue';
import SwipeReply from './SwipeReply.vue';

const meta = {
  title: 'Components/Gestures/SwipeReply',
  component: SwipeReply,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Drag a message left with a finger to answer it.',
          '',
          '- `trigger` fires when released past 48px; the message always returns.',
          '- Drags from the left screen edge and on sideways scrolling content are ignored.',
          '- Keep «Ответить» in the message menu: a gesture is never the only way.'
        ].join('\n')
      }
    }
  },
  render: (args) => ({
    components: { Card, StoryIcon, SwipeReply },
    setup: () => ({ args, count: ref(0) }),
    template: `<div style="width: 360px">
      <SwipeReply v-bind="args" @trigger="count++"><Card>Привет, вы сегодня на связи?</Card><template #icon><StoryIcon name="reply" /></template></SwipeReply>
      <p>Ответов: {{ count }}</p>
    </div>`
  })
} satisfies Meta<typeof SwipeReply>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
