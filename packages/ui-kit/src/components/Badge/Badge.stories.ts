import type { Meta, StoryObj } from '@storybook/vue3-vite';
import Badge from './Badge.vue';

const meta = {
  title: 'Components/Feedback/Badge',
  component: Badge,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Count, status mark or category label.',
          '',
          '- Use sm 16 and md 20, and a dot of 8 (`--dot`).',
          '- Use accent for unread, muted for a reference count, danger for reports and errors, and warning or soft for words in small caps («Бета» (Beta)).',
          '- Place sm on an icon or an avatar with a 2px stroke in the background colour.',
          '- Above 99, show «99+». Provide a localized `label` with the exact count when the count carries meaning.',
          '- Use an `online` dot next to text that names the status.',
          '- Use slate and indigo for categories. Use the label variant for a named category with a dot, or the dot variant alongside a separate text label.'
        ].join('\n')
      }
    }
  },
  args: { count: 12, size: 'md', tone: 'accent', variant: 'pill' }
} satisfies Meta<typeof Badge>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Accent: Story = {};
export const Muted: Story = { args: { tone: 'muted', count: 4 } };
export const Danger: Story = { args: { tone: 'danger', count: 2 } };
export const Overflow: Story = { args: { count: 135 } };
export const SmallWithRing: Story = { args: { size: 'sm', ring: true, count: 3 } };
export const Dot: Story = { args: { variant: 'dot' } };
export const LiveDot: Story = {
  args: { tone: 'online', variant: 'dot' },
  render: (args) => ({
    components: { Badge },
    setup: () => ({ args }),
    template: '<span><Badge v-bind="args" /> В звонке</span>'
  })
};
export const Categories: Story = {
  render: () => ({
    components: { Badge },
    template: `
      <Badge tone="slate" variant="label">Петербург</Badge>
      <Badge tone="indigo" variant="label">Москва</Badge>
      <span><Badge tone="indigo" variant="dot" /> Москва</span>
    `
  })
};
export const OneMissedCall: Story = { args: { tone: 'danger', count: 1, label: '1 пропущенный звонок' } };
export const TwoMissedCalls: Story = { args: { tone: 'danger', count: 2, label: '2 пропущенных звонка' } };
export const FiveMissedCalls: Story = { args: { tone: 'danger', count: 5, label: '5 пропущенных звонков' } };
export const OverflowMissedCalls: Story = { args: { tone: 'danger', count: 105, label: '105 пропущенных звонков' } };
export const Words: Story = {
  render: () => ({
    components: { Badge },
    template: '<Badge tone="soft">Бета</Badge> <Badge tone="warning">Скоро</Badge>'
  })
};
