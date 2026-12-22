const VISIT_KEY = 'vr-site-analytics-visit';
const IDLE_MS = 30 * 60 * 1000;
const SEARCH_HOSTS = ['google.com', 'google.ru', 'yandex.ru', 'ya.ru', 'bing.com', 'duckduckgo.com'];
const SOCIAL_HOSTS = ['vk.com', 't.me', 'telegram.org', 'discord.com', 'discord.gg', 'reddit.com', 'youtube.com'];

/**
 * @typedef {{
 *   document: {body: {dataset: DOMStringMap}, referrer: string, addEventListener: EventTarget['addEventListener']},
 *   location: Pick<Location, 'pathname' | 'hostname' | 'origin'>,
 *   sessionStorage: Pick<Storage, 'getItem' | 'setItem'>,
 *   crypto: Pick<Crypto, 'randomUUID'>,
 *   fetch: typeof fetch
 * }} TrackerBrowser
 * @typedef {import('@voiceroom/shared/contracts/metrics').SiteAnalyticsIntake} SiteAnalyticsIntake
 */

/** @param {string} referrer @param {string} hostname @returns {SiteAnalyticsIntake['source']} */
export function sourceBucket(referrer, hostname) {
  if (!referrer) return 'direct';
  try {
    const { hostname: host, protocol } = new URL(referrer);
    if (protocol !== 'https:' && protocol !== 'http:') return 'other';
    /** @param {string} domain */
    const matches = (domain) => host === domain || host.endsWith(`.${domain}`);
    if (matches(hostname)) return 'internal';
    if (SEARCH_HOSTS.some(matches)) return 'search';
    if (SOCIAL_HOSTS.some(matches)) return 'social';
  } catch {
    // Malformed referrers have the same treatment as unrecognized sites.
  }
  return 'other';
}

/** @param {string} pathname @param {string | undefined} canonical */
export function publicPage(pathname, canonical) {
  return canonical && pathname.replace(/(?:\.html|\/$)/, '') === canonical.replace(/\/$/, '') ? canonical : null;
}

/** @param {TrackerBrowser} browser @param {() => boolean} allowed */
export function startSiteAnalytics(browser, allowed) {
  const { document, location } = browser;
  const page = publicPage(location.pathname, document.body.dataset.analyticsPage);
  if (!page || !allowed()) return;
  const source = sourceBucket(document.referrer, location.hostname);
  /** @type {{id: string, at: number} | null} */
  let visit = null;
  try {
    /** @type {unknown} */
    const saved = JSON.parse(browser.sessionStorage.getItem(VISIT_KEY) ?? 'null');
    if (
      saved && typeof saved === 'object' && 'id' in saved && typeof saved.id === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(saved.id) &&
      'at' in saved && typeof saved.at === 'number'
    ) visit = { id: saved.id, at: saved.at };
  } catch {
    // In-memory correlation still works on this page if storage is blocked.
  }

  /** @param {SiteAnalyticsIntake['event']} event */
  function send(event) {
    if (!allowed()) return;
    try {
      const now = Date.now();
      const id = visit && visit.at <= now && now - visit.at < IDLE_MS ? visit.id : browser.crypto.randomUUID();
      visit = { id, at: now };
      try {
        browser.sessionStorage.setItem(VISIT_KEY, JSON.stringify(visit));
      } catch {
        // A storage failure must not stop page-local counting.
      }
      void browser
        .fetch('/site-analytics/collect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ page, source, event, visit: id }),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          keepalive: true,
          priority: 'low'
        })
        .catch(() => {});
    } catch {
      // Analytics never owns navigation.
    }
  }

  send('pageview');
  /** @param {Event} event */
  const trackClick = (event) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (link?.origin === location.origin && link.pathname === '/app' && new URLSearchParams(link.search).get('start') === 'room') {
      send('create_room');
    } else if (link?.hasAttribute('data-build-link')) send('download');
    else if (link?.hasAttribute('data-browser-cta')) send('open_in_browser');
  };
  document.addEventListener('click', trackClick);
  document.addEventListener('auxclick', (event) => {
    if ('button' in event && event.button === 1) trackClick(event);
  });
}
