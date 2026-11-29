<script setup lang="ts">
import { Check } from '@lucide/vue';
import { Button, Field, TextField } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';

const name = defineModel<string>({ required: true });
defineProps<{ canSave: boolean; saving: boolean }>();
const emit = defineEmits<{ save: [] }>();
</script>

<template>
  <form @submit.prevent="canSave && emit('save')">
    <Field :label="t('Имя')">
      <TextField v-model="name" maxlength="40" autocomplete="nickname" size="lg" :readonly="saving">
        <template #action>
          <Button
            size="lg"
            variant="primary"
            type="submit"
            :aria-label="t('Сохранить')"
            :disabled="!canSave"
            :busy="saving"
          >
            <Check aria-hidden="true" />
          </Button>
        </template>
      </TextField>
    </Field>
  </form>
</template>
