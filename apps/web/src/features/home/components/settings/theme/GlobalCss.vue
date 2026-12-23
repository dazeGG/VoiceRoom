<script setup lang="ts">
// CSS that works with every theme. Like the other options of this section it is
// kept as it is changed; the whole app shows it at once.
import { Button, Disclosure, SettingRow } from '@voiceroom/ui-kit/components';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '@/shared/i18n';
import { customCssFits, customCssSupported } from '@/shared/theme/custom-css-support';
import { useThemeStore } from '@/shared/theme/theme.store';
import CustomCssField from './CustomCssField.vue';

const SAVE_DELAY = 250;

const theme = useThemeStore();
const css = ref(theme.globalCss);
const unstored = ref(false);
const cssSupported = customCssSupported();
let timer: ReturnType<typeof setTimeout> | undefined;

const error = computed(() => {
  if (!customCssFits(css.value)) return t('Не удалось сохранить CSS, он больше 1 МБ');
  if (css.value && !cssSupported) return t('Не удалось применить CSS, обновите браузер');
  return unstored.value ? t('Не удалось сохранить CSS на устройстве') : undefined;
});
const note = computed(() => {
  if (!theme.globalCss) return undefined;
  return theme.safeMode ? t('Отключён') : t('Включён');
});

function save(): void {
  clearTimeout(timer);
  timer = undefined;
  if (customCssFits(css.value)) unstored.value = !theme.setGlobalCss(css.value);
}

function edit(value: string): void {
  css.value = value;
  clearTimeout(timer);
  timer = setTimeout(save, SAVE_DELAY);
}

// Another tab changed it; what is being typed here stays.
watch(
  () => theme.globalCss,
  (stored) => {
    if (timer === undefined) css.value = stored;
  }
);
onBeforeUnmount(() => {
  if (timer !== undefined) save();
});
</script>

<template>
  <Disclosure :title="t('Свой CSS для всех тем')" :note="note">
    <SettingRow v-if="theme.safeMode" :label="t('Своя тема и CSS отключены до следующего запуска')">
      <template #control>
        <Button variant="ghost" size="sm" @click="theme.leaveSafeMode">{{ t('Включить') }}</Button>
      </template>
    </SettingRow>
    <CustomCssField
      :label="t('Свой CSS для всех тем')"
      :error="error"
      :help="
        t(
          'Действует с любой темой и важнее её CSS. Переменные, части интерфейса и готовые примеры есть {link}. Хранится только на этом устройстве.',
          { link: '{link}' }
        )
      "
      :model-value="css"
      @update:model-value="edit"
    />
  </Disclosure>
</template>
