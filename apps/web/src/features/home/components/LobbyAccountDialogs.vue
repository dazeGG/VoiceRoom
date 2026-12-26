<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import type { AuthUser, OwnedRoom } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import AppBenefitsModal from '@/shared/components/AppBenefitsModal.vue';
import type { AccountPrompts, SecurityHighlight } from '../model/use-account-prompts';
import type { ToastOptions } from '../model/toasts.store';
import { WHATS_NEW_SLIDES, type WhatsNewAction } from '../model/whats-new';
import LoginAlertDialog from './LoginAlertDialog.vue';
import NewYear2027Dialog from './NewYear2027Dialog.vue';
import PushPromptDialog from './PushPromptDialog.vue';
import SettingsModal from './SettingsModal.vue';
import WhatsNewDialog from './WhatsNewDialog.vue';

// Its own chunk, fetched on 1 January only.
const NewYearLobbyGreeting = defineAsyncComponent(() => import('./NewYearLobbyGreeting.vue'));

const props = defineProps<{
  prompts: AccountPrompts;
  user: AuthUser;
  notificationUsers: PublicUser[];
  notificationRooms: OwnedRoom[];
  loggingOut: boolean;
}>();

// The refs the dialogs write back through v-model and their open-change events.
const { settingsTab, loginAlertOpen, whatsNewOpen } = props.prompts;

const hatSection = useHatSectionStore();
const emit = defineEmits<{ toast: [message: string, options?: ToastOptions]; logout: []; writeDeveloper: [] }>();

onMounted(() => window.addEventListener('storage', props.prompts.syncNewYearSeen));
onUnmounted(() => window.removeEventListener('storage', props.prompts.syncNewYearSeen));

function openWhatsNew(action: WhatsNewAction): void {
  if (action === 'themes') props.prompts.openAppearanceSettings();
  else hatSection.request();
}

function chooseNewYearHat(): void {
  props.prompts.openSettings();
  hatSection.request();
  props.prompts.closeNewYear();
}
</script>

<template>
  <SettingsModal
    v-model:tab="settingsTab"
    :open="prompts.settingsOpen.value"
    :user="user"
    :notification-users="notificationUsers"
    :notification-rooms="notificationRooms"
    :logging-out="loggingOut"
    :security-highlight="prompts.securityHighlight.value"
    @close="prompts.closeSettings"
    @toast="(message, options) => emit('toast', message, options)"
    @logout="emit('logout')"
    @write-developer="emit('writeDeveloper')"
  />
  <NewYearLobbyGreeting v-if="prompts.greetingOpen.value" @close="prompts.closeGreeting" />
  <LoginAlertDialog
    :paused="prompts.greetingOpen.value"
    @secure-account="(target: SecurityHighlight) => prompts.openSecuritySettings(target)"
    @open-change="(open: boolean) => (loginAlertOpen = open)"
    @toast="(message, options) => emit('toast', message, options)"
  />
  <WhatsNewDialog
    v-if="WHATS_NEW_SLIDES"
    :slides="WHATS_NEW_SLIDES"
    :paused="prompts.loginAlertOpen.value || prompts.newYearOpen.value || prompts.greetingDue.value"
    @act="openWhatsNew"
    @open-change="(open: boolean) => (whatsNewOpen = open)"
  />
  <NewYear2027Dialog
    :open="prompts.newYearOpen.value"
    :user="user"
    @close="prompts.closeNewYear"
    @choose-hat="chooseNewYearHat"
  />
  <PushPromptDialog
    v-if="prompts.pushPrompt.value"
    :kind="prompts.pushPrompt.value"
    @close="prompts.closePushPrompt"
    @toast="(message, options) => emit('toast', message, options)"
  />
  <AppBenefitsModal :open="prompts.appPromptOpen.value" @close="prompts.closeAppPrompt" />
</template>
