<script setup lang="ts">
import { Callout, MascotIcon } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { useMidnightBanner } from '../use-midnight-banner';

const { visible, hide } = useMidnightBanner();
</script>

<template>
  <div v-if="visible" class="room-page__midnight">
    <Callout
      layout="banner"
      role="status"
      dismissible
      :title="t('С Новым годом')"
      :text="t('Хорошо, что встречаете его вместе.')"
      @dismiss="hide"
    >
      <template #icon><MascotIcon :size="40" variant="still" festive /></template>
    </Callout>
  </div>
</template>
