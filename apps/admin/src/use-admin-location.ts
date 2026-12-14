import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { isLegacyPath, locationFromPath, pathOf, type AdminLocation } from './tabs.ts';

export function useAdminLocation() {
  function read(): AdminLocation {
    const { pathname, search, hash } = window.location;
    const next = locationFromPath(pathname, search);
    if (next.tab === 'calls' && /^\/rooms(?:\/|$)/.test(pathname)) {
      const params = new URLSearchParams(search);
      if (next.historyRoomId) params.delete('roomId');
      const query = params.size ? `?${params}` : '';
      window.history.replaceState(null, '', pathOf(next) + query + hash);
    }
    if (isLegacyPath(pathname)) window.history.replaceState(null, '', pathOf(next) + search + hash);
    return next;
  }
  const location = shallowRef(read());
  const onPop = () => {
    location.value = read();
  };

  onMounted(() => window.addEventListener('popstate', onPop));
  onBeforeUnmount(() => window.removeEventListener('popstate', onPop));

  function go(next: AdminLocation, replace = false): void {
    const path = pathOf(next);
    if (window.location.pathname !== path) {
      if (replace) window.history.replaceState(null, '', path);
      else window.history.pushState(null, '', path);
    }
    location.value = next;
  }

  return { location, go };
}
