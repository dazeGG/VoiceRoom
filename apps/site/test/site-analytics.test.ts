import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SITE_ANALYTICS_PAGES } from '@voiceroom/shared/contracts/metrics';
import { loadSiteAnalytics } from '../public/site-analytics-loader.js';
import { publicPage, sourceBucket, startSiteAnalytics } from '../public/site-analytics/tracker.js';
import { SITEMAP_PAGES, START_ROOM_HREF } from '../src/site.ts';

test('only canonical public pages and coarse host categories are recognized', () => {
  assert.deepEqual(SITEMAP_PAGES.map(({ path }) => path).sort(), [...SITE_ANALYTICS_PAGES].sort());
  assert.equal(publicPage('/r/invite-secret', '/'), null);
  assert.equal(publicPage('/download.html', '/download'), '/download');
  assert.equal(publicPage('/download/private', '/download'), null);
  assert.equal(publicPage('/404', undefined), null);
  assert.equal(sourceBucket('', 'example.test'), 'direct');
  assert.equal(sourceBucket('https://www.example.test/r/invite?secret=yes', 'example.test'), 'internal');
  assert.equal(sourceBucket('https://search.yandex.ru/path?q=secret', 'example.test'), 'search');
  assert.equal(sourceBucket('https://t.me/private/group#session', 'example.test'), 'social');
  assert.equal(sourceBucket('https://t.me.example.net', 'example.test'), 'other');
  assert.equal(sourceBucket('malformed/token?query=secret', 'example.test'), 'other');
});

test('DNT and GPC prevent tracker loading and newly enabled GPC prevents sending a click', async (t) => {
  class Link {
    readonly attribute: string;
    readonly url: URL;
    constructor(attribute: string, href: string) {
      this.attribute = attribute;
      this.url = new URL(href, location);
    }
    get origin() {
      return this.url.origin;
    }
    get pathname() {
      return this.url.pathname;
    }
    get search() {
      return this.url.search;
    }
    closest() {
      return this;
    }
    hasAttribute(attribute: string) {
      return this.attribute === attribute;
    }
  }
  const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'Element');
  Object.defineProperty(globalThis, 'Element', { value: Link, configurable: true });
  t.after(() => {
    if (originalElement) Object.defineProperty(globalThis, 'Element', originalElement);
    else Reflect.deleteProperty(globalThis, 'Element');
  });
  const click = (attribute: string, href = '/', button = 0) => {
    const event = new Event(button ? 'auxclick' : 'click', { cancelable: true });
    Object.defineProperty(event, 'button', { value: button });
    Object.defineProperty(event, 'target', { value: new Link(attribute, href) });
    assert.equal(document.dispatchEvent(event), true, 'the tracker lets the link navigate');
  };
  const requests: { input: string; options: RequestInit | undefined }[] = [];
  const location = new URL('https://example.test/download?raw=private#token');
  const stored = new Map<string, string>();
  const document = Object.assign(new EventTarget(), {
    referrer: 'https://t.me/private-room?private=1#token',
    body: { dataset: { analyticsPage: '/download' } }
  });
  const browser = {
    navigator: { doNotTrack: '1', globalPrivacyControl: false },
    document,
    location,
    crypto: { randomUUID },
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value)
    },
    async fetch(input: RequestInfo | URL, options?: RequestInit) {
      assert.ok(typeof input === 'string');
      requests.push({ input, options });
      throw new Error('offline');
    }
  };
  const load = t.mock.fn(async () => ({ startSiteAnalytics }));
  await loadSiteAnalytics(browser, load);
  browser.navigator.doNotTrack = '0';
  browser.navigator.globalPrivacyControl = true;
  await loadSiteAnalytics(browser, load);
  assert.equal(load.mock.callCount(), 0);
  browser.navigator.globalPrivacyControl = false;
  await loadSiteAnalytics(browser, async () => {
    browser.navigator.globalPrivacyControl = true;
    return { startSiteAnalytics };
  });
  assert.equal(requests.length, 0);
  browser.navigator.globalPrivacyControl = false;
  await loadSiteAnalytics(browser, load);
  click('data-build-link');
  click('data-browser-cta');
  click('', START_ROOM_HREF);
  click('', `${START_ROOM_HREF}&test=1`, 1);
  click('', START_ROOM_HREF, 2);
  click('', '/app');
  click('', `https://elsewhere.test${START_ROOM_HREF}`);
  click('data-unrelated');
  browser.navigator.globalPrivacyControl = true;
  click('data-build-link');
  assert.equal(requests.length, 5);
  for (const [index, event] of ['pageview', 'download', 'open_in_browser', 'create_room', 'create_room'].entries()) {
    const request: (typeof requests)[number] | undefined = requests[index];
    assert.ok(request);
    assert.equal(request.input, '/site-analytics/collect');
    assert.equal(request.options?.credentials, 'omit');
    assert.equal(request.options?.referrerPolicy, 'no-referrer');
    assert.equal(request.options?.keepalive, true);
    const body = request.options?.body;
    assert.ok(typeof body === 'string');
    const payload: unknown = JSON.parse(body);
    const first = stored.values().next().value;
    assert.ok(first);
    const key: unknown = JSON.parse(first);
    assert.ok(key && typeof key === 'object' && 'id' in key && typeof key.id === 'string');
    assert.deepEqual(payload, { page: '/download', source: 'social', event, visit: key.id });
  }
});
