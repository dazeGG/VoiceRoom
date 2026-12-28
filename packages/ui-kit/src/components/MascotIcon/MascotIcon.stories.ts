import type { Meta, StoryObj } from '@storybook/vue3-vite';
import MascotIcon from './MascotIcon.vue';

const meta = {
  title: 'Components/Feedback/MascotIcon',
  component: MascotIcon,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'The standalone VoiceRoom mascot for a dark surface.',
          '',
          '- Use the original colour and choose `blink`, `look` or `scare` for the expression, or `still` where motion would distract, as in an avatar.',
          '- `greet` blinks three times and rests, and once more under a pointer.',
          '- `tone: beta` is the ice mascot of VoiceRoom R.',
          '- `tone: brand` keeps the VoiceRoom volt in every theme: it is the official account avatar.',
          '- `festive` puts on the New Year hat (red, worn over one ear) during the season. It is not drawn for `scare`.',
          '- Set `size` for the available space and keep any surrounding action independently labelled.'
        ].join('\n')
      }
    }
  },
  render: (args) => ({
    components: { MascotIcon },
    setup: () => ({ args }),
    template: '<MascotIcon v-bind="args" />'
  })
} satisfies Meta<typeof MascotIcon>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Blink: Story = { args: { variant: 'blink' } };
export const Look: Story = { args: { variant: 'look' } };
export const Scare: Story = { args: { variant: 'scare' } };
export const Festive: Story = { args: { variant: 'still', festive: true, size: 96 } };
export const Brand: Story = { args: { variant: 'still', tone: 'brand', size: 36 } };
export const Greet: Story = { args: { variant: 'greet', tone: 'beta', size: 80 } };
