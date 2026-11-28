import { t } from '@voiceroom/ui-kit/i18n';
import { useGuestNameUiStore } from '../core/guest-name-ui.store';
import { getNameStatusView, useStartUiStore } from '../core/start-ui.store';
import { state } from '../core/room-runtime.store';
import { showToast } from './toast';
import { cleanDisplayName } from '../core/utils';
import { DISPLAY_NAME_STORAGE_KEY, readStorage, removeStorage, writeStorage } from '../core/storage';

let pendingGuestNamePromise: Promise<string> | null = null;
let resolvePendingGuestName: ((name: string) => void) | null = null;
let rejectPendingGuestName: (() => void) | null = null;

export function getDisplayName(): string {
  return state.savedName || t('Гость');
}

export function saveStartName(event: Event): void {
  event.preventDefault();
  saveNameFromValue(useStartUiStore().nameInput);
}

function saveNameFromValue(rawValue: string): string {
  const name = cleanDisplayName(rawValue);
  if (!name) {
    showToast(t('Введите имя'));
    return '';
  }

  persistName(name);
  updateNameStatuses(name);
  showToast(t('Имя сохранено'));
  return name;
}

export function handleGuestNameSubmit(event: Event): void {
  event.preventDefault();

  const name = cleanDisplayName(useGuestNameUiStore().inputValue);
  if (!name) {
    useGuestNameUiStore().setError(() => t('Введите имя, чтобы войти в комнату'));
    showToast(t('Введите имя'));
    return;
  }

  if (useGuestNameUiStore().remember) persistName(name);
  else useSessionName(name);
  setGuestNameDialogOpen(false);
  const resolve = resolvePendingGuestName;
  clearPendingGuestNameRequest();
  resolve?.(name);
}

export function clearGuestNameError(): void {
  useGuestNameUiStore().error = '';
}

// A guest who asked to be remembered enters with that name and is not asked again.
export function requestGuestNameForRoom(): Promise<string> {
  if (pendingGuestNamePromise) return pendingGuestNamePromise;
  const remembered = cleanDisplayName(readStorage(DISPLAY_NAME_STORAGE_KEY));
  if (remembered) {
    persistName(remembered);
    return Promise.resolve(remembered);
  }

  useGuestNameUiStore().inputValue = state.savedName;
  useGuestNameUiStore().remember = true;
  useGuestNameUiStore().error = '';
  setGuestNameDialogOpen(true);

  pendingGuestNamePromise = new Promise((resolve, reject) => {
    resolvePendingGuestName = resolve;
    rejectPendingGuestName = () => reject(new Error('Guest name request cancelled'));
  });
  return pendingGuestNamePromise;
}

function clearPendingGuestNameRequest(): void {
  pendingGuestNamePromise = null;
  resolvePendingGuestName = null;
  rejectPendingGuestName = null;
}

export function resetGuestNameDialog(): void {
  if (!pendingGuestNamePromise) {
    setGuestNameDialogOpen(false);
    return;
  }

  const reject = rejectPendingGuestName;
  clearPendingGuestNameRequest();
  setGuestNameDialogOpen(false);
  reject?.();
}

function setGuestNameDialogOpen(open: boolean): void {
  useGuestNameUiStore().open = open;
}

export function persistName(name: string): void {
  state.savedName = name;
  // A name saved elsewhere (the guest name dialog) fills an empty start form.
  if (!useStartUiStore().nameInput) useStartUiStore().nameInput = name;
  writeStorage(DISPLAY_NAME_STORAGE_KEY, name);
  updateNameStatuses(name);
}

// The name for this visit only: the browser forgets it, so the next room asks again.
function useSessionName(name: string): void {
  state.savedName = name;
  removeStorage(DISPLAY_NAME_STORAGE_KEY);
  updateNameStatuses(name);
}

export function requireSavedName(currentName = state.savedName): boolean {
  const cleaned = cleanDisplayName(currentName);

  if (!state.savedName) {
    showToast(t('Сначала сохраните имя'));
    return false;
  }

  if (cleaned && cleaned !== state.savedName) {
    showToast(t('Сохраните новое имя'));
    return false;
  }

  updateNameStatuses(cleaned || state.savedName);
  return true;
}

export function updateNameStatuses(currentName = state.savedName): void {
  const cleaned = cleanDisplayName(currentName);
  const view = getNameStatusView(cleaned, state.savedName);
  useStartUiStore().setSavedNameStatus(() => getNameStatusView(cleaned, state.savedName).text);
  useStartUiStore().savedNameState = view.state;
}
