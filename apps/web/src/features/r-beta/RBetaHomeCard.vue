<script setup lang="ts">
// A month after the first «Не сейчас» the home screen offers the test once more,
// quietly, instead of the window. Closing the card is the second and last no.
import { Button, Card, IconButton, Tag } from '@voiceroom/ui-kit/components';
import { X } from '@lucide/vue';
import { onMounted, useId } from 'vue';
import { t } from '@/shared/i18n';
import RBetaMascot from './RBetaMascot.vue';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();
const titleId = useId();

onMounted(() => void store.loadCard());
</script>

<template>
  <Card v-if="store.card" as="section" variant="beta" class="r-card" :aria-labelledby="titleId">
    <IconButton class="r-card__close" :label="t('Скрыть')" :size="32" @click="store.dismissCard">
      <X aria-hidden="true" />
    </IconButton>
    <RBetaMascot />
    <div class="r-card__text">
      <Tag variant="beta">{{ t('Закрытый тест') }}</Tag>
      <h2 :id="titleId">{{ t('Ищем первых тестеров VoiceRoom R') }}</h2>
      <p>
        {{
          store.desktopApp
            ? t('Тот же VoiceRoom, переписанный на Rust: в 4 раза меньше памяти и в 2 раза меньше процессора в звонке.')
            : t('Это приложение для Windows: стримы до 2K, кино вместе без эха и оверлей в играх.')
        }}
      </p>
    </div>
    <Button class="r-card__main" variant="beta" @click="store.openForm('card')">{{ t('Хочу в тест') }}</Button>
  </Card>
</template>
