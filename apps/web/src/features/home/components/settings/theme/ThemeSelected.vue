<script setup lang="ts">
// The row under the cards: the name and code of the theme that is on, and what
// can be done with it.
import { Check, Copy, Pencil, RotateCcw, Trash2 } from '@lucide/vue';
import { IconButton } from '@voiceroom/ui-kit/components';
import { computed, onBeforeUnmount, ref, useTemplateRef } from 'vue';
import { t } from '@/shared/i18n';
import { encodeTheme } from '@/shared/theme/theme-code';
import { useThemeStore } from '@/shared/theme/theme.store';
import { copyText } from '@/shared/utils/clipboard';

const COPIED_MS = 1800;

const emit = defineEmits<{ edit: []; remove: []; reset: [] }>();

const theme = useThemeStore();
const code = computed(() => encodeTheme(theme.active.seed));

// What was copied or could not be, so that another theme starts clean.
const copiedCode = ref('');
const failedCode = ref('');
const copied = computed(() => copiedCode.value === code.value);
let timer: ReturnType<typeof setTimeout> | undefined;

const codeElement = useTemplateRef<HTMLElement>('codeElement');
const copyButton = useTemplateRef<{ control: HTMLElement | null }>('copyButton');
const editButton = useTemplateRef<{ control: HTMLElement | null }>('editButton');

async function copy(): Promise<void> {
  const text = code.value;
  clearTimeout(timer);
  try {
    await copyText(text);
    failedCode.value = '';
    copiedCode.value = text;
    timer = setTimeout(() => (copiedCode.value = ''), COPIED_MS);
  } catch {
    copiedCode.value = '';
    failedCode.value = text;
    if (codeElement.value) window.getSelection()?.selectAllChildren(codeElement.value);
  }
}

onBeforeUnmount(() => clearTimeout(timer));

defineExpose({
  focusCopy: (): void => copyButton.value?.control?.focus(),
  focusEdit: (): void => editButton.value?.control?.focus()
});
</script>

<template>
  <section class="theme-selected" :aria-label="t('Выбранная тема')">
    <div class="theme-selected__text">
      <span class="theme-selected__name">{{ theme.active.name }}</span>
      <span ref="codeElement" class="theme-selected__code">{{ code }}</span>
    </div>
    <div class="theme-selected__actions">
      <IconButton
        v-if="!theme.active.standard"
        variant="danger"
        :size="44"
        :label="t('Удалить тему')"
        @click="emit('remove')"
      >
        <Trash2 aria-hidden="true" />
      </IconButton>
      <IconButton
        v-if="theme.isChanged(theme.active.id)"
        :size="44"
        :label="t('Вернуть исходную')"
        @click="emit('reset')"
      >
        <RotateCcw aria-hidden="true" />
      </IconButton>
      <span v-if="failedCode === code" role="status" class="theme-selected__hint">{{ t('Нажмите Ctrl+C') }}</span>
      <IconButton
        ref="copyButton"
        variant="filled"
        :size="44"
        :label="copied ? t('Скопировано') : t('Скопировать код')"
        @click="copy"
      >
        <Check v-if="copied" aria-hidden="true" />
        <Copy v-else aria-hidden="true" />
      </IconButton>
      <IconButton ref="editButton" variant="primary" :size="44" :label="t('Настроить')" @click="emit('edit')">
        <Pencil aria-hidden="true" />
      </IconButton>
    </div>
    <p v-if="!theme.active.standard" class="theme-selected__note">
      {{ t('Тема хранится только на этом устройстве. Чтобы не потерять её цвета, сохраните код.') }}
    </p>
  </section>
</template>
