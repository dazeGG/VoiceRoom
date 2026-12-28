<script setup lang="ts">
// «Заявка в тест»: what the person does here, what they would improve and, if
// they leave the switch on, their computer, sent as their own message.
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { Button, Dialog, Field, Switch, Textarea, Toggle } from '@voiceroom/ui-kit/components';
import { Clapperboard, Cpu, Mic, MonitorUp } from '@lucide/vue';
import { onMounted, reactive, ref, useId, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';
import { APP_HOME, dmPath } from '@/shared/app-home';
import { t } from '@/shared/i18n';
import { letter, USES, useLabel, WISH_MAX, type Use } from './r-beta';
import { useRBetaStore } from './r-beta.store';
import { describeComputer } from './r-computer';

const store = useRBetaStore();
const router = useRouter();
const usesId = useId();
const errorId = useId();
const computerId = useId();

const icons = { talk: Mic, stream: MonitorUp, watch: Clapperboard };
const chosen = reactive<Record<Use, boolean>>({ talk: false, stream: false, watch: false });
const missing = ref(false);
const computer = ref('');
const attach = ref(true);
const wish = ref('');
const chips = useTemplateRef<HTMLElement>('chips');

onMounted(async () => (computer.value = await describeComputer()));

// The lobby shows a chat where it is; from any other page the address leads there.
async function openChat(): Promise<void> {
  if (router.currentRoute.value.path !== APP_HOME) {
    await router.push(dmPath(OFFICIAL_ACCOUNT_ID));
    return;
  }
  const { useLobbyStore } = await import('@/features/home/model/lobby.store');
  await useLobbyStore().openDm(OFFICIAL_ACCOUNT_ID);
}

async function submit(): Promise<void> {
  const uses = USES.filter((use) => chosen[use]);
  if (!uses.length) {
    missing.value = true;
    chips.value?.querySelector('button')?.focus();
    return;
  }
  const text = letter({ uses, wish: wish.value, computer: attach.value ? computer.value : '' });
  if (await store.send(text)) await openChat();
}

function choose(use: Use, on: boolean): void {
  chosen[use] = on;
  missing.value = false;
}
</script>

<template>
  <Dialog
    :open="true"
    :title="t('Заявка в тест')"
    :description="t('Отправим её сообщением в чат с VoiceRoom, ответим там же')"
    initial-focus=".r-form"
    :outside-close="false"
    :on-close="store.closeForm"
  >
    <div class="r-form" tabindex="-1">
      <div
        class="r-form__field"
        role="group"
        :aria-labelledby="usesId"
        :aria-describedby="missing ? errorId : undefined"
      >
        <h3 :id="usesId">{{ t('Что вы делаете в VoiceRoom?') }}</h3>
        <div ref="chips" class="r-form__chips">
          <Toggle
            v-for="use in USES"
            :key="use"
            size="lg"
            tone="beta"
            :pressed="chosen[use]"
            @update:pressed="choose(use, $event)"
          >
            <component :is="icons[use]" aria-hidden="true" />{{ useLabel(use) }}
          </Toggle>
        </div>
        <p v-if="missing" :id="errorId" class="r-form__error" role="alert">{{ t('Выберите хотя бы одно') }}</p>
      </div>

      <div v-if="computer" class="r-form__field">
        <div class="r-form__switch">
          <h3 :id="computerId">{{ t('Приложить данные о компьютере') }}</h3>
          <Switch v-model="attach" tone="beta" v-bind="{ ariaLabel: t('Приложить данные о компьютере') }" />
        </div>
        <div class="r-form__computer" :class="{ 'r-form__computer--off': !attach }">
          <span class="r-chip r-chip--small" aria-hidden="true"><Cpu /></span>
          <p>{{ computer }}</p>
        </div>
        <p class="r-fine">{{ t('Так мы соберём в тесте разные компьютеры') }}</p>
      </div>

      <Field :label="t('Что хочется улучшить?')" :optional="t('можно пропустить')">
        <Textarea
          v-model="wish"
          :maxlength="WISH_MAX"
          :show-count="false"
          :placeholder="t('Например, стрим тормозит в тяжёлых играх')"
        />
      </Field>

      <div class="r-form__foot">
        <p v-if="store.error" class="r-form__error" role="alert">{{ store.error }}</p>
        <Button variant="beta" size="lg" :busy="store.sending" @click="submit">{{ t('Отправить заявку') }}</Button>
      </div>
    </div>
  </Dialog>
</template>
