<script setup lang="ts">
import { Button, Card, Dialog, SettingRow, SettingsGroup, Switch } from '@voiceroom/ui-kit/components';
// The colour theme: the cards, the row of the one that is on, and the editor
// that takes the place of this section; then the other appearance options.
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef } from 'vue';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { t } from '@/shared/i18n';
import { useLeaveGuard, useUnsavedDraft } from '@/features/home/model/use-leave-guard';
import LanguageControl from '@/shared/i18n/LanguageControl.vue';
import { useThemeStore, type Theme } from '@/shared/theme/theme.store';
import GlobalCss from './theme/GlobalCss.vue';
import ThemeEditor from './theme/ThemeEditor.vue';
import ThemeList from './theme/ThemeList.vue';
import ThemeSelected from './theme/ThemeSelected.vue';

const props = defineProps<{ guest?: boolean; phone?: boolean }>();
const emit = defineEmits<{ toast: [message: string, options?: ToastOptions] }>();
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

/** The open editor; `theme` is missing while a new one is being added. */
const editing = shallowRef<{ theme?: Theme }>();
/** The theme deleted last, for as long as it can be brought back from here. */
const removed = shallowRef<{ theme: Theme; index: number }>();
const openedFrom = ref<'add' | 'edit'>('add');

const list = useTemplateRef<{ focusSelected(): void; focusAdd(): void }>('list');
const selected = useTemplateRef<{ focusCopy(): void; focusEdit(): void }>('selected');
const editor = useTemplateRef<{ changed: boolean }>('editor');
const release = props.phone ? useUnsavedDraft(() => Boolean(editor.value?.changed)) : undefined;
const guard = props.phone ? useLeaveGuard() : undefined;
onBeforeUnmount(() => release?.());

const restoreButton = useTemplateRef<{ button: HTMLElement | null }>('restoreButton');

// The choice holds until the app is closed even when the device refuses to keep it.
function report(stored: boolean): void {
  if (!stored) emit('toast', t('Не удалось сохранить тему на устройстве'), { variant: 'error' });
}

function select(id: string): void {
  removed.value = undefined;
  report(theme.select(id));
}

function openEditor(target?: Theme): void {
  removed.value = undefined;
  openedFrom.value = target ? 'edit' : 'add';
  editing.value = target ? { theme: target } : {};
}

async function closeEditor(outcome: 'cancelled' | 'added' | 'updated', stored: boolean): Promise<void> {
  if (outcome === 'cancelled' && guard && !(await guard.confirmLeave())) return;
  editing.value = undefined;
  report(stored);
  await nextTick();
  if (outcome === 'added') list.value?.focusSelected();
  else if (openedFrom.value === 'add') list.value?.focusAdd();
  else selected.value?.focusEdit();
}

async function remove(): Promise<void> {
  const current = theme.active;
  const index = theme.themes.findIndex(({ id }) => id === current.id);
  report(theme.remove(current.id));
  removed.value = { theme: current, index };
  await nextTick();
  restoreButton.value?.button?.focus();
}

async function restore(): Promise<void> {
  if (!removed.value) return;
  report(theme.restore(removed.value.theme, removed.value.index));
  removed.value = undefined;
  await nextTick();
  list.value?.focusSelected();
}

async function reset(): Promise<void> {
  report(theme.reset(theme.active.id));
  await nextTick();
  selected.value?.focusCopy();
}
</script>

<template>
  <ThemeEditor v-if="editing" ref="editor" :theme="editing.theme" :phone="phone" @close="closeEditor" />
  <div v-else :class="phone ? 'phone-settings__appearance' : 'settings__appearance'">
    <LanguageControl v-if="!phone" />
    <slot />
    <SettingsGroup :heading="t('Тема')">
      <div class="settings__theme">
        <ThemeList ref="list" :phone="phone" @select="select" @add="openEditor()" />
        <ThemeSelected ref="selected" @edit="openEditor(theme.active)" @remove="remove" @reset="reset" />
        <div role="status" class="settings__theme-status">
          <Card v-if="removed" class="settings__theme-removed">
            <span class="settings__theme-removed-text">{{
              t('Тема «{name}» удалена', { name: removed.theme.name })
            }}</span>
            <Button ref="restoreButton" variant="ghost" :size="phone ? 'lg' : 'sm'" @click="restore">{{
              t('Вернуть')
            }}</Button>
          </Card>
        </div>
        <GlobalCss />
      </div>
    </SettingsGroup>
    <SettingsGroup v-if="appearance.newYearSeason" :variant="phone ? 'card' : 'plain'" :heading="t('Новый год')">
      <SettingRow
        :label="t('Новогоднее оформление')"
        :description="t('Шапка у маскота, гирлянда и снег. Само выключится 15 января.')"
      >
        <template #control>
          <Switch v-model="newYearDecor" v-bind="{ ariaLabel: t('Новогоднее оформление') }" />
        </template>
      </SettingRow>
      <SettingRow
        :label="phone ? t('Анимации') : t('Новогодние анимации')"
        :description="t('Шапки, снег и огоньки двигаются. Выключите, если VoiceRoom тормозит или нагружает процессор.')"
      >
        <template #control>
          <Switch v-model="decorAnimations" v-bind="{ ariaLabel: phone ? t('Анимации') : t('Новогодние анимации') }" />
        </template>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup v-if="!phone" :heading="t('Звонок')">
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
  <Dialog
    v-if="guard"
    :open="Boolean(guard.leaving.value)"
    layout="sheet"
    :title="t('Отменить изменения темы?')"
    :description="t('Изменения не сохранены.')"
    @close="guard.answer(false)"
  >
    <template #footer>
      <Button size="lg" @click="guard.answer(false)">{{ t('Продолжить редактирование') }}</Button>
      <Button variant="danger" size="lg" @click="guard.answer(true)">{{ t('Отменить изменения') }}</Button>
    </template>
  </Dialog>
</template>
