<script setup lang="ts">
import { t } from '@/shared/i18n';
import PrivacySettings from '../../settings/PrivacySettings.vue';
import PhoneSubScreen from '../PhoneSubScreen.vue';

const emit = defineEmits<{ back: []; toast: [message: string] }>();
</script>

<template>
  <PhoneSubScreen :title="t('Конфиденциальность')" @back="emit('back')">
    <PrivacySettings phone />
  </PhoneSubScreen>
</template>
