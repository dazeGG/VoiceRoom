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
          '- `md` in a message, `sm` in a narrow row.',
          '- `fill` shares the whole width between the bars; where there is no room for all of them, neighbours merge.',
          '- `live` is a recording being made: text colour, the newest bar at the end, older ones clipped at the start.',
          '- Before playback starts, pass `progress: 1`: the whole message is in the accent.'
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
export const Fill: Story = { args: { fill: true, progress: 1 } };
export const Live: Story = { args: { live: true, peaks: Array.from({ length: 200 }, (_, i) => 20 + ((i * 37) % 80)) } };
