<script setup lang="ts">
// What the in-game overlay will look like with the current settings: the user's own name and
// picture and two invented people on a dark and a light frame. It draws only what it is given,
// never a running call.
import { Avatar } from '@voiceroom/ui-kit/components';
import { Eye, HeadphoneOff, MicOff } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import type { OverlayAvatarSize, OverlayNameMode, OverlayParticipants } from '@/platform/desktop-overlay';
import type { OverlayPreviewPerson } from './types';

const props = defineProps<{
  me: OverlayPreviewPerson;
  avatarSize: OverlayAvatarSize;
  participants: OverlayParticipants;
  nameMode: OverlayNameMode;
  /** Darkness of the plate under a name, in percent. */
  nameBackground: number;
  showViewers: boolean;
}>();

interface PreviewRow {
  key: string;
  name: string;
  avatarUrl: string | null;
  colorKey: string;
  speaking: boolean;
  streaming: boolean;
  watching: boolean;
  muted: boolean;
}

const AVATAR_SIZES: Record<OverlayAvatarSize, 28 | 36 | 48> = { small: 28, medium: 36, large: 48 };

// The two other people are made up, with neutral names, so no real call shows here.
const rows = computed<PreviewRow[]>(() => {
  const all: PreviewRow[] = [
    {
      key: 'me',
      name: props.me.name,
      avatarUrl: props.me.avatarUrl,
      colorKey: props.me.avatarColorKey,
      speaking: false,
      streaming: true,
      watching: false,
      muted: false
    },
    {
      key: 'alex',
      name: 'Alex',
      avatarUrl: null,
      colorKey: 'sky',
      speaking: true,
      streaming: false,
      watching: true,
      muted: false
    },
    {
      key: 'maya',
      name: 'Maya',
      avatarUrl: null,
      colorKey: 'coral',
      speaking: false,
      streaming: false,
      watching: false,
      muted: true
    }
  ];
  return props.participants === 'speaking' ? all.filter((row) => row.speaking) : all;
});

const size = computed(() => AVATAR_SIZES[props.avatarSize]);

function nameShown(row: PreviewRow): boolean {
  return props.nameMode === 'always' || (props.nameMode === 'speaking' && row.speaking);
}
</script>

<template>
  <figure class="overlay-preview" :aria-label="t('Предпросмотр оверлея')">
    <div class="overlay-preview__frames" :style="{ '--overlay-plate': nameBackground }">
      <div
        v-for="frame in ['dark', 'light'] as const"
        :key="frame"
        class="overlay-preview__frame"
        :class="`overlay-preview__frame--${frame}`"
        :aria-hidden="frame === 'light' ? 'true' : undefined"
      >
        <ul class="overlay-preview__list">
          <li v-for="row in rows" :key="row.key" class="overlay-preview__row">
            <Avatar
              :name="row.name"
              :src="row.avatarUrl"
              :color-key="row.colorKey"
              :size="size"
              :speaking="row.speaking"
            />
            <span v-if="nameShown(row)" class="overlay-preview__name" :class="`overlay-preview__name--${avatarSize}`">{{
              row.name
            }}</span>
            <span class="overlay-preview__marks">
              <span v-if="row.streaming" class="overlay-preview__live">{{ t('Стрим') }}</span>
              <span v-if="row.watching && showViewers" class="overlay-preview__eye">
                <Eye role="img" :aria-label="t('Смотрит ваш стрим')" :size="15" />
              </span>
              <template v-if="row.muted">
                <MicOff class="overlay-preview__muted" role="img" :aria-label="t('Микрофон выключен')" :size="20" />
                <HeadphoneOff class="overlay-preview__muted" role="img" :aria-label="t('Звук выключен')" :size="20" />
              </template>
            </span>
          </li>
        </ul>
      </div>
    </div>
    <figcaption class="overlay-preview__caption">
      {{ t('Ваш ник и аватарка настоящие, остальные для примера') }}
    </figcaption>
  </figure>
</template>
