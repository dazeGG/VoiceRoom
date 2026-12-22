<script setup lang="ts">
import {
  IconButton,
  RadioGroup,
  SegmentControl,
  SettingRow,
  SettingsGroup,
  Slider,
  Switch,
  Button
} from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { X } from '@lucide/vue';
import { computed, onMounted, ref, watch } from 'vue';
import {
  readDesktopAutostartSettings,
  updateDesktopAutostartSettings,
  type DesktopAutostartPatch,
  type DesktopAutostartSettings
} from '@/platform/desktop-autostart';
import {
  addDesktopOverlayGame,
  readDesktopOverlayForeground,
  readDesktopOverlaySettings,
  removeDesktopOverlayGame,
  updateDesktopOverlaySettings,
  type DesktopOverlayForeground,
  type DesktopOverlayPatch,
  type DesktopOverlaySettings,
  isOverlayAnchor,
  OVERLAY_NAME_BACKGROUND_DEFAULT,
  OVERLAY_NAME_BACKGROUND_MAX,
  OVERLAY_NAME_BACKGROUND_MIN,
  OVERLAY_NAME_BACKGROUND_STEP,
  type OverlayAnchor,
  type OverlayAvatarSize,
  type OverlayNameMode,
  type OverlayParticipants
} from '@/platform/desktop-overlay';
import { desktopUpdateCheckAvailable } from '@/platform/desktop-update';
import { readDesktopRuntime } from '@/platform/desktop-system';
import { useAppUpdateStore } from '@/features/app-update/app-update.store';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { copyDesktopDiagnostics, openDesktopLogsFolder } from '@/platform/desktop-diagnostics';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import type { SettingsSupport } from '../../model/settings-support';
import type { ToastOptions } from '../../model/toasts.store';
import OverlayPreview from './OverlayPreview.vue';
import type { OverlayPreviewPerson } from './types';

const props = defineProps<{
  support: SettingsSupport;
  /** The signed-in person (or guest) the overlay preview shows as themselves. */
  me: OverlayPreviewPerson;
}>();

const emit = defineEmits<{ toast: [message: string, options?: ToastOptions] }>();

const FOREGROUND_POLL_MS = 1000;

const preferences = useNotificationPreferencesStore();
const { notificationPreferences } = preferences;

const autostartSupported = ref(false);
const openAtLogin = ref(false);
const startMinimized = ref(false);
const autostartSaving = ref(false);
const overlayEnabled = ref(true);
const overlayAnchor = ref<OverlayAnchor>('top-left');
const overlayAvatarSize = ref<OverlayAvatarSize>('medium');
const overlayShowNames = ref(true);
// The four newer settings are null while the shell has not reported them: an older shell never does,
// and then its page keeps the old rows (names as one switch, nothing else).
const overlayNameMode = ref<OverlayNameMode | null>(null);
const overlayParticipants = ref<OverlayParticipants | null>(null);
const overlayNameBackground = ref<number | null>(null);
const overlayShowViewers = ref<boolean | null>(null);
const overlayLoaded = ref(false);
// Saving never disables a control: a disabled one drops keyboard focus and a dragged slider would stall.
let overlaySaving = false;
let overlayPending: DesktopOverlayPatch | null = null;
const overlayAllowed = ref<string[]>([]);
const overlayForeground = ref<DesktopOverlayForeground | null>(null);

const appUpdate = useAppUpdateStore();
const callActivity = useCallActivityStore();
const currentVersion = readDesktopRuntime()?.version ?? '';
// An older shell cannot check by hand; the page then neither offers it nor says the version is the latest.
const canCheckUpdates = desktopUpdateCheckAvailable();
const showVersion = computed(() => Boolean(currentVersion) || canCheckUpdates || appUpdate.shell?.status !== 'none');
const shellStatus = computed(() => appUpdate.shell?.status ?? 'none');
const shellVersion = computed(() => appUpdate.shell?.version ?? '');
const versionTitle = computed(() => {
  if (shellStatus.value === 'ready') {
    return shellVersion.value ? t('VoiceRoom {p0} готов', { p0: shellVersion.value }) : t('Обновление готово');
  }
  if (shellStatus.value === 'downloading') {
    return shellVersion.value ? t('Загружаем VoiceRoom {p0}…', { p0: shellVersion.value }) : t('Загружаем обновление…');
  }
  return currentVersion ? t('VoiceRoom {p0}', { p0: currentVersion }) : 'VoiceRoom';
});
const versionDescription = computed(() => {
  if (shellStatus.value !== 'none') return currentVersion ? t('Сейчас установлен {p0}', { p0: currentVersion }) : '';
  if (appUpdate.checking) return t('Проверяем обновления…');
  return appUpdate.latestConfirmed ? t('Последняя версия') : '';
});

