// The notification permission can be changed in the browser's site settings or
// the phone's, where no request of ours reports it.

/** Calls back whenever it may have changed, a return to the page included; returns what stops that. */
export function watchNotificationPermission(changed: () => void): () => void {
  let stopped = false;
  let status: PermissionStatus | undefined;
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') changed();
  };
  window.addEventListener('focus', changed);
  document.addEventListener('visibilitychange', onVisibility);
  // Chrome's site settings open over the page, which then stays visible.
  void navigator.permissions
    ?.query({ name: 'notifications' })
    .then((result) => {
      if (stopped) return;
      status = result;
      status.addEventListener('change', changed);
    })
    .catch(() => {});
  return () => {
    stopped = true;
    window.removeEventListener('focus', changed);
    document.removeEventListener('visibilitychange', onVisibility);
    status?.removeEventListener('change', changed);
  };
}
