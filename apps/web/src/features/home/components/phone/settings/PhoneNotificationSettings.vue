<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import type { OwnedRoom } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import { t } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { readSettingsSupport } from '@/features/home/model/settings-support';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import NotificationSettings from '../../settings/NotificationSettings.vue';
import PhoneSubScreen from '../PhoneSubScreen.vue';

defineProps<{ users: PublicUser[]; rooms: OwnedRoom[] }>();
const emit = defineEmits<{ back: []; toast: [message: string, options?: ToastOptions] }>();
const support = readSettingsSupport();
const { syncNotificationPermission } = useNotificationPreferencesStore();

onMounted(() => {
  syncNotificationPermission();
  document.addEventListener('visibilitychange', syncNotificationPermission);
});
onBeforeUnmount(() => document.removeEventListener('visibilitychange', syncNotificationPermission));
</script>

<template>
  <PhoneSubScreen :title="t('Уведомления')" @back="emit('back')">
    <NotificationSettings
      phone
      :support="support"
      :users="users"
      :rooms="rooms"
      @toast="(...args) => emit('toast', ...args)"
    />
  </PhoneSubScreen>
</template>
