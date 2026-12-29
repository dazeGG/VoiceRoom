import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';
import StoryIcon from '../../../.storybook/StoryIcon.vue';
import BottomNav from './BottomNav.vue';
import BottomNavItem from './BottomNavItem.vue';

const meta = {
  title: 'Components/Navigation/BottomNav',
  component: BottomNav,
  tags: ['autodocs'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: [
          'The tab bar at the bottom of a phone screen.',
          '',
          '- Three to five equal columns, 56px high plus the safe area.',
          '- Mark the open section with `current`; pass the unread count as `badge` with a `badge-label`.',
          '- Phones only: wider screens keep their side navigation.'
        ].join('\n')
      }
    }
  },
  args: { label: 'Разделы' },
  render: (args) => ({
    components: { BottomNav, BottomNavItem, StoryIcon },
    setup: () => ({ args, current: ref('chats') }),
    template: `<BottomNav v-bind="args">
      <BottomNavItem label="Чаты" :current="current === 'chats'" :badge="3" badge-label="3 непрочитанных" @click="current = 'chats'"><template #icon><StoryIcon name="reply" /></template></BottomNavItem>
      <BottomNavItem label="Комнаты" :current="current === 'rooms'" @click="current = 'rooms'"><template #icon><StoryIcon name="check" /></template></BottomNavItem>
      <BottomNavItem label="Друзья" :current="current === 'friends'" :badge="120" badge-label="120 заявок" @click="current = 'friends'"><template #icon><StoryIcon name="heart" /></template></BottomNavItem>
    </BottomNav>`
  })
} satisfies Meta<typeof BottomNav>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
