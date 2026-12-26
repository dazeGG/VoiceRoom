import type { Meta, StoryObj } from '@storybook/vue3-vite';
import WaveformBars from './WaveformBars.vue';

const meta = {
  title: 'Components/Data display/WaveformBars',
  component: WaveformBars,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'The waveform of a voice message.',
          '',
          '- Decorative and hidden from screen readers: give the duration in text and playback as a button.',
          '- `md` in a message, `sm` in a narrow row.'
        ].join('\n')
      }
    }
  },
  args: { peaks: [20, 45, 80, 60, 30, 90, 70, 40, 55, 100, 65, 35, 50, 75, 25, 15], progress: 0.4 }
} satisfies Meta<typeof WaveformBars>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Medium: Story = {};
export const Small: Story = { args: { size: 'sm' } };
