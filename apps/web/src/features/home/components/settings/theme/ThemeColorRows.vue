<script setup lang="ts">
// «Все цвета»: every colour of the theme, each either worked out from the
// accent and background or set by hand.
import { Button, ColorPicker, SettingRow } from '@voiceroom/ui-kit/components';
import { FULL_RANGE, THEME_COLOR_KEYS, type ThemeColorKey, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { nextTick } from 'vue';
import { themeColorLabel } from '@/features/home/model/theme-presets';
import { t } from '@/shared/i18n';

defineProps<{
  colors: Readonly<Record<ThemeColorKey, string>>;
  overrides: ThemeSeed['overrides'];
}>();
const emit = defineEmits<{ set: [key: ThemeColorKey, color: string]; reset: [key: ThemeColorKey] }>();

async function reset(key: ThemeColorKey, event: MouseEvent): Promise<void> {
  const button = event.currentTarget;
  const row = button instanceof Element ? button.closest('.theme-color-rows__item') : null;
  emit('reset', key);
  // The pressed button is gone; its colour stays under the keyboard.
  await nextTick();
  row?.querySelector('button')?.focus();
}
</script>

<template>
  <div class="theme-color-rows">
    <div v-for="key in THEME_COLOR_KEYS" :key="key" class="theme-color-rows__item">
      <SettingRow :label="themeColorLabel(key)">
        <template #leading>
          <ColorPicker
            :model-value="colors[key]"
            :label="themeColorLabel(key)"
            :range="FULL_RANGE"
            @update:model-value="emit('set', key, $event)"
          />
        </template>
        <template #control>
          <Button
            v-if="overrides[key]"
            variant="plain"
            size="sm"
            :aria-label="t('Вернуть авто: {label}', { label: themeColorLabel(key) })"
            @click="reset(key, $event)"
          >
            {{ t('Вернуть авто') }}
          </Button>
          <span v-else class="theme-color-rows__auto">{{ t('Авто') }}</span>
        </template>
      </SettingRow>
    </div>
  </div>
</template>
