<script setup lang="ts">
// Adds a theme or changes one. It takes the place of the appearance settings
// while open; the whole app shows the draft until it is saved or dropped.
import { ArrowLeft, Check } from '@lucide/vue';
import {
  Button,
  ColorPicker,
  Disclosure,
  Field,
  IconButton,
  SettingRow,
  Slider,
  Switch,
  TextField,
  Textarea
} from '@voiceroom/ui-kit/components';
import { ACCENT_RANGE, BACKGROUND_RANGE } from '@voiceroom/ui-kit/theme-colors';
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { accentPresets, backgroundPresets } from '@/features/home/model/theme-presets';
import { useThemeEditor } from '@/features/home/model/use-theme-editor';
import { docsUrl } from '@/shared/docs-url';
import { t } from '@/shared/i18n';
import { standardClass } from '@/shared/theme/theme-match';
import type { Theme } from '@/shared/theme/theme.store';
import ThemePreview from '@/shared/theme/ThemePreview.vue';
import ThemeColorRows from './ThemeColorRows.vue';

/** Without a theme the editor adds a new one. */
const props = defineProps<{ theme?: Theme | undefined }>();
const emit = defineEmits<{ close: [outcome: 'cancelled' | 'added' | 'updated', stored: boolean] }>();

const {
  name,
  seed,
  css,
  code,
  codeState,
  colors,
  tinted,
  changedColors,
  cssProblem,
  setSeed,
  setAccent,
  setTinted,
  setColor,
  resetColor,
  setCss,
  setCode,
  applyCode,
  save
} = useThemeEditor(props.theme);

// The name it had when opened: the draft must not rename the title.
const title = computed(() => props.theme?.name ?? t('Добавить тему'));
const codeHint = computed(() => {
  if (codeState.value === 'applied') return t('Цвета и скругление взяты из кода');
  return props.theme ? t('Название и CSS останутся прежними') : undefined;
});
const codeError = computed(() => {
  if (codeState.value === 'invalid') return t('Не удалось прочитать код, проверьте, что он скопирован целиком');
  if (codeState.value === 'newer') return t('Не удалось прочитать код, обновите VoiceRoom');
  return undefined;
});
const cssError = computed(() => {
  if (cssProblem.value === 'too-large') return t('Не удалось сохранить тему, CSS больше 1 МБ');
  if (cssProblem.value === 'unsupported') return t('Не удалось применить CSS, обновите браузер');
  return undefined;
});
// The sentence around the link, so that a translation can put it anywhere.
const cssHelp = computed(() =>
  t('Переменные, части интерфейса и готовые примеры есть {link}. CSS остаётся у вас и в код темы не входит.', {
    link: '{link}'
  }).split('{link}')
);
const cssOpen = ref(false);

const heading = useTemplateRef<HTMLElement>('heading');
const codeField = useTemplateRef<{ input: HTMLInputElement | null }>('codeField');
const cssField = useTemplateRef<{ textarea: HTMLTextAreaElement | null }>('cssField');

onMounted(() => heading.value?.focus());

// The field of a closed part appears a few renders after it is opened.
let cssAwaited = false;

function showCss(): void {
  cssAwaited = true;
  cssOpen.value = true;
  focusAwaitedCss();
}

function focusAwaitedCss(): void {
  const field = cssField.value?.textarea;
  if (!cssAwaited || !field) return;
  cssAwaited = false;
  field.focus();
}

function submit(): void {
  const result = save();
  if (result === 'code') codeField.value?.input?.focus();
  else if (result === 'css') showCss();
  else emit('close', props.theme ? 'updated' : 'added', result === 'saved');
}
</script>

