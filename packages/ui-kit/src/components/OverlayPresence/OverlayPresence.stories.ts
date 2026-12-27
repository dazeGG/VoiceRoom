import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { shallowRef } from 'vue';
import AlertDialog from '../AlertDialog/AlertDialog.vue';
import Button from '../Button/Button.vue';
import OverlayPresence from './OverlayPresence';

const meta = {
  title: 'Components/Overlays/OverlayPresence',
  component: OverlayPresence,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Use instead of `v-if` around a window, so it animates out.',
          '',
          '- `show` renders the slot. When it turns false the last content stays, not evaluated again, until the exit has finished.',
          '- The Dialog, AlertDialog and ContextMenu inside close at once: focus returns and the panel is inert.',
          '- Every opening is a new instance. With nothing to animate the content goes immediately.',
          '- Keep `v-if` where removal must be immediate, such as sign-out.'
        ].join('\n')
      }
    }
  },
  args: { show: false }
} satisfies Meta<typeof OverlayPresence>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => ({
    components: { AlertDialog, Button, OverlayPresence },
    setup() {
      const subject = shallowRef<{ name: string }>();
      return { subject };
    },
    template: `
      <Button @click="subject = { name: 'Алиса' }">Заблокировать</Button>
      <OverlayPresence :show="Boolean(subject)">
        <AlertDialog
          v-if="subject"
          open
          :title="'Заблокировать ' + subject.name + '?'"
          description="Этот человек не сможет вам писать."
          confirm-label="Заблокировать"
          tone="danger"
          @cancel="subject = undefined"
          @confirm="subject = undefined"
        />
      </OverlayPresence>
    `
  })
};
