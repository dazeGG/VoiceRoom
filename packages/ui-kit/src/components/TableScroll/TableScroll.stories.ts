import type { Meta, StoryObj } from '@storybook/vue3-vite';
import TableScroll from './TableScroll.vue';

const meta = {
  title: 'Components/Structure/TableScroll',
  component: TableScroll,
  tags: ['autodocs'],
  args: { label: 'Weekly activity' },
  parameters: {
    docs: {
      description: {
        component: 'A named scroll region for a semantic table. Focus it with Tab and scroll with the arrow keys.'
      }
    }
  },
  render: (args) => ({
    components: { TableScroll },
    setup: () => ({ args }),
    template: `
      <TableScroll v-bind="args" style="max-inline-size: 16rem">
        <table style="min-inline-size: 28rem">
          <thead><tr><th scope="col">Week</th><th scope="col">People</th><th scope="col">Groups</th></tr></thead>
          <tbody><tr><th scope="row">7 December</th><td>12</td><td>4</td></tr></tbody>
        </table>
      </TableScroll>`
  })
} satisfies Meta<typeof TableScroll>;

export default meta;
export const Default: StoryObj<typeof meta> = {};

/** Transparent, for a table that sits directly on the page. */
export const Plain: StoryObj<typeof meta> = { args: { variant: 'plain' } };
