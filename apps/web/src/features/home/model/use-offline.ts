// Whether messages cannot go out right now: the browser says there is no
// network, or the realtime socket was lost and is not back yet.

import { computed, onScopeDispose, ref } from 'vue';
import { getAppRealtime } from '@/api/realtime';

export function useOffline() {
  // `navigator.onLine` is not reactive: the events say when to read it again.
  const changes = ref(0);
  const connected = ref(true);
  const update = (): void => void (changes.value += 1);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  const stop = getAppRealtime().onStateChange((value) => (connected.value = value));
  onScopeDispose(() => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
    stop();
  });
  return computed(() => (changes.value >= 0 && navigator.onLine === false) || !connected.value);
}