async function checkForUpdates(): Promise<void> {
  if (!(await appUpdate.check())) emit('toast', t('Не удалось проверить обновления'), { variant: 'error' });
}

const systemNotificationsEnabled = computed(
  () => notificationPreferences.notificationsEnabled && notificationPreferences.deliveryPermission === 'granted'
);

onMounted(() => {
  if (props.support.autostart) void loadAutostartSettings();
  if (props.support.overlay) void loadOverlaySettings();
});

// The window the player last switched from, so it can be added as a game.
watch(
  () => props.support.overlay,
  (overlay, _before, onCleanup) => {
    if (!overlay) return;
    let cancelled = false;
    async function poll(): Promise<void> {
      const next = await readDesktopOverlayForeground();
      if (!cancelled) overlayForeground.value = next;
    }
    void poll();
    const timer = window.setInterval(() => void poll(), FOREGROUND_POLL_MS);
    onCleanup(() => {
      cancelled = true;
      window.clearInterval(timer);
    });
  },
  { immediate: true }
);

async function openLogsFolder(): Promise<void> {
  if (!(await openDesktopLogsFolder())) emit('toast', t('Не удалось открыть папку логов'), { variant: 'error' });
}

async function copyDiagnostics(): Promise<void> {
  if (await copyDesktopDiagnostics()) emit('toast', t('Скопировано'));
  else emit('toast', t('Не удалось скопировать информацию о системе'), { variant: 'error' });
}

function applyAutostartSettings(settings: DesktopAutostartSettings): void {
  autostartSupported.value = settings.supported;
  openAtLogin.value = settings.openAtLogin;
  startMinimized.value = settings.startMinimized;
}

async function loadAutostartSettings(): Promise<void> {
  const settings = await readDesktopAutostartSettings();
  if (settings) applyAutostartSettings(settings);
}

function applyOverlaySettings(settings: DesktopOverlaySettings): void {
  overlayEnabled.value = settings.enabled;
  overlayAnchor.value = settings.anchor;
  overlayAvatarSize.value = settings.avatarSize;
  overlayShowNames.value = settings.showNames;
  overlayNameMode.value = settings.nameMode ?? null;
  overlayParticipants.value = settings.participants ?? null;
  overlayNameBackground.value = settings.nameBackground ?? null;
  overlayShowViewers.value = settings.showViewers ?? null;
  overlayAllowed.value = settings.allowedExecutables;
}

async function loadOverlaySettings(): Promise<void> {
  const settings = await readDesktopOverlaySettings();
  if (settings) {
    applyOverlaySettings(settings);
    overlayLoaded.value = true;
  }
}

// Changes can arrive while one is still saving. Merge them so the last value always
// lands, and only sync the UI back once nothing is queued.
async function changeOverlay(patch: DesktopOverlayPatch): Promise<void> {
  overlayPending = { ...(overlayPending ?? {}), ...patch };
  if (overlaySaving) return;
  overlaySaving = true;
  try {
    while (overlayPending) {
      const next: DesktopOverlayPatch = overlayPending;
      overlayPending = null;
      const settings = await updateDesktopOverlaySettings(next);
      if (!settings) {
        emit('toast', t('Не удалось сохранить оверлей'), { variant: 'error' });
        if (!overlayPending) await loadOverlaySettings();
        continue;
      }
      if (!overlayPending) applyOverlaySettings(settings);
    }
  } finally {
    overlaySaving = false;
  }
}

// The segments and the corner frames show a choice at once and send it behind it.
function chooseAnchor(value: string | null): void {
  if (!isOverlayAnchor(value)) return;
  overlayAnchor.value = value;
  void changeOverlay({ anchor: value });
}

function chooseAvatarSize(value: OverlayAvatarSize): void {
  overlayAvatarSize.value = value;
  void changeOverlay({ avatarSize: value });
}

function chooseParticipants(value: OverlayParticipants): void {
  overlayParticipants.value = value;
  void changeOverlay({ participants: value });
}

