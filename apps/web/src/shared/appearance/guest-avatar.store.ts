import { defineStore } from 'pinia';
import { ref } from 'vue';
import { readStorage, removeStorage, writeStorage } from '@/shared/storage';
import {
  GUEST_AVATAR_ACCENT_PATTERN,
  GUEST_AVATAR_MAX_LENGTH,
  GUEST_AVATAR_PATTERN
} from '@voiceroom/shared/contracts/realtime';

const KEY = 'voice-room:guest-avatar';
const ACCENT_KEY = 'voice-room:guest-avatar-accent';
const IMAGE_DATA_URL = new RegExp(GUEST_AVATAR_PATTERN);
const ACCENT = new RegExp(GUEST_AVATAR_ACCENT_PATTERN);

export function validGuestAvatar(value: string): boolean {
  return value.length <= GUEST_AVATAR_MAX_LENGTH && IMAGE_DATA_URL.test(value);
}

export function readGuestAvatar(): string {
  const saved = readStorage(KEY);
  return saved && validGuestAvatar(saved) ? saved : '';
}

export function readGuestAvatarAccent(): string {
  const saved = readStorage(ACCENT_KEY);
  return saved && ACCENT.test(saved) ? saved : '';
}

export const useGuestAvatarStore = defineStore('guest-avatar', () => {
  const avatar = ref(readGuestAvatar());

  function setAvatar(value: string, accent: string | null = null): void {
    avatar.value = validGuestAvatar(value) ? value : '';
    if (avatar.value) writeStorage(KEY, avatar.value);
    else removeStorage(KEY);
    if (avatar.value && accent && ACCENT.test(accent)) writeStorage(ACCENT_KEY, accent);
    else removeStorage(ACCENT_KEY);
  }

  return { avatar, setAvatar };
});
