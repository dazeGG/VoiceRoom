// What the lobby asks of the account outside its main views: the settings
// dialog (and which tab), the recovery-codes reminder, the sign-in alert,
// release and holiday announcements, and the one-time desktop app prompt.

import { t } from '@/shared/i18n';
import { computed, ref, watch } from 'vue';
import { NEW_YEAR_2027_ID } from '@voiceroom/shared/new-year-2027';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { fetchAccountSecurity, markAppPromptSeen, snoozeRecoveryCodesReminder, type AuthUser } from '@/api/auth';
import { shouldOpenAppPrompt } from '@/features/room/room-cta';
import { readOpenInAppSignals, shouldOfferOpenInApp } from '@/platform/open-in-app';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { createLogger, errorContext } from '@/shared/log';
import { readStorage, writeStorage } from '@/shared/storage';
import { shouldShowRecoveryCodesReminder } from './account-security';
import type { SettingsTab } from '../components/settings/types';

export type SecurityHighlight = 'recovery-codes' | 'password' | null;

const log = createLogger('lobby');
const NEW_YEAR_SEEN_KEY = `voiceroom.eventSeen.${NEW_YEAR_2027_ID}`;

export function useAccountPrompts(options: {
  /** The account; the app prompt is decided per account by the API. */
  user: () => AuthUser | null;
  /** A call is joining or live: the app prompt must not cover it. */
  voiceActive: () => boolean;
  /** A lobby dialog of its own (the new room) is open: the app prompt waits for it. */
  lobbyDialogOpen: () => boolean;
  onToast: (message: string, options?: { variant?: 'error' }) => void;
}) {
  const settingsOpen = ref(false);
  const settingsTab = ref<SettingsTab>('profile');
  const securityHighlight = ref<SecurityHighlight>(null);
  const recoveryCodesReminder = ref(false);
  const loginAlertOpen = ref(false);
  const whatsNewOpen = ref(false);
  const appPromptOpen = ref(false);
  const appearance = useAppearanceStore();
  const started = ref(false);
  const newYearSeen = ref(readStorage(NEW_YEAR_SEEN_KEY) === '1');
  const lobbyBusy = computed(
    () => settingsOpen.value || loginAlertOpen.value || whatsNewOpen.value || options.lobbyDialogOpen()
  );
  const newYearOpen = computed(
    () =>
      started.value &&
      Boolean(options.user()) &&
      appearance.newYearEventActive &&
      !newYearSeen.value &&
      !lobbyBusy.value &&
      !appPromptOpen.value &&
      !options.voiceActive()
  );

  function syncNewYearSeen(event: StorageEvent): void {
    if (event.key === NEW_YEAR_SEEN_KEY && event.newValue === '1') newYearSeen.value = true;
  }

  function closeNewYear(): void {
    newYearSeen.value = true;
    writeStorage(NEW_YEAR_SEEN_KEY, '1');
  }

  // The desktop app exists for Windows and macOS browsers only.
  const appPromptAvailable = ref(false);
  const appPromptDone = ref(false);

  // Whether the prompt may show now. Once it opened it stays until closed, whatever else opens after.
  const appPromptWanted = computed(() => {
    const user = options.user();
    if (appPromptDone.value || !user) return false;
    return shouldOpenAppPrompt({
      appAvailable: appPromptAvailable.value,
      hasUsedDesktopApp: user.hasUsedDesktopApp,
      appPromptSeen: user.appPromptSeen,
      otherDialogOpen: lobbyBusy.value || newYearOpen.value,
      voiceActive: options.voiceActive()
    });
  });
  watch(
    appPromptWanted,
    (wanted) => {
      if (wanted) appPromptOpen.value = true;
    },
    { immediate: true }
  );

  /** Runs once the lobby is mounted (reads the browser and the account's security). */
  function start(): void {
    started.value = true;
    appPromptAvailable.value = shouldOfferOpenInApp(readOpenInAppSignals());
    void refreshRecoveryCodesReminder();
  }

  const openSettings = (): void => {
    settingsTab.value = 'profile';
    settingsOpen.value = true;
  };

  // Something offered hats («Выбрать шапку»): the profile settings open and the hat section scrolls itself into view.
  const hatSection = useHatSectionStore();
  watch(
    () => hatSection.pending,
    (pending) => {
      if (pending) openSettings();
    },
    { immediate: true }
  );

  const openSecuritySettings = (highlight: SecurityHighlight = null): void => {
    securityHighlight.value = highlight;
    settingsTab.value = 'security';
    settingsOpen.value = true;
  };

  const openPrivacySettings = (): void => {
    settingsTab.value = 'privacy';
    settingsOpen.value = true;
  };

  const openAppearanceSettings = (): void => {
    settingsTab.value = 'appearance';
    settingsOpen.value = true;
  };

  const closeSettings = (): void => {
    settingsOpen.value = false;
    securityHighlight.value = null;
    hatSection.consume();
    // Codes may have been created meanwhile.
    void refreshRecoveryCodesReminder();
  };

  const refreshRecoveryCodesReminder = async (): Promise<void> => {
    try {
      recoveryCodesReminder.value = shouldShowRecoveryCodesReminder(await fetchAccountSecurity());
    } catch {
      // The reminder is optional; keep whatever was shown.
    }
  };

  const snoozeRecoveryCodes = async (): Promise<void> => {
    recoveryCodesReminder.value = false;
    try {
      await snoozeRecoveryCodesReminder();
    } catch {
      options.onToast(t('Не удалось отложить напоминание'), { variant: 'error' });
    }
  };

  const closeAppPrompt = (): void => {
    appPromptOpen.value = false;
    appPromptDone.value = true;
    void markAppPromptSeen().catch((error: unknown) => log.warn('app prompt was not recorded', errorContext(error)));
  };

  return {
    settingsOpen,
    settingsTab,
    securityHighlight,
    recoveryCodesReminder,
    loginAlertOpen,
    whatsNewOpen,
    newYearOpen,
    closeNewYear,
    syncNewYearSeen,
    appPromptOpen,
    start,
    openSettings,
    openSecuritySettings,
    openPrivacySettings,
    openAppearanceSettings,
    closeSettings,
    refreshRecoveryCodesReminder,
    snoozeRecoveryCodes,
    closeAppPrompt
  };
}

export type AccountPrompts = ReturnType<typeof useAccountPrompts>;
