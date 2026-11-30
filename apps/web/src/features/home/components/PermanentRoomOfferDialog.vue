<script setup lang="ts">
// Offered to a guest who comes back for another temporary room: what a
// permanent room gives, then the choice. Every point is something an account
// room does today.
import { House, Link, UserRoundCheck } from '@lucide/vue';
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { t } from '@/shared/i18n';

defineProps<{ open: boolean }>();

const emit = defineEmits<{ register: []; continue: []; close: [] }>();

const POINTS = [
  {
    icon: Link,
    get title() {
      return t('Одна ссылка навсегда');
    },
    get text() {
      return t('Отправьте её друзьям один раз.');
    }
  },
  {
    icon: UserRoundCheck,
    get title() {
      return t('Друзьям не нужен аккаунт');
    },
    get text() {
      return t('Они заходят по ссылке без регистрации.');
    }
  },
  {
    icon: House,
    get title() {
      return t('Комната остаётся');
    },
    get text() {
      return t('Она не удаляется, когда все выходят.');
    }
  }
];
</script>

<template>
  <Dialog
    :open="open"
    :title="t('Снова нужна комната?')"
    :description="t('Гостевая комната пропадает, когда все выходят. С аккаунтом можно сделать постоянную.')"
    :on-close="() => emit('close')"
    size="sm"
    initial-focus=".permanent-room-offer__register"
  >
    <ul class="permanent-room-offer" :aria-label="t('Что даёт постоянная комната')">
      <li v-for="point in POINTS" :key="point.title" class="permanent-room-offer__point">
        <span class="permanent-room-offer__icon"
          ><component :is="point.icon" v-bind="iconMd" aria-hidden="true"
        /></span>
        <span class="permanent-room-offer__copy">
          <span class="permanent-room-offer__title">{{ point.title }}</span>
          <span class="permanent-room-offer__text">{{ point.text }}</span>
        </span>
      </li>
    </ul>
    <template #footer>
      <Button size="lg" type="button" @click="emit('continue')">{{ t('Продолжить без аккаунта') }}</Button>
      <Button
        class="permanent-room-offer__register"
        variant="primary"
        size="lg"
        type="button"
        @click="emit('register')"
      >
        {{ t('Создать аккаунт') }}
      </Button>
    </template>
  </Dialog>
</template>
