<script setup lang="ts">
import { ref, useId } from 'vue';
import { Button, Callout, Dialog, Field, TextField } from '@voiceroom/ui-kit/components';
import { PROMO_CODE_MAX_LENGTH } from '@voiceroom/shared/contracts/promo';
import { ApiError } from '@/api/client';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { t } from '@/shared/i18n';

const emit = defineEmits<{ close: [] }>();
const formId = useId();
const myHats = useMyHatsStore();
const code = ref('');
const busy = ref(false);
const success = ref(false);
const error = ref('');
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
  <Dialog
    locked
    open
    size="sm"
    layer="nested"
    :title="t('Промокод')"
    initial-focus="input"
    :close-disabled="busy"
    :on-close="() => emit('close')"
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
