<script setup lang="ts">
import { Clock12, PartyPopper, Snowflake } from '@lucide/vue';
import { Avatar, Button, Dialog, Garland, Snowfall } from '@voiceroom/ui-kit/components';
import type { AuthUser } from '@/api/auth';
import { t } from '@/shared/i18n';
import { seasonNow } from '@/shared/season/clock';
import { msUntilNewYear } from '@/shared/season/midnight';
import { displayNameOf } from '@/shared/utils/display-name';

// The one announcement of the New Year event. The scene is the reader's own avatar in every hat.
defineProps<{ open: boolean; user: AuthUser }>();
const emit = defineEmits<{ close: []; chooseHat: [] }>();

const scene = [
  { hat: 'antlers', size: 40 },
  { hat: 'knit', size: 48 },
  { hat: 'santa', size: 80 },
  { hat: 'party', size: 48 },
  { hat: 'midnight', size: 40 }
] as const;

// The dialog may first open after the holiday night, when the greeting is already over.
const midnightAhead = msUntilNewYear(seasonNow()) > 0;
</script>

<template>
  <Dialog
    :open="open"
    :title="t('Новый 2027 год в VoiceRoom')"
    :description="t('Праздник идёт до 14 января.')"
    size="sm"
    :on-close="() => emit('close')"
  >
    <div
      class="new-year-announcement__scene"
      role="img"
      :aria-label="
        t('Ваша аватарка в пяти новогодних шапках: рожки с гирляндой, вязаная, красная, «Компания» и «Новогодняя ночь»')
      "
    >
      <Snowfall :count="24" />
      <Garland class="new-year-announcement__garland" twinkle />
      <div class="new-year-announcement__avatars">
        <Avatar
          v-for="{ hat, size } in scene"
          :key="hat"
          :name="displayNameOf(user)"
          :src="user.avatarUrl"
          :color-key="user.avatarColorKey"
          :background="user.avatarAccent || undefined"
          :hat="hat"
          :hat-motion="hat === 'santa' ? 'putOn' : undefined"
          :size="size"
        />
      </div>
    </div>
    <ul class="new-year-announcement__list">
      <li>
        <PartyPopper aria-hidden="true" />
        <div>
          <h3>{{ t('Шапка на аватарке') }}</h3>
          <p>{{ t('Две можно надеть сразу, ещё три откроются за голосовые звонки.') }}</p>
        </div>
      </li>
      <li>
        <Snowflake aria-hidden="true" />
        <div>
          <h3>{{ t('Гирлянда и снег') }}</h3>
          <p>{{ t('Если мешают, выключите их во «Внешнем виде».') }}</p>
        </div>
      </li>
      <li v-if="midnightAhead">
        <Clock12 aria-hidden="true" />
        <div>
          <h3>{{ t('Полночь вместе') }}</h3>
          <p>{{ t('Кто встретит 00:00 в голосовой комнате, увидит поздравление.') }}</p>
        </div>
      </li>
    </ul>
    <template #footer>
      <Button @click="emit('close')">{{ t('Понятно') }}</Button>
      <Button variant="primary" @click="emit('chooseHat')">{{ t('Выбрать шапку') }}</Button>
    </template>
  </Dialog>
</template>
