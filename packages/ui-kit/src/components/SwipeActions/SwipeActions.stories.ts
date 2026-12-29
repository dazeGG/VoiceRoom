import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { h, ref } from 'vue';
import StoryIcon from '../../../.storybook/StoryIcon.vue';
import Button from '../Button/Button.vue';
import ListItem from '../ListItem/ListItem.vue';
import SwipeActions from './SwipeActions.vue';

const meta = {
  title: 'Components/Gestures/SwipeActions',
  component: SwipeActions,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Row actions revealed by dragging the row left with a finger or a pen.',
          '',
          '- Opens past 60px; a press outside, a scroll or a choice closes it.',
          '- Closed actions are inert, so the keyboard and screen readers need the same actions elsewhere: a row menu or a button.',
          '- The action buttons are built when a drag starts or the row opens, so long lists stay cheap.',
          '- `v-model:open` lets a list keep one row open at a time.'
        ].join('\n')
      }
    }
  },
  args: {
    actions: [
      { id: 'mute', label: 'Без звука', icon: () => h(StoryIcon, { name: 'bell-off' }) },
      { id: 'delete', label: 'Удалить', icon: () => h(StoryIcon, { name: 'trash-2' }), tone: 'danger' }
    ]
  },
  render: (args) => ({
    components: { Button, ListItem, SwipeActions },
    setup: () => ({ args, open: ref(false), chosen: ref('') }),
    template: `<div style="width: 360px">
      <SwipeActions v-bind="args" v-model:open="open" @select="chosen = $event"><ListItem>Мария</ListItem></SwipeActions>
      <Button @click="open = !open">Действия строки</Button> {{ chosen }}
    </div>`
  })
} satisfies Meta<typeof SwipeActions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