<template>
  <div class="theme-editor">
    <div class="theme-editor__head">
      <IconButton :size="44" :label="t('Назад к темам')" @click="emit('close', 'cancelled', true)">
        <ArrowLeft aria-hidden="true" />
      </IconButton>
      <h3 ref="heading" class="theme-editor__title" tabindex="-1">{{ title }}</h3>
    </div>

    <form class="theme-editor__code" novalidate aria-live="polite" @submit.prevent="applyCode">
      <Field :label="t('Код темы')" :hint="codeHint" :error="codeError">
        <TextField
          ref="codeField"
          size="lg"
          variant="mono"
          placeholder="VR-…"
          autocomplete="off"
          spellcheck="false"
          :model-value="code"
          @update:model-value="setCode"
        >
          <template #action>
            <Button
              variant="primary"
              size="lg"
              type="submit"
              :aria-label="t('Применить код')"
              :title="t('Применить код')"
            >
              <template #icon><Check aria-hidden="true" /></template>
            </Button>
          </template>
        </TextField>
      </Field>
    </form>

    <div class="theme-editor__columns">
      <div class="theme-editor__fields">
        <Field :label="t('Название темы')">
          <TextField v-model="name" size="lg" :placeholder="t('Моя тема')" autocomplete="off" />
        </Field>
        <div class="theme-editor__rows">
          <SettingRow :label="t('Акцент')">
            <template #control>
              <ColorPicker
                :model-value="seed.accent"
                :label="t('Акцент')"
                :range="ACCENT_RANGE"
                :presets="accentPresets()"
                @update:model-value="setAccent"
              />
            </template>
          </SettingRow>
          <SettingRow :label="t('Подстроить интерфейс под акцент')">
            <template #control>
              <Switch
                :model-value="tinted"
                v-bind="{ ariaLabel: t('Подстроить интерфейс под акцент') }"
                @update:model-value="setTinted"
              />
            </template>
          </SettingRow>
          <SettingRow>
            <template #title>
              <span :class="{ 'theme-editor__label--off': tinted }">{{ t('Фон') }}</span>
            </template>
            <template #control>
              <ColorPicker
                :model-value="seed.background"
                :label="t('Фон')"
                :range="BACKGROUND_RANGE"
                :presets="backgroundPresets()"
                :disabled="tinted"
                @update:model-value="setSeed({ background: $event })"
              />
            </template>
          </SettingRow>
          <SettingRow stacked>
            <template #title>
              <span class="theme-editor__radius">
                <span>{{ t('Скругление') }}</span>
                <span class="theme-editor__radius-value">{{ seed.radius }} px</span>
              </span>
            </template>
            <template #control>
              <Slider
                :model-value="seed.radius"
                :min="0"
                :max="15"
                :aria-label="t('Скругление')"
                :aria-value-text="`${seed.radius} px`"
                @value-change="setSeed({ radius: $event })"
              />
            </template>
          </SettingRow>
        </div>
      </div>
      <div class="theme-editor__preview">
        <h4 class="theme-editor__preview-title">{{ t('Предпросмотр') }}</h4>
        <ThemePreview size="compact" :seed="seed" :theme-class="standardClass(seed)" />
      </div>
    </div>

    <div class="theme-editor__more">
      <Disclosure
        :title="t('Все цвета')"
        :note="changedColors ? t('Изменено: {count}', { count: changedColors }) : undefined"
      >
        <ThemeColorRows :colors="colors" :overrides="seed.overrides" @set="setColor" @reset="resetColor" />
      </Disclosure>
      <Disclosure v-model:open="cssOpen" :title="t('Свой CSS')">
        <div class="theme-editor__css">
          <Field :label="t('Свой CSS')" visually-hidden-label :error="cssError">
            <Textarea
              ref="cssField"
              variant="mono"
              spellcheck="false"
              :model-value="css"
              @update:model-value="setCss"
              @vue:mounted="focusAwaitedCss"
            />
          </Field>
          <p class="theme-editor__css-help">
            {{ cssHelp[0]
            }}<Button
              variant="plain"
              size="inline"
              :href="docsUrl('/appearance/custom-css/')"
              target="_blank"
              rel="noreferrer"
              >{{ t('в справке') }}</Button
            >{{ cssHelp[1] }}
          </p>
        </div>
      </Disclosure>
    </div>

    <div class="theme-editor__actions">
      <Button variant="plain" size="lg" @click="emit('close', 'cancelled', true)">{{ t('Отмена') }}</Button>
      <Button variant="primary" size="lg" @click="submit">{{ theme ? t('Сохранить') : t('Добавить') }}</Button>
    </div>
  </div>
</template>
