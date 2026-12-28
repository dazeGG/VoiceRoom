import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref, useId } from 'vue';
import Button from '../Button/Button.vue';
import Field from '../Field/Field.vue';
import TextField from '../TextField/TextField.vue';
import Dialog from './Dialog.vue';
import { useDialogOverlayTarget } from './dialog-overlay-target';

const meta = {
  title: 'Components/Overlays/Dialog',
  component: Dialog,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'A Reka dialog for a standard window, a raised media viewer or a panel.',
          '',
          '- Set `locked` on a dialog that user CSS must not restyle (settings, sign-in, passwords, account deletion): it adds `data-vr-locked`, and dialogs opened from inside it inherit the mark.',
          '- Use widths sm 400, md 520 and lg 720, with radius 20.',
          '- In the header, put the title, an optional description, and an IconButton 32 «Закрыть» (Close) on the right.',
          '- Lay the body out as a column with a gap of 16 and padding of 20 and 24.',
          '- Pin the footer to the right, with the secondary button to the left of the primary.',
          '- By default, Escape and a backdrop click dismiss the modal and return focus to the trigger.',
          '- For a large window such as settings, use xl (940) or xxl (1080) with `trim="flush"` and a NavList on the left: the header gets even padding over a divider and the body drops its padding. On a phone, make the window fill the screen.',
          '- `trim="spotlight"` with `tone="beta"` is the VoiceRoom R announcement: the title is only read, the cross floats and the body draws its own heading.',
          '- `outsideClose: false` keeps a press beside the card from closing it. `closeHoldMs` with `closeDisabled` draws a ring running out around the cross.',
          '- Use `layout="media"` for an attachment viewer that must sit above other dialogs.',
          '- Use `layout="panel"` to place a modal at the bottom. Set `:modal="false"` to keep the panel inline in the page flow.'
        ].join('\n')
      }
    }
  },
  args: {
    open: false,
    title: 'Создать комнату',
    size: 'md',
    onClose: () => {}
  },
  render: (args) => ({
    components: { Button, Dialog, Field, TextField },
    setup() {
      const open = ref(false);
      const name = ref('');
      const formId = useId();
      const nameId = useId();
      function close(): void {
        open.value = false;
      }
      return { args, open, name, formId, nameId, close };
    },
    template: `
      <Button @click="open = true">{{ args.title }}</Button>
      <Dialog v-bind="args" :open="open" :on-close="close" :initial-focus="'#' + nameId">
        <form :id="formId" @submit.prevent="close">
          <Field :id="nameId" label="Название">
            <TextField v-model="name" size="lg" required placeholder="Пятничные игры" />
          </Field>
        </form>
        <template #footer>
          <Button size="lg" @click="close">Отмена</Button>
          <Button variant="primary" size="lg" type="submit" :form="formId">Создать комнату</Button>
        </template>
      </Dialog>
    `
  })
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Small: Story = { args: { size: 'sm' } };
export const Medium: Story = { args: { description: 'Пригласите друзей в голосовую комнату.' } };
export const Large: Story = { args: { size: 'lg' } };
export const ExtraWide: Story = { args: { size: 'xl', title: 'Настройки комнаты' } };
export const Flush: Story = { args: { size: 'xxl', trim: 'flush', title: 'Настройки' } };
export const WithoutCloseButton: Story = { args: { closable: false } };

export const FullScreen: Story = { args: { size: 'full', layer: 'raised' } };
export const Bare: Story = { args: { trim: 'bare', closable: false, layer: 'nested' } };

export const BottomPanel: Story = {
  args: { layout: 'panel', closeLabel: 'Закрыть панель' }
};

export const InlinePanel: Story = {
  args: { layout: 'panel', modal: false, closeLabel: 'Закрыть панель' }
};

export const WithActionableNotice: Story = {
  render: (args) => ({
    components: { Button, Dialog },
    setup: () => ({ args, open: ref(false), notice: ref(false), target: useDialogOverlayTarget() }),
    template: `
      <Button @click="open = true">Open settings</Button>
      <Dialog v-bind="args" :open="open" title="Settings" :on-close="() => (open = false)">
        <Button @click="notice = true">Show incoming notice</Button>
      </Dialog>
      <Teleport v-if="notice && target" :to="target">
        <Button @click="notice = false">Dismiss incoming notice</Button>
      </Teleport>
    `
  })
};

export const MediaOverDialog: Story = {
  args: { title: 'Просмотр вложения', layout: 'media', trim: 'bare', closable: false },
  render: (args) => ({
    components: { Button, Dialog },
    setup: () => ({ args, open: ref(false), viewing: ref(false) }),
    template: `
      <Button @click="open = true">Открыть вложения</Button>
      <Dialog :open="open" title="Вложения" layer="auth" :on-close="() => (open = false)">
        <Button @click="viewing = true">Посмотреть изображение</Button>
        <Dialog v-slot="{ close }" v-bind="args" :open="viewing" :on-close="() => (viewing = false)">
          <Button @click="close">Закрыть просмотр</Button>
        </Dialog>
      </Dialog>
    `
  })
};

export const Announcement: Story = {
  args: {
    title: 'VoiceRoom R',
    trim: 'spotlight',
    tone: 'beta',
    outsideClose: false,
    closeDisabled: true,
    closeHoldMs: 3000,
    closeLabel: 'Закрыть, станет доступно через несколько секунд'
  }
};
