// What the lobby asks of the account outside its main views: the settings
// dialog (and which tab), the recovery-codes reminder, the sign-in alert,
// release and holiday announcements, and the one-time desktop app prompt.

import { t } from '@/shared/i18n';
import { computed, ref, watch } from 'vue';
import { NEW_YEAR_2027_ID } from '@voiceroom/shared/new-year-2027';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import {
  fetchAccountSecurity,
  markAppPromptSeen,
  snoozeRecoveryCodesReminder,
  type AuthUser,
  type RecoveryCodesStatus
} from '@/api/auth';
import { useCallFeedbackStore } from '@/features/call-feedback/call-feedback.store';
import { useRBetaStore } from '@/features/r-beta/r-beta.store';
import { shouldOpenAppPrompt } from '@/features/room/room-cta';
import { readOpenInAppSignals, shouldOfferOpenInApp } from '@/platform/open-in-app';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { declineInstall } from '@/shared/install-offer';
import { createLogger, errorContext } from '@/shared/log';
import { readStorage, writeStorage } from '@/shared/storage';
import { shouldShowRecoveryCodesReminder } from './account-security';
import { LOBBY_GREETING_STORAGE_PREFIX, lobbyGreetingDue, markLobbyGreetingShown } from './new-year-greeting';
import { usePushNotificationsStore } from './push-notifications.store';
import { duePushPrompt, snoozePushPrompt, type PushPromptKind } from './push-prompt';
import type { PhoneScreenName } from './phone-screens';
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
  phoneSettings?: { active: () => boolean; open: (name: PhoneScreenName) => void; busy: () => boolean };
  onToast: (message: string, options?: { variant?: 'error' }) => void;
}) {
  const settingsOpen = ref(false);
  const settingsTab = ref<SettingsTab>('profile');
  const securityHighlight = ref<SecurityHighlight>(null);
  const recoveryCodesReminder = ref(false);
  const recoveryCodes = ref<RecoveryCodesStatus>();
  const loginAlertOpen = ref(false);
  const whatsNewOpen = ref(false);
  const appPromptOpen = ref(false);
  const pushPrompt = ref<PushPromptKind | null>(null);
  const push = usePushNotificationsStore();
  const appearance = useAppearanceStore();
  const rBeta = useRBetaStore();
  const started = ref(false);
  const newYearSeen = ref(readStorage(NEW_YEAR_SEEN_KEY) === '1');
  const lobbyBusy = computed(
    () =>
      settingsOpen.value ||
      options.phoneSettings?.busy() ||
      loginAlertOpen.value ||
      whatsNewOpen.value ||
      rBeta.busy ||
      options.lobbyDialogOpen()
  );
  // The greeting of 1 January goes before every other prompt: while it is owed they wait.
  const greetingDue = ref(false);
  const greetingShown = ref(false);
  const greetingOpen = computed(() => greetingShown.value && greetingDue.value && !options.voiceActive());
  const greetingWanted = computed(
    () =>
      greetingDue.value &&
      !greetingShown.value &&
      !options.voiceActive() &&
      !lobbyBusy.value &&
      !appPromptOpen.value &&
      !pushPrompt.value
  );

  function closeGreeting(): void {
    greetingDue.value = false;
  }

  const newYearOpen = computed(
    () =>
      started.value &&
      !greetingDue.value &&
      Boolean(options.user()) &&
      appearance.newYearEventActive &&
      !newYearSeen.value &&
      !lobbyBusy.value &&
      !appPromptOpen.value &&
      !pushPrompt.value &&
      !options.voiceActive()
  );

  function syncNewYearSeen(event: StorageEvent): void {
    if (event.key === NEW_YEAR_SEEN_KEY && event.newValue === '1') newYearSeen.value = true;
    // Shown in another tab: this one does not repeat it, unless it is already on screen.
    if (event.key?.startsWith(LOBBY_GREETING_STORAGE_PREFIX) && !greetingShown.value) greetingDue.value = false;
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
      otherDialogOpen: lobbyBusy.value || newYearOpen.value || greetingDue.value,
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

  // Once it opened it stays until closed, like the app prompt; only a call takes the screen from it.
  // One answer per visit: the permission prompt does not follow a declined install at once.
  const feedback = useCallFeedbackStore();
  const pushPromptAnswered = ref(false);
  const pushPromptWanted = computed(() => {
    const busy = lobbyBusy.value || newYearOpen.value || greetingDue.value || appPromptOpen.value;
    const asked = pushPromptAnswered.value || feedback.call !== null || feedback.thanked;
    return started.value && options.user() && !busy && !asked && !options.voiceActive() ? duePushPrompt(push) : null;
  });
  watch(pushPromptWanted, (wanted) => {
    if (wanted) pushPrompt.value ??= wanted;
  });
  watch(
    () => options.voiceActive(),
    (active) => {
      if (active) pushPrompt.value = null;
    }
  );

  function closePushPrompt(): void {
    if (pushPrompt.value === 'permission') snoozePushPrompt();
    else if (pushPrompt.value) declineInstall();
    pushPromptAnswered.value = true;
    pushPrompt.value = null;
  }

  watch(greetingWanted, (wanted) => {
    const user = options.user();
    if (!wanted || !user) return;
    // Asked again: midnight may have been met in a call since the lobby opened.
    if (!lobbyGreetingDue(user.id)) {
      greetingDue.value = false;
      return;
    }
    markLobbyGreetingShown(user.id);
    greetingShown.value = true;
  });

  /** Runs once the lobby is mounted (reads the browser and the account's security). */
  function start(): void {
    const user = options.user();
    greetingDue.value = Boolean(user) && lobbyGreetingDue(user?.id ?? '');
    started.value = true;
    appPromptAvailable.value = shouldOfferOpenInApp(readOpenInAppSignals());
    void refreshRecoveryCodesReminder();
  }

  const openSettings = (tab?: SettingsTab): void => {
    if (options.user() && options.phoneSettings?.active()) {
      options.phoneSettings.open(tab === 'app' ? 'about' : !tab || tab === 'hotkeys' ? 'settings' : tab);
      return;
    }
    settingsTab.value = tab ?? 'profile';
    settingsOpen.value = true;
  };

  // Something offered hats («Выбрать шапку»): the profile settings open and the hat section scrolls itself into view.
  const hatSection = useHatSectionStore();
  const openSecuritySettings = (highlight: SecurityHighlight = null): void => {
    securityHighlight.value = highlight;
    if (highlight === 'password' && options.user() && options.phoneSettings?.active()) {
      options.phoneSettings.open('password');
    } else openSettings('security');
  };

  const openPrivacySettings = (): void => {
    openSettings('privacy');
  };

  const openAppearanceSettings = (): void => {
    openSettings('appearance');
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
      const security = await fetchAccountSecurity();
      recoveryCodes.value = security.recoveryCodes;
      recoveryCodesReminder.value = shouldShowRecoveryCodesReminder(security);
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

  watch(
    () => hatSection.pending,
    (pending) => {
      if (!pending) return;
      if (options.user() && options.phoneSettings?.active()) {
        options.phoneSettings.open('hats');
        hatSection.consume();
      } else openSettings();
    },
    { immediate: true }
  );

  return {
    settingsOpen,
    settingsTab,
    securityHighlight,
    recoveryCodesReminder,
    recoveryCodes,
    loginAlertOpen,
    whatsNewOpen,
    greetingDue,
    greetingOpen,
    closeGreeting,
    newYearOpen,
    closeNewYear,
    syncNewYearSeen,
    appPromptOpen,
    pushPrompt,
    closePushPrompt,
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