function chooseNameMode(value: OverlayNameMode): void {
  overlayNameMode.value = value;
  void changeOverlay({ nameMode: value });
}

function toggleShowNames(): void {
  overlayShowNames.value = !overlayShowNames.value;
  void changeOverlay({ showNames: overlayShowNames.value });
}

function toggleShowViewers(): void {
  const next = !overlayShowViewers.value;
  overlayShowViewers.value = next;
  void changeOverlay({ showViewers: next });
}

function chooseNameBackground(value: number): void {
  overlayNameBackground.value = value;
  void changeOverlay({ nameBackground: value });
}

function toggleOverlay(): void {
  overlayEnabled.value = !overlayEnabled.value;
  void changeOverlay({ enabled: overlayEnabled.value });
}

function executableName(exe: string): string {
  return exe.split(/[\\/]/).pop() || exe;
}

async function addOverlayGame(): Promise<void> {
  const settings = await addDesktopOverlayGame(overlayForeground.value?.exe);
  // Only the list: the other controls may hold a change that is still on its way to the shell.
  if (settings) overlayAllowed.value = settings.allowedExecutables;
  else emit('toast', t('Не удалось добавить игру'), { variant: 'error' });
}

async function removeOverlayGame(exe: string): Promise<void> {
  const settings = await removeDesktopOverlayGame(exe);
  if (settings) overlayAllowed.value = settings.allowedExecutables;
  else emit('toast', t('Не удалось убрать игру'), { variant: 'error' });
}

async function changeAutostart(patch: DesktopAutostartPatch): Promise<void> {
  if (autostartSaving.value) return;
  autostartSaving.value = true;
  try {
    const settings = await updateDesktopAutostartSettings(patch);
    if (settings) applyAutostartSettings(settings);
    if (!settings || settings.reason) emit('toast', t('Не удалось изменить автозапуск'), { variant: 'error' });
  } finally {
    autostartSaving.value = false;
  }
}

// Turns the OS notification toasts on or off for this device. In-app cues and
// the unread badge are unaffected.
async function toggleSystemNotifications(): Promise<void> {
  if (systemNotificationsEnabled.value) {
    preferences.setNotificationsEnabled(false);
    return;
  }
  const permission = await preferences.requestNotificationsFromUiAction();
  if (permission !== 'granted') emit('toast', t('Системные уведомления недоступны'), { variant: 'error' });
}

const overlayOff = computed(() => !overlayEnabled.value);

function segments<T extends string>(options: { value: T; label: string }[]) {
  return options.map((option) => ({ ...option, disabled: overlayOff.value }));
}

const anchorOptions = computed(() => [
  { value: 'top-left', label: t('Слева сверху') },
  { value: 'top-right', label: t('Справа сверху') },
  { value: 'bottom-left', label: t('Слева снизу') },
  { value: 'bottom-right', label: t('Справа снизу') }
]);
const participantsOptions = computed(() =>
  segments<OverlayParticipants>([
    { value: 'all', label: t('Все') },
    { value: 'speaking', label: t('Только кто говорит') }
  ])
);
const avatarSizeOptions = computed(() =>
  segments<OverlayAvatarSize>([
    { value: 'small', label: t('Маленькие') },
    { value: 'medium', label: t('Средние') },
    { value: 'large', label: t('Большие') }
  ])
);
const nameModeOptions = computed(() =>
  segments<OverlayNameMode>([
    { value: 'always', label: t('Всегда') },
    { value: 'speaking', label: t('Когда говорят') },
    { value: 'never', label: t('Никогда') }
  ])
);
const previewNameMode = computed<OverlayNameMode>(
  () => overlayNameMode.value ?? (overlayShowNames.value ? 'always' : 'never')
);
// The page can draw only what the shell does: with no viewers key it has no eye either.
const showPreview = computed(() => overlayLoaded.value && overlayNameMode.value !== null);
</script>

