import type { Meta, StoryObj } from '@storybook/vue3-vite';

import Avatar from '../Avatar/Avatar.vue';
import AvatarHat from './AvatarHat.vue';

const HATS = ['santa', 'knit', 'party', 'antlers', 'midnight'] as const;
const SIZES = [24, 28, 32, 36, 56, 80, 110, 160];

const meta = {
  title: 'Components/Seasonal/AvatarHat',
  component: AvatarHat,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'The New Year hat on an avatar. Pass `hat` (and `hatMotion`) to the Avatar; it draws this layer.',
          '',
          '- The brim lies on the top of the head and never covers the face. The hat rises 0.27 to 0.40 of the avatar size above it and is never clipped, so leave that room above the avatar.',
          '- Sizes and placement are in avatar diameters, so the hat fits every avatar size.',
          '- Omitted, an earned hat loops and a free hat stays still. `putOn` drops and bounces once. `loop` is «Компания» confetti and sway, «Рожки с гирляндой» glowing bulbs without sway, «Новогодняя ночь» stars and sway. `still` holds any of them.',
          '- A loop runs at 24 frames per second on one shared timer (`decor-motion`) and rests while the window cannot be seen, so many hats stay cheap on a fast display.',
          '- `ghost` is the red hat faded and grey, never animated: the invitation on a guest’s own tile to try a hat on.',
          '- `ghost-midnight` is the same for «Новогодняя ночь», without its stars: on 31 December and in the night of 1 January.',
          '- Reduced motion and `setDecorMotion(false)` turn every motion off.'
        ].join('\n')
      }
    }
  },
  args: { hat: 'santa', motion: 'still' },
  argTypes: {
    hat: { control: 'select', options: HATS },
    motion: { control: 'inline-radio', options: ['still', 'putOn', 'loop'] }
  },
  render: (args) => ({
    components: { Avatar },
    setup: () => ({ args }),
    template:
      '<div style="padding-top: 72px"><Avatar name="Анна" color-key="blurple" :size="110" :hat="args.hat" :hat-motion="args.motion" /></div>'
  })
} satisfies Meta<typeof AvatarHat>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const PutOn: Story = { args: { motion: 'putOn' } };
export const Loop: Story = { args: { hat: 'party', motion: 'loop' } };
export const Ghost: Story = { args: { hat: 'ghost' } };
export const GhostMidnight: Story = { args: { hat: 'ghost-midnight' } };

export const EveryHatAtEverySize: Story = {
  render: (args) => ({
    components: { Avatar },
    setup: () => ({ args, hats: HATS, sizes: SIZES }),
    template: `
      <div style="display: grid; gap: 24px">
        <div v-for="hat in hats" :key="hat" style="display: flex; align-items: flex-end; gap: 28px; padding-top: 72px">
          <Avatar v-for="size in sizes" :key="size" name="Анна" color-key="blurple" :size="size" :hat="hat" :hat-motion="args.motion" />
        </div>
      </div>`
  })
};

export const EarnedLoops: Story = {
  args: { motion: 'loop' },
  render: (args) => ({
    components: { Avatar },
    setup: () => ({ args }),
    template: `
      <div style="display: flex; gap: 32px; padding-top: 72px">
        <Avatar v-for="hat in ['party', 'antlers', 'midnight']" :key="hat" name="Анна" color-key="blurple" :size="110" :hat="hat" hat-motion="loop" />
      </div>`
  })
};
