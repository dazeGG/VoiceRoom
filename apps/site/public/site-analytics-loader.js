/** @param {{doNotTrack?: string | number | null, globalPrivacyControl?: boolean, msDoNotTrack?: string | number}} navigator
 * @param {{doNotTrack?: string | number}} window
 */
export function allowsSiteAnalytics(navigator, window) {
  /** @param {unknown} value */
  const enabled = (value) => value === '1' || value === 'yes' || value === 1;
  return (
    navigator.globalPrivacyControl !== true &&
    ![navigator.doNotTrack, navigator.msDoNotTrack, window.doNotTrack].some(enabled)
  );
}

/** @param {import('./site-analytics/tracker.js').TrackerBrowser & {navigator: Parameters<typeof allowsSiteAnalytics>[0], doNotTrack?: string | number}} browser
 * @param {() => Promise<Pick<typeof import('./site-analytics/tracker.js'), 'startSiteAnalytics'>>} load
 */
export async function loadSiteAnalytics(browser, load) {
  const allowed = () => allowsSiteAnalytics(browser.navigator, browser);
  if (!allowed()) return;
  try {
    const tracker = await load();
    if (allowed()) tracker.startSiteAnalytics(browser, allowed);
  } catch {
    // The site is fully usable when analytics is turned off or unreachable.
  }
}

if (typeof window !== 'undefined') {
  void loadSiteAnalytics(window, () => import(new URL('/site-analytics/tracker.js', window.location.origin).href));
}
