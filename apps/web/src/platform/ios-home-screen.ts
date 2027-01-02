// iPhones and iPads give Web Push only to a site opened from the home screen
// (iOS 16.4 and later). In a browser tab there is no PushManager at all.

export function isIos(): boolean {
  const { userAgent, platform, maxTouchPoints } = window.navigator;
  // An iPad asking for desktop sites reports itself as a Mac with a touch screen.
  return /iphone|ipad|ipod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
}

/** Whether this is an iOS browser tab, where push needs the site on the home screen first. */
export function pushNeedsHomeScreen(): boolean {
  if (typeof window === 'undefined' || !isIos() || Reflect.has(window, 'PushManager')) return false;
  return !window.matchMedia('(display-mode: standalone)').matches;
}
