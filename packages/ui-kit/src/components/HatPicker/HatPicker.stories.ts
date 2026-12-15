import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import HatPicker from './HatPicker.vue';

const options = [
  { value: 'none', label: 'Без шапки' },
  { value: 'santa', label: 'Красная' },
  { value: 'knit', label: 'Вязаная' },
  { value: 'party', label: 'Компания', hint: 'За звонок втроём', loops: true },
  { value: 'antlers', label: 'Рожки с гирляндой', hint: '10 часов в голосе · 6 из 10', locked: true, progress: 60 },
  { value: 'midnight', label: 'Новогодняя ночь', hint: 'Зайти в голос 1 января до 8:00', locked: true }
] as const;

const meta = {
  title: 'Components/Seasonal/HatPicker',
  component: HatPicker,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Vertical option cards for choosing the New Year hat. One radio group: «Без шапки», the free hats, then the earned ones.',
          '',
          '- Each card previews the person’s avatar in the hat at size 44. An earned hat plays its `loop` effect on the preview.',
          '- A locked card is disabled, shows a lock, how to earn it and, when `progress` is set, a progress bar.',
          '- The heart on a card marks the hat that stays on the profile card after the season. Only hats the person can wear offer it.',
          '- `v-model` is the chosen card (`none` for no hat); `v-model:heart` is the hat with the heart.',
          '- `compact` makes a row of small avatar-only cells for a popover: no heart, hint or progress. Name the cards by `label` and put the chosen card’s text next to it. An earned hat still plays its effect.',
          '- Set `disabled` while a change is being saved.'
        ].join('\n')
      }
    }
  },
  args: { options: [...options], name: 'Анна', colorKey: 'blurple', heartLabel: 'Любимая' },
  render: (args) => ({
    components: { HatPicker },
    setup: () => ({ args, chosen: ref('santa'), heart: ref<string | null>('party') }),
    template:
      '<div style="width: 520px"><HatPicker v-bind="args" v-model="chosen" v-model:heart="heart" aria-label="Новогодняя шапка" /></div>'
  })
} satisfies Meta<typeof HatPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Saving: Story = { args: { disabled: true } };

export const Compact: Story = {
  args: {
    compact: true,
    options: options.filter((option) => option.value !== 'none').map((o) => ({ value: o.value, label: o.label }))
  },
  render: (args) => ({
    components: { HatPicker },
    setup: () => ({ args, chosen: ref('santa') }),
    template: '<div style="width: 280px"><HatPicker v-bind="args" v-model="chosen" aria-label="Шапка" /></div>'
  })
};
