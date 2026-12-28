import type { Meta, StoryObj } from '@storybook/vue3-vite';
import StoryIcon from '../../../.storybook/StoryIcon.vue';

import Button from './Button.vue';

const meta = {
  title: 'Components/Actions/Button',
  component: Button,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component: [
          'Own `<button>` for an action, with one `primary` per screen.',
          '',
          '- Use sizes sm 32, md 40, lg 44 and xl 48.',
          '- Use `primary` once per screen, for the main action.',
          '- Use `ghost` for an ordinary action.',
          '- Use `outline` for a second path next to primary.',
          '- Use `dashed` for an optional preview, paired with `pill` for an avatar action.',
          '- Use `plain` for a tertiary action with no background.',
          '- Use `beta` only for the main action of an invitation to VoiceRoom R, on its own surface.',
          '- Use `soft` for a positive action that is not the main one («Добавить в друзья» (Add as friend)).',
          '- Use `highlight` for a secondary action with accent text and icon, a tinted fill and an animated border.',
          '- Use `gradient` for a prominent action with a supporting note, such as the developer feedback shortcut.',
          '- Use `danger` to confirm something irreversible, in an AlertDialog.',
          '- Use `danger-ghost` for that same destructive action in lists.',
          '- Use `sm` in headers, cards and toasts.',
          '- Use `xxs` only for a short monospace value inside a card, such as the playback speed «1,5×».',
          '- Use `md` as the default.',
          '- Use `lg` in dialogs, next to `lg` fields.',
          '- Use `xl` only for a call to action on the landing page and the start screen.',
          '- `layout="tile"` with `dashed` is the «add» card in a grid of cards: icon above the label, the height of the row.',
          '- `hint` puts a quiet note at the end of a row-like button, such as «Вы покинете «123»» on a call button; it shortens with an ellipsis before the label does.',
          '- During a request set `aria-busy="true"`, replace the icon with a spinner, keep the label in the present tense, and make the button unavailable.'
        ].join('\n')
      }
    }
  },
  args: { variant: 'primary', size: 'md', disabled: false, busy: false, type: 'button' },
  argTypes: {
    variant: {
      control: 'select',
      options: [
        'primary',
        'ghost',
        'outline',
        'dashed',
        'plain',
        'soft',
        'beta',
        'highlight',
        'gradient',
        'danger',
        'danger-ghost'
      ]
    },
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg', 'xl'] }
  },
  render: (args) => ({
    components: { Button },
    setup: () => ({ args }),
    template: '<Button v-bind="args">Создать комнату</Button>'
  })
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Ghost: Story = { args: { variant: 'ghost' } };
export const ExtraSmall: Story = { args: { size: 'xs' } };
export const Outline: Story = { args: { variant: 'outline' } };
export const Dashed: Story = {
  args: { variant: 'dashed', size: 'xs', pill: true },
  render: (args) => ({
    components: { Button },
    setup: () => ({ args }),
    template: '<Button v-bind="args">Примерить шапку</Button>'
  })
};
export const Plain: Story = { args: { variant: 'plain' } };
export const Tile: Story = {
  args: { variant: 'dashed', layout: 'tile' },
  render: (args) => ({
    components: { Button, StoryIcon },
    setup: () => ({ args }),
    template:
      '<div style="display: grid; width: 200px; height: 140px"><Button v-bind="args"><template #icon><StoryIcon name="plus" /></template>Добавить</Button></div>'
  })
};
export const Soft: Story = { args: { variant: 'soft' } };
export const Highlight: Story = {
  args: { variant: 'highlight', size: 'sm', wrap: true, layout: 'start' },
  render: (args) => ({
    components: { Button, StoryIcon },
    setup: () => ({ args }),
    template:
      '<Button v-bind="args"><template #icon><StoryIcon name="message-square" /></template>Написать разработчику</Button>'
  })
};
export const Gradient: Story = {
  args: { variant: 'gradient', size: 'lg', hint: 'Question, idea, or bug' },
  render: (args) => ({
    components: { Button, StoryIcon },
    setup: () => ({ args }),
    template:
      '<Button v-bind="args"><template #icon><StoryIcon name="message-square" /></template>Message the developer</Button>'
  })
};
export const Danger: Story = { args: { variant: 'danger' } };
export const DangerGhost: Story = { args: { variant: 'danger-ghost' } };
export const Small: Story = { args: { size: 'sm' } };
export const Medium: Story = { args: { size: 'md' } };
export const Large: Story = { args: { size: 'lg' } };
export const ExtraLarge: Story = { args: { size: 'xl' } };
export const Disabled: Story = { args: { disabled: true } };
export const Busy: Story = {
  args: { busy: true },
  render: (args) => ({
    components: { Button },
    setup: () => ({ args }),
    template: '<Button v-bind="args">Создаём…</Button>'
  })
};
export const WithIcon: Story = {
  render: (args) => ({
    components: { Button, StoryIcon },
    setup: () => ({ args }),
    template: '<Button v-bind="args"><template #icon><StoryIcon name="plus" /></template>Создать комнату</Button>'
  })
};
export const Join: Story = {
  render: (args) => ({
    components: { Button },
    setup: () => ({ args }),
    template: '<Button v-bind="args">Войти</Button>'
  })
};

export const Inline: Story = { args: { variant: 'plain', size: 'inline' } };
export const Link: Story = { args: { variant: 'plain', href: '#rooms' } };
export const WithHint: Story = { args: { variant: 'ghost', layout: 'start', fill: true, hint: 'Вы покинете «123»' } };
export const Scrim: Story = { args: { scrim: true, pill: true } };
export const Wrapping: Story = { args: { wrap: true, layout: 'spaced', fill: true } };
export const Value: Story = {
  args: { variant: 'ghost', size: 'xxs' },
  render: (args) => ({
    components: { Button },
    setup: () => ({ args }),
    template: '<Button v-bind="args" aria-label="Скорость 1,5×">1,5×</Button>'
  })
};
export const Beta: Story = { args: { variant: 'beta', size: 'xl', default: 'Скачать VoiceRoom R' } };
