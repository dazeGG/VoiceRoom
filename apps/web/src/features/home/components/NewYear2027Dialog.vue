<script setup lang="ts">
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { NEW_YEAR_2027_ART } from '@/shared/season/new-year';

defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; chooseHat: [] }>();
</script>

<template>
  <Dialog
    :open="open"
    :title="t('Новый 2027 год в VoiceRoom')"
    :description="t('Шапки на аватарках, гирлянда и снег. Праздничное оформление можно выключить в «Внешнем виде».')"
    size="sm"
    :on-close="() => emit('close')"
  >
    <img
      class="new-year-announcement__art"
      :src="NEW_YEAR_2027_ART"
      :alt="
        t('Пять новогодних шапок на аватарках: красная, вязаная, «Компания», рожки с гирляндой и «Новогодняя ночь»')
      "
      width="816"
      height="612"
    />
    <template #footer>
      <Button variant="ghost" @click="emit('chooseHat')">{{ t('Выбрать шапку') }}</Button>
      <Button variant="primary" @click="emit('close')">{{ t('Понятно') }}</Button>
    </template>
  </Dialog>
</template>
