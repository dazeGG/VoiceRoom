<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { Button, Callout, Dialog, Field, Pressable, SettingRow, TextField } from '@voiceroom/ui-kit/components';
import { PROMO_CODE_MAX_LENGTH } from '@voiceroom/shared/contracts/promo';
import { ApiError } from '@/api/client';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { t } from '@/shared/i18n';

defineProps<{ label: string }>();

const TAP_COUNT = 10;
const TAP_WINDOW_MS = 3000;
const triggerId = useId();
const formId = useId();
const myHats = useMyHatsStore();
const open = ref(false);
const code = ref('');
const busy = ref(false);
const success = ref(false);
const error = ref('');
let taps = 0;
let firstTap = 0;

function resetOnOtherClick(event: MouseEvent): void {
  if (!event.composedPath().some((target) => target instanceof Element && target.id === triggerId)) taps = 0;
}

onMounted(() => window.addEventListener('click', resetOnOtherClick, true));
onBeforeUnmount(() => window.removeEventListener('click', resetOnOtherClick, true));

function tap(): void {
  const now = performance.now();
  if (taps === 0 || now - firstTap > TAP_WINDOW_MS) {
    firstTap = now;
    taps = 0;
  }
  taps += 1;
  if (taps !== TAP_COUNT) return;
  taps = 0;
  open.value = true;
}

function close(): void {
  open.value = false;
  code.value = '';
  success.value = false;
  error.value = '';
}

async function redeem(): Promise<void> {
  if (busy.value || success.value) return;
  busy.value = true;
  error.value = '';
  try {
    await myHats.redeemPromo(code.value);
    code.value = '';
    success.value = true;
  } catch (failure) {
    error.value = failure instanceof ApiError ? failure.message : t('Не удалось активировать промокод');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <SettingRow>
    <template #description>
      <Pressable :id="triggerId" display="inline" @click="tap">{{ label }}</Pressable>
    </template>
  </SettingRow>
  <Dialog
    v-if="open"
    open
    size="sm"
    :title="t('Промокод')"
    initial-focus="input"
    :close-disabled="busy"
    :on-close="close"
  >
    <form :id="formId" method="post" @submit.prevent="redeem">
      <Field :label="t('Код')">
        <TextField
          v-model="code"
          name="code"
          :maxlength="PROMO_CODE_MAX_LENGTH"
          :readonly="busy || success"
          autocomplete="off"
          autocapitalize="none"
          autocorrect="off"
          :spellcheck="false"
          required
          @update:model-value="error = ''"
        />
      </Field>
    </form>
    <div role="status">
      <Callout v-if="success" tone="accent" :text="t('Все шапки открыты')" />
      <Callout v-else-if="error" tone="danger" :text="error" />
    </div>
    <template #footer>
      <Button variant="primary" type="submit" :form="formId" :disabled="busy || success">{{
        t('Активировать')
      }}</Button>
    </template>
  </Dialog>
</template>
