<script setup lang="ts">
import SettingsDialog from './SettingsDialog.vue';
import { useToastsStore } from '../../model/toasts.store';

const emit = defineEmits<{ close: [] }>();
const { pushToast } = useToastsStore();
</script>

<template>
  <SettingsDialog
    guest
    :user="null"
    :notification-users="[]"
    :notification-rooms="[]"
    :logging-out="false"
    :security-highlight="null"
    @close="emit('close')"
    @toast="pushToast"
  />
</template>
