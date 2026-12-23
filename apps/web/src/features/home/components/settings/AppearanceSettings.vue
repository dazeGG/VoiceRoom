<script setup lang="ts">
import {
  MascotIcon,
  RadioGroup,
  RadioGroupItem,
  SettingRow,
  SettingsGroup,
  Switch
} from '@voiceroom/ui-kit/components';
// The colour theme: a card per theme with a small preview painted in that
// theme's own colours; picking one applies it to the whole app at once.
import { t } from '@/shared/i18n';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { isThemeId, THEMES, useThemeStore } from '@/shared/theme/theme.store';
import LanguageControl from '@/shared/i18n/LanguageControl.vue';
import { computed } from 'vue';

const props = defineProps<{ guest?: boolean }>();
const theme = useThemeStore();
const appearance = useAppearanceStore();
const dockAutoHide = computed({
  get: () => (props.guest ? appearance.guestDockAutoHide : appearance.dockAutoHide),
  set: (enabled: boolean) =>
    props.guest ? appearance.setGuestDockAutoHide(enabled) : appearance.setDockAutoHide(enabled)
});
const newYearDecor = computed({
  get: () => appearance.newYearDecor,
  set: (enabled: boolean) => appearance.setNewYearDecor(enabled)
});
const decorAnimations = computed({
  get: () => appearance.decorAnimations,
  set: (enabled: boolean) => appearance.setDecorAnimations(enabled)
});
function setTheme(value: string | null): void {
  if (isThemeId(value)) theme.select(value);
}
</script>

<template>
  <div class="settings__appearance">
    <LanguageControl />
    <SettingsGroup :heading="t('Тема')">
      <RadioGroup
        variant="card"
        :aria-label="t('Цветовая тема')"
        :model-value="theme.active.id"
        @update:model-value="setTheme"
      >
        <template #item>
          <RadioGroupItem
            v-for="option in THEMES"
            :key="option.id"
            :option="{ value: option.id, label: option.label }"
            variant="card"
          >
            <template #preview>
              <span
                class="settings__theme-preview theme--graphite-volt"
                :class="`theme--${option.id}`"
                aria-hidden="true"
              >
                <span class="settings__theme-side">
                  <MascotIcon variant="still" :size="20" />
                  <span class="settings__theme-line"></span>
                  <span class="settings__theme-line settings__theme-line--short"></span>
                </span>
                <span class="settings__theme-main">
                  <span class="settings__theme-line settings__theme-line--wide"></span>
                  <span class="settings__theme-button"></span>
                </span>
              </span>
            </template>
          </RadioGroupItem>
        </template>
      </RadioGroup>
    </SettingsGroup>
    <SettingsGroup v-if="appearance.newYearSeason" :heading="t('Новый год')">
      <SettingRow
        :label="t('Новогоднее оформление')"
        :description="t('Шапка у маскота, гирлянда и снег. Само выключится 15 января.')"
      >
        <template #control>
          <Switch v-model="newYearDecor" v-bind="{ ariaLabel: t('Новогоднее оформление') }" />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('Новогодние анимации')"
        :description="t('Шапки, снег и огоньки двигаются. Выключите, если VoiceRoom тормозит или нагружает процессор.')"
      >
        <template #control>
          <Switch v-model="decorAnimations" v-bind="{ ariaLabel: t('Новогодние анимации') }" />
        </template>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup :heading="t('Звонок')">
      <SettingRow
        :class="{ 'guest-call-settings__dock-option': guest }"
        :label="t('Скрывать панель звонка')"
        :description="t('Панель управления появляется, когда вы наводите курсор на звонок')"
      >
        <template #control>
          <Switch v-model="dockAutoHide" v-bind="{ ariaLabel: t('Скрывать панель звонка') }" />
        </template>
      </SettingRow>
    </SettingsGroup>
  </div>
</template>