<template>
  <div class="settings__sound">
    <SettingsGroup v-if="showVersion" :heading="t('Версия')">
      <SettingRow :label="versionTitle" :description="versionDescription">
        <template v-if="shellStatus === 'ready'" #control>
          <span v-if="callActivity.active" class="settings__version-wait">{{ t('после звонка') }}</span>
          <Button v-else variant="primary" size="sm" :busy="appUpdate.applying" @click="void appUpdate.apply()">
            {{ t('Перезапустить') }}
          </Button>
        </template>
        <template v-else-if="shellStatus === 'none' && canCheckUpdates" #control>
          <Button variant="ghost" size="sm" :busy="appUpdate.checking" @click="void checkForUpdates()">
            {{ appUpdate.checking ? t('Проверяем…') : t('Проверить обновления') }}
          </Button>
        </template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-if="support.autostart" :heading="t('Запуск')">
      <SettingRow :label="t('Открывать при входе в систему')">
        <template #description>
          <template v-if="!autostartSupported">{{ t('Автозапуск недоступен в этой сборке приложения.') }}</template>
        </template>
        <template #control>
          <Switch
            :model-value="openAtLogin"
            v-bind="{ ariaLabel: t('Открывать при входе в систему') }"
            :disabled="autostartSaving || !autostartSupported"
            @update:model-value="void changeAutostart({ openAtLogin: !openAtLogin })"
          />
        </template>
      </SettingRow>

      <SettingRow
        class="settings__notification-dependent"
        :class="{ 'settings__notification-dependent--disabled': !openAtLogin }"
        :label="t('Запускать свёрнутым')"
      >
        <template #description>
          <template v-if="support.mac">{{ t('VoiceRoom будет ждать в Dock') }}</template>
          <template v-else>{{ t('VoiceRoom будет ждать в трее') }}</template>
        </template>
        <template #control>
          <Switch
            :model-value="startMinimized"
            v-bind="{ ariaLabel: t('Запускать свёрнутым') }"
            :disabled="autostartSaving || !autostartSupported || !openAtLogin"
            @update:model-value="void changeAutostart({ startMinimized: !startMinimized })"
          />
        </template>
      </SettingRow>

      <SettingRow v-if="!support.mac" :label="t('Уведомления Windows')">
        <template #description>
          {{ t('О сообщениях и заявках в друзья. Звуки и счётчик на панели задач работают и без них.') }}
        </template>
        <template #control>
          <Switch
            :model-value="systemNotificationsEnabled"
            v-bind="{ ariaLabel: t('Уведомления Windows') }"
            @update:model-value="void toggleSystemNotifications()"
          />
        </template>
      </SettingRow>
    </SettingsGroup>

    <template v-if="support.overlay">
      <SettingsGroup :heading="t('Оверлей в игре')">
        <SettingRow
          :label="t('Показывать оверлей')"
          :description="t('Работает в оконном режиме и в окне без рамки. В полноэкранном режиме игры его не видно.')"
        >
          <template #control>
            <Switch
              :model-value="overlayEnabled"
              v-bind="{ ariaLabel: t('Показывать оверлей') }"
              @update:model-value="toggleOverlay"
            />
          </template>
        </SettingRow>

        <SettingRow
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Угол экрана')"
        >
          <template #control>
            <RadioGroup
              variant="corner"
              :model-value="overlayAnchor"
              :options="anchorOptions"
              :disabled="overlayOff"
              :aria-label="t('Положение оверлея')"
              @update:model-value="chooseAnchor"
            />
          </template>
        </SettingRow>

        <SettingRow
          v-if="overlayParticipants !== null"
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Участники')"
        >
          <template #control>
            <SegmentControl
              :options="participantsOptions"
              :value="overlayParticipants"
              v-bind="{ ariaLabel: t('Участники') }"
              @change="chooseParticipants"
            />
          </template>
        </SettingRow>

        <SettingRow
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Размер аватаров')"
        >
          <template #control>
            <SegmentControl
              :options="avatarSizeOptions"
              :value="overlayAvatarSize"
              v-bind="{ ariaLabel: t('Размер аватаров') }"
              @change="chooseAvatarSize"
            />
          </template>
        </SettingRow>

        <SettingRow
          v-if="overlayLoaded && overlayNameMode !== null"
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Имена')"
        >
          <template #control>
            <SegmentControl
              :options="nameModeOptions"
              :value="overlayNameMode"
              v-bind="{ ariaLabel: t('Имена') }"
              @change="chooseNameMode"
            />
          </template>
        </SettingRow>
        <SettingRow
          v-else-if="overlayLoaded"
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Имена участников')"
          :description="t('Если выключить, в игре останутся только аватары.')"
        >
          <template #control>
            <Switch
              :model-value="overlayShowNames"
              v-bind="{ ariaLabel: t('Имена участников') }"
              :disabled="overlayOff"
              @update:model-value="toggleShowNames"
            />
          </template>
        </SettingRow>

        <SettingRow
          v-if="overlayNameBackground !== null"
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Фон под именами')"
          :description="t('Чем плотнее, тем легче читать на светлых кадрах')"
        >
          <template #control>
            <div class="settings__overlay-slider">
              <Slider
                :model-value="overlayNameBackground"
                :min="OVERLAY_NAME_BACKGROUND_MIN"
                :max="OVERLAY_NAME_BACKGROUND_MAX"
                :step="OVERLAY_NAME_BACKGROUND_STEP"
                :default-value="OVERLAY_NAME_BACKGROUND_DEFAULT"
                :disabled="overlayOff"
                :aria-label="t('Фон под именами')"
                :aria-value-text="`${overlayNameBackground}%`"
                @value-change="chooseNameBackground"
              />
              <output class="settings__sound-value">{{ overlayNameBackground }}%</output>
            </div>
          </template>
        </SettingRow>

        <SettingRow
          v-if="overlayShowViewers !== null"
          class="settings__notification-dependent"
          :class="{ 'settings__notification-dependent--disabled': overlayOff }"
          :label="t('Зрители стрима')"
          :description="t('Глазик рядом с теми, кто смотрит ваш стрим')"
        >
          <template #control>
            <Switch
              :model-value="overlayShowViewers"
              v-bind="{ ariaLabel: t('Зрители стрима') }"
              :disabled="overlayOff"
              @update:model-value="toggleShowViewers"
            />
          </template>
        </SettingRow>

        <OverlayPreview
          v-if="showPreview"
          :me="me"
          :avatar-size="overlayAvatarSize"
          :participants="overlayParticipants ?? 'all'"
          :name-mode="previewNameMode"
          :name-background="overlayNameBackground ?? OVERLAY_NAME_BACKGROUND_DEFAULT"
          :show-viewers="overlayShowViewers === true"
        />
      </SettingsGroup>
    </template>

    <SettingsGroup
      v-if="support.overlay"
      class="settings__overlay-games"
      :class="{ 'settings__overlay-games--disabled': overlayOff }"
      :heading="t('Игры')"
      :description="t('Игры из Steam, Epic, Riot и Xbox VoiceRoom находит сам. Остальные добавьте вручную.')"
    >
      <SettingRow
        v-if="overlayForeground?.exe"
        :label="t('Последнее окно: {p0}', { p0: overlayForeground.title || overlayForeground.label })"
        :description="overlayForeground.label"
      >
        <template #control>
          <span v-if="overlayForeground.game" class="settings__overlay-window-status">{{ t('Игра') }}</span>
          <Button v-else variant="ghost" size="sm" :disabled="overlayOff" @click="void addOverlayGame()">
            {{ t('Добавить как игру') }}
          </Button>
        </template>
      </SettingRow>
      <SettingRow
        v-else
        :label="t('Последнее окно')"
        :description="t('Переключитесь в игру и вернитесь сюда — здесь появится её окно.')"
      />
      <ul v-if="overlayAllowed.length" class="settings__overlay-allowed" :aria-label="t('Игры, добавленные вручную')">
        <li v-for="exe in overlayAllowed" :key="exe" class="settings__overlay-allowed-item" :title="exe">
          <span>{{ executableName(exe) }}</span>
          <IconButton
            :label="t('Убрать {p0}', { p0: executableName(exe) })"
            :disabled="overlayOff"
            :size="24"
            variant="danger"
            @click="void removeOverlayGame(exe)"
          >
            <X aria-hidden="true" />
          </IconButton>
        </li>
      </ul>
    </SettingsGroup>

    <SettingsGroup
      v-if="support.diagnostics"
      :heading="t('Диагностика')"
      :description="t('Логи помогут поддержке разобраться с проблемой.')"
    >
      <div class="settings__diagnostics-actions">
        <Button variant="ghost" size="sm" class="settings__unblock-button" @click="void openLogsFolder()">
          {{ t('Открыть папку логов') }}
        </Button>
        <Button variant="ghost" size="sm" class="settings__unblock-button" @click="void copyDiagnostics()">
          {{ t('Скопировать данные о системе') }}
        </Button>
      </div>
    </SettingsGroup>
  </div>
</template>
