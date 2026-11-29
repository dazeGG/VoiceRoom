import type { Meta, StoryObj } from '@storybook/vue3-vite';
import StoryIcon from '../../../.storybook/StoryIcon.vue';
import ControlGroup from './ControlGroup.vue';
import Button from '../Button/Button.vue';
import IconButton from '../IconButton/IconButton.vue';

const meta = {
  title: 'Components/Structure/ControlGroup',
  component: ControlGroup,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'A labelled track for adjacent controls that keep their own interaction semantics.',
          '',
          '- Set `label` to name the group and place the controls in the default slot.',
          '- Use `variant="attached"` for same-size buttons with one shared outline and no spacing between them.',
          '- Use it to group related controls such as an action and its menu trigger. Use SegmentControl for a single choice among options.'
        ].join('\n')
      }
    }
  },
  args: { label: 'Разделы комнаты' },
  render: (args) => ({
    components: { ControlGroup },
    setup: () => ({ args }),
    template: '<ControlGroup v-bind="args"><span>Чат</span><span>Участники</span></ControlGroup>'
  })
} satisfies Meta<typeof ControlGroup>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Default: Story = {};

export const Attached: Story = {
  args: { label: 'Аватар профиля', variant: 'attached' },
  render: (args) => ({
    components: { Button, ControlGroup, IconButton, StoryIcon },
    setup: () => ({ args }),
    template: `
      <ControlGroup v-bind="args">
        <Button size="sm" variant="plain">Изменить аватар</Button>
        <IconButton :size="32" variant="danger-solid" label="Удалить аватар"><StoryIcon name="trash-2" /></IconButton>
      </ControlGroup>`
  })
};
