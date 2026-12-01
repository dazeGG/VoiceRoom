<script setup lang="ts">
import { MessageSquare, X } from '@lucide/vue';
import { isOfficialAccount, OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { Button, Card, IconButton } from '@voiceroom/ui-kit/components';
import { computed, ref } from 'vue';
import { hideFeedbackCard } from '@/api/auth';
import { t } from '@/shared/i18n';
import { createLogger, errorContext } from '@/shared/log';
import { useLobby } from '../../model/lobby-context';

// The card that invites the account to write to the developer. It leaves for good once the chat
// with VoiceRoom exists (it appears after the first message) or the account hides it; after that
// «Написать разработчику» stays in the settings.
const { userId, hidden } = defineProps<{ userId: string; hidden: boolean; compact?: boolean }>();
const lobby = useLobby();
const log = createLogger('feedback-card');
const hiddenNow = ref(false);
const shown = computed(
  () =>
    !isOfficialAccount({ id: userId }) &&
    !hidden &&
    !hiddenNow.value &&
    !lobby.conversations.some((conversation) => isOfficialAccount(conversation.peer))
);

function openSupport(): void {
  void lobby.openDm(OFFICIAL_ACCOUNT_ID);
}

function hide(): void {
  hiddenNow.value = true;
  void hideFeedbackCard().catch((error: unknown) => log.warn('feedback card was not hidden', errorContext(error)));
}
</script>

<template>
  <template v-if="shown">
    <IconButton v-if="compact" :label="t('Написать разработчику')" :size="40" variant="soft" @click="openSupport">
      <MessageSquare aria-hidden="true" />
    </IconButton>
    <Card v-else as="section" class="sidebar__support" variant="dashed" :aria-label="t('Как вам VoiceRoom?')">
      <IconButton class="sidebar__support-hide" :label="t('Скрыть')" :size="24" @click="hide">
        <X aria-hidden="true" />
      </IconButton>
      <h3>{{ t('Как вам VoiceRoom?') }}</h3>
      <p>{{ t('Я делаю его один и читаю каждое сообщение. Напишите, что улучшить или чего не хватает.') }}</p>
      <Button variant="highlight" size="sm" wrap layout="start" @click="openSupport">
        <template #icon><MessageSquare aria-hidden="true" /></template>
        {{ t('Написать разработчику') }}
      </Button>
    </Card>
  </template>
</template>
