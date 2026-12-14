import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';
import MetricPicker from './MetricPicker.vue';
import type { MetricPickerProps } from './types';

// Storybook's metadata type needs a concrete component option on the generic SFC.
const StoryMetricPicker = Object.assign({ inheritAttrs: true }, MetricPicker<string>);

const meta = {
  title: 'Components/Inputs/MetricPicker',
  component: StoryMetricPicker,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Reka RadioGroup for choosing one metric out of a short list; the chart beside it shows the chosen one.',
          '',
          '- A row is 56 high: the label (13, `--vr-text-2`), the figure (18, 600, tabular) with its change (12, `--vr-text-muted`), and a decorative line of the period on the right.',
          '- The chosen row sits on `--vr-surface-3` and its line is `--vr-accent`; the others draw `--vr-text-3`. Accent marks only the chosen metric.',
          '- Pass the figure and the change already formatted. Leave the change out when there is no previous period to compare with; never show a fake zero.',
          '- A null in `spark` is a gap in the line. A metric with no values draws no line.',
          '- Arrow keys move the choice; the group has one tab stop.'
        ].join('\n')
      }
    }
  },
  args: {
    label: 'Показатель',
    modelValue: 'visits',
    options: [
      { id: 'visits', label: 'Визиты', valueText: '1 240', changeText: '+22%', spark: [4, 9, 6, 12, 8, 15, 11, 18] },
      {
        id: 'views',
        label: 'Просмотры страниц',
        valueText: '2 822',
        changeText: '+20%',
        spark: [5, 7, 9, 8, 12, 11, 14, 16]
      },
      {
        id: 'open',
        label: 'Нажали «Открыть в браузере»',
        valueText: '214',
        changeText: '+30%',
        spark: [1, 3, null, null, 4, 2, 5, 6]
      },
      { id: 'download', label: 'Нажали «Скачать»', valueText: '96', spark: [] }
    ]
  },
  render: (args: MetricPickerProps<string> & { modelValue: string }) => ({
    components: { MetricPicker },
    setup: () => ({ args, selected: ref(args.modelValue) }),
    template: '<div style="max-width: 360px"><MetricPicker v-bind="args" v-model="selected" /></div>'
  })
} satisfies Meta<typeof StoryMetricPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { ...meta.args } };
