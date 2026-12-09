import type { Meta, StoryObj } from '@storybook/vue3-vite';

import Avatar from '../Avatar/Avatar.vue';
import HatHint from './HatHint.vue';

const meta = {
  title: 'Components/Seasonal/HatHint',
  component: HatHint,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'An avatar that tells about its hat: the name, how it is earned and an optional link. Used on someone else’s avatar.',
          '',
          '- The card is a HoverCard preview: it opens after 400 ms of hover and on focus, and Escape closes it.',
          '- The slot gets `motion`. An earned hat plays its loop while the card is open; set `still` where nothing may move (calls).',
          '- `actionLabel` adds the link under the text and `action` fires on press; leave it empty to show no link.',
          '- `focusable` (default) makes the avatar a keyboard stop. Turn it off where a parent already owns the focus.'
        ].join('\n')
      }
    }
  },
  args: {
    hat: 'antlers',
    label: 'Рожки с гирляндой',
    rule: 'За 10 часов в голосе',
    actionLabel: 'Выбрать свою шапку'
  },
  render: (args) => ({
    components: { Avatar, HatHint },
    setup: () => ({ args }),
    template: `
      <div style="padding: 80px 120px">
        <HatHint v-bind="args" v-slot="{ motion }">
          <Avatar name="Аня" color-key="blurple" :size="56" :hat="args.hat" :hat-motion="motion" />
        </HatHint>
      </div>
    `
  })
} satisfies Meta<typeof HatHint>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const NoLink: Story = { args: { actionLabel: undefined, hat: 'santa', rule: 'Бесплатная' } };
export const StillInCalls: Story = { args: { still: true } };
