<script setup lang="ts">
// The name on the settings profile card: the name with a pencil, and in its
// place, while editing, a field with the save checkmark. Escape puts the saved
// name back; leaving the field open keeps what was typed (another settings tab
// and back still shows it).
import { Check, Pencil } from '@lucide/vue';
import { AccountBadge, Button, Ellipsis, Field, IconButton, TextField } from '@voiceroom/ui-kit/components';
import { nextTick, ref, useTemplateRef } from 'vue';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { badgeOf } from '@/shared/badges';
import { t } from '@/shared/i18n';

const draft = defineModel<string>({ required: true });
const { name, dirty, canSave, saving, onSave } = defineProps<{
  /** The saved name, shown when not editing. */
  name: string;
  userId: string | null;
  /** The draft differs from the saved name: the field opens with it. */
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  /** Saves the draft; true when the name was saved. */
  onSave: () => Promise<boolean>;
}>();

const editing = ref(dirty);
const field = useTemplateRef<{ input: HTMLInputElement | null }>('field');
const pencil = useTemplateRef<{ control: HTMLElement | null }>('pencil');

async function edit(): Promise<void> {
  editing.value = true;
  await nextTick();
  field.value?.input?.focus();
  field.value?.input?.select();
}

async function close(): Promise<void> {
  editing.value = false;
  await nextTick();
  pencil.value?.control?.focus();
}

async function submit(): Promise<void> {
  if (saving) return;
  if (!canSave || (await onSave())) await close();
}

function cancel(): void {
  if (saving) return;
  draft.value = name;
  void close();
}
</script>

<template>
  <form v-if="editing" class="settings__name-editor" @submit.prevent="submit">
    <Field :label="t('Имя')" visually-hidden-label>
      <TextField
        ref="field"
        v-model="draft"
        maxlength="40"
        autocomplete="nickname"
        :readonly="saving"
        @keydown.escape.stop.prevent="cancel"
      >
        <template #action>
          <Button
            variant="primary"
            type="submit"
            :aria-label="t('Сохранить')"
            :disabled="userId === null && !canSave"
            :busy="saving"
          >
            <Check aria-hidden="true" />
          </Button>
        </template>
      </TextField>
    </Field>
  </form>
  <template v-else>
    <Ellipsis class="profile-card__name" :text="name" tag="span"><EmojiText :text="name" /></Ellipsis>
    <AccountBadge :badge="badgeOf(userId)" :size="18" />
    <IconButton ref="pencil" :label="t('Изменить имя')" :size="28" @click="edit">
      <Pencil aria-hidden="true" />
    </IconButton>
  </template>
</template>
