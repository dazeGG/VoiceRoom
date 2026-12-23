import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { userEvent, within } from 'storybook/test';
import { ref } from 'vue';
import { ACCENT_RANGE, BACKGROUND_RANGE, FULL_RANGE } from '../../theme-colors';
import ColorPicker from './ColorPicker.vue';
import type { ColorPickerProps } from './types';

const accents = [
  { label: 'Volt', value: '#c9f558' },
  { label: 'Ice', value: '#66d5f7' },
  { label: 'Coral', value: '#ff8c69' },
  { label: 'Фиолетовый', value: '#b8a1ff' },
  { label: 'Розовый', value: '#ff8fc0' },
  { label: 'Жёлтый', value: '#f7c65a' },
  { label: 'Зелёный', value: '#5fe0b0' },
  { label: 'Синий', value: '#8fb4ff' }
];

const backgrounds = [
  { label: 'Графит', value: '#0c0d0f' },
  { label: 'Слива', value: '#1d1222' },
  { label: 'Ночь', value: '#0f1424' },
  { label: 'Хвоя', value: '#0c1712' }
];

type Args = ColorPickerProps & { modelValue: string };

const meta = {
  title: 'Components/Inputs/ColorPicker',
  component: ColorPicker,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'A 44 swatch that opens a popover: preset circles, a saturation and lightness area, a hue slider and a HEX field.',
          '',
          '- Use it when the colour must stay inside a range, or when presets help: the area holds only colours of `range`, and a typed HEX is fitted into it.',
          '- Use `ColorField` when the platform picker and any colour are enough, as on the widget page.',
          '- `label` names the swatch and the panel; put the visible label in the row around it.',
          '- `v-model` is a lower case `#rrggbb` string and changes live while dragging.',
          '- Keyboard on the area: arrows 2%, Shift+arrows 10%, Home and End for saturation, Page Up and Page Down for lightness. Escape closes and returns focus.'
        ].join('\n')
      }
    }
  },
  args: { label: 'Акцент', modelValue: '#66d5f7', range: ACCENT_RANGE, presets: accents, disabled: false },
  render: (args: Args) => ({
    components: { ColorPicker },
    setup: () => {
      const value = ref(args.modelValue);
      return { args, value };
    },
    template: `
      <div style="display: grid; grid-template-columns: 1fr auto; align-items: center; gap: var(--space-48); min-width: calc(var(--space-64) * 4); min-height: calc(var(--space-64) * 8); align-content: start">
        <span>{{ args.label }}</span>
        <ColorPicker v-bind="args" v-model="value" />
      </div>
    `
  })
} satisfies Meta<Args>;

export default meta;
type Story = StoryObj<typeof meta>;

const open: Story['play'] = async ({ canvasElement }) => {
  await userEvent.click(within(canvasElement).getByRole('button'));
};

export const Closed: Story = {};
export const Accent: Story = { play: open };
export const Background: Story = {
  args: { label: 'Фон', modelValue: '#1d1222', range: BACKGROUND_RANGE, presets: backgrounds },
  play: open
};
export const FullRange: Story = {
  args: { label: 'Текст', modelValue: '#f2f1f8', range: FULL_RANGE, presets: [] },
  play: open
};
export const Disabled: Story = { args: { disabled: true } };
