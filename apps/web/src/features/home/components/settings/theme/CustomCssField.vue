<script setup lang="ts">
// The field for the user's own CSS and the way to its help: in a theme and for
// all themes alike.
import { Button, Field, Textarea } from '@voiceroom/ui-kit/components';
import { computed, useTemplateRef } from 'vue';
import { docsUrl } from '@/shared/docs-url';
import { t } from '@/shared/i18n';

const props = withDefaults(
  defineProps<{
    label: string;
    error?: string | undefined;
    /** The sentence around the link, with «{link}» in its place, so that a translation can put it anywhere. */
    help: string;
  }>(),
  { error: undefined }
);
const css = defineModel<string>({ required: true });

const parts = computed(() => props.help.split('{link}'));
const field = useTemplateRef<{ textarea: HTMLTextAreaElement | null }>('field');

defineExpose({ focus: (): void => field.value?.textarea?.focus() });
</script>

<template>
  <div class="custom-css-field">
    <Field :label="label" visually-hidden-label :error="error">
      <Textarea ref="field" v-model="css" variant="mono" spellcheck="false" />
    </Field>
    <p class="custom-css-field__help">
      {{ parts[0]
      }}<Button
        variant="plain"
        size="inline"
        :href="docsUrl('/appearance/custom-css/')"
        target="_blank"
        rel="noreferrer"
        >{{ t('в справке') }}</Button
      >{{ parts[1] }}
    </p>
  </div>
</template>
