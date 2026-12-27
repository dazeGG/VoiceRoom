import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { readStorage, writeStorage } from '@/shared/storage';

export const PHONE_TEXT_SIZE_MIN = 14;
export const PHONE_TEXT_SIZE_MAX = 22;
export const PHONE_TEXT_SIZE_DEFAULT = 16;
export const PHONE_TEXT_SIZE_STORAGE_KEY = 'voiceroom.phoneTextSize';

function clamp(size: number): number {
  if (!Number.isFinite(size)) return PHONE_TEXT_SIZE_DEFAULT;
  return Math.min(PHONE_TEXT_SIZE_MAX, Math.max(PHONE_TEXT_SIZE_MIN, Math.round(size)));
}

export const usePhoneTextSizeStore = defineStore('phone-text-size', () => {
  const saved = readStorage(PHONE_TEXT_SIZE_STORAGE_KEY);
  const size = ref(clamp(saved?.trim() ? Number(saved) : PHONE_TEXT_SIZE_DEFAULT));
  const style = computed(() => ({ '--phone-message-text-size': `${size.value}px` }));

  function setSize(value: number): void {
    size.value = clamp(value);
    writeStorage(PHONE_TEXT_SIZE_STORAGE_KEY, String(size.value));
  }

  return { size, style, setSize };
});
