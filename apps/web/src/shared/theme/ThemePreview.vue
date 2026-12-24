<script setup lang="ts">
// A decorative picture of a room in a theme's colours, for theme cards and the
// before/after comparison. The variables live on its root only.
import { Headphones, Mic, PhoneOff, ScreenShare, ArrowUp, VideoOff } from '@lucide/vue';
import { getAvatarColor, type AvatarColorKey } from '@voiceroom/ui-kit/avatar-colors';
import { MascotIcon } from '@voiceroom/ui-kit/components';
import { themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { computed } from 'vue';
import { t } from '@/shared/i18n';

const props = defineProps<{
  seed: ThemeSeed;
  /** `compact` is a narrow room: no side panel, the chat under the stage. */
  size: 'card' | 'large' | 'compact';
  /** The class of an unchanged standard theme: its own tokens paint the picture instead of the seed. */
  themeClass?: string | undefined;
}>();

const style = computed(() => ({
  ...(props.themeClass ? {} : themeVariables(props.seed)),
  '--theme-preview-radius': String(props.seed.radius / 10)
}));

function person(name: string, color: AvatarColorKey) {
  const { background, foreground } = getAvatarColor(color);
  return {
    name,
    initial: name.slice(0, 1),
    style: { '--preview-pastel': background, '--preview-pastel-ink': foreground }
  };
}

const people = computed(() => {
  const max = person(t('Макс'), 'cyan');
  const alina = person(t('Алина'), 'violet');
  const sasha = person(t('Саша'), 'green');
  const tiles = {
    card: () => [max, alina],
    large: () => [max, alina, sasha, person(t('Вы'), 'amber')],
    compact: () => [alina, max, sasha]
  };
  return {
    tiles: tiles[props.size](),
    speaking: max.name,
    friends: [
      { ...sasha, status: t('В комнате') },
      { ...person(t('Аня'), 'orchid'), status: t('Не беспокоить') },
      { ...person(t('Лена'), 'amber'), status: t('Была вчера') }
    ],
    messages: [
      { ...max, time: '17:28', text: t('Кто сегодня играет?') },
      { ...alina, time: '17:29', text: t('Я, через пять минут') },
      { ...sasha, time: '17:31', text: t('Жду вас в лобби') }
    ].slice(0, props.size === 'compact' ? 1 : 3)
  };
});

const dock = [
  { icon: Mic, tone: 'on' },
  { icon: Headphones, tone: 'on' },
  { icon: VideoOff, tone: 'off' },
  { icon: ScreenShare, tone: 'neutral' },
  { icon: PhoneOff, tone: 'leave' }
] as const;
</script>

<template>
  <div
    :class="['theme-preview', `theme-preview--${size}`, themeClass && ['theme--graphite-volt', themeClass]]"
    :style="style"
    aria-hidden="true"
  >
    <div class="theme-preview__scene">
      <div v-if="size !== 'compact'" class="theme-preview__side">
        <span class="theme-preview__brand">
          <MascotIcon variant="still" />
          <span v-if="size === 'large'">VoiceRoom</span>
          <span v-else class="theme-preview__bar"></span>
        </span>
        <span
          v-for="(friend, index) in people.friends"
          :key="friend.name"
          class="theme-preview__friend"
          :class="{ 'theme-preview__friend--active': index === 0 }"
          :style="friend.style"
        >
          <span class="theme-preview__avatar">{{ size === 'large' ? friend.initial : '' }}</span>
          <span v-if="size === 'large'" class="theme-preview__who">
            <span>{{ friend.name }}</span>
            <span class="theme-preview__status" :class="{ 'theme-preview__status--online': index === 0 }">{{
              friend.status
            }}</span>
          </span>
          <span v-else class="theme-preview__bar"></span>
        </span>
      </div>
      <div class="theme-preview__main">
        <div class="theme-preview__head">
          <span v-if="size === 'compact'" class="theme-preview__room">{{ t('Комната Саши').slice(0, 1) }}</span>
          <span v-if="size !== 'card'" class="theme-preview__title">{{ t('Комната Саши') }}</span>
          <span v-else class="theme-preview__bar"></span>
          <span class="theme-preview__online"></span>
          <span v-if="size !== 'card'" class="theme-preview__time">2:08</span>
        </div>
        <div class="theme-preview__tiles">
          <span
            v-for="(tile, index) in people.tiles"
            :key="index"
            class="theme-preview__tile"
            :class="{ 'theme-preview__tile--speaking': tile.name === people.speaking }"
            :style="tile.style"
          >
            <span class="theme-preview__avatar">{{ size === 'card' ? '' : tile.initial }}</span>
            <span v-if="size !== 'card'" class="theme-preview__name">{{ tile.name }}</span>
          </span>
        </div>
        <div class="theme-preview__dock">
          <span
            v-for="(control, index) in dock"
            :key="index"
            class="theme-preview__control"
            :class="`theme-preview__control--${control.tone}`"
          >
            <component :is="control.icon" />
          </span>
        </div>
      </div>
      <div v-if="size !== 'card'" class="theme-preview__chat">
        <div v-if="size === 'large'" class="theme-preview__head theme-preview__title">{{ t('Чат') }}</div>
        <div class="theme-preview__messages">
          <div
            v-for="message in people.messages"
            :key="message.time"
            class="theme-preview__message"
            :style="message.style"
          >
            <span class="theme-preview__avatar">{{ message.initial }}</span>
            <span class="theme-preview__who">
              <span
                ><strong>{{ message.name }}</strong> <span class="theme-preview__status">{{ message.time }}</span></span
              >
              <span>{{ message.text }}</span>
            </span>
          </div>
        </div>
        <div class="theme-preview__composer">
          <span>{{ t('Сейчас зайду') }}</span>
          <span class="theme-preview__send"><ArrowUp /></span>
        </div>
      </div>
    </div>
  </div>
</template>
