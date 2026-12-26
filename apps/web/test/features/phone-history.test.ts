// The history entries of a phone's screens: Back closes the screen, and a screen closed from its
// own button takes its entry with it.

import { isRecord } from '@voiceroom/shared/guards';
import { createRouter, createWebHistory, type Router } from 'vue-router';
import { afterEach, expect, test, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { followPhoneHistory } from '../../src/features/home/model/use-phone-history.ts';

let stop = (): void => {};
afterEach(() => {
  stop();
  window.history.replaceState(null, '', '/app');
});

async function start() {
  window.history.replaceState(null, '', '/app');
  const router: Router = createRouter({
    history: createWebHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
  });
  await router.push('/app');
  const screen = ref<string | null | undefined>(null);
  const close = vi.fn(() => {
    screen.value = null;
  });
  stop = followPhoneHistory({ screen: () => screen.value, close }, router);
  return { screen, close, router };
}

const address = () => `${window.location.pathname}${window.location.search}`;
/** The router's own index of the entry shown. */
const position = (): unknown => {
  const history: { readonly state: unknown } = window.history;
  const state = history.state;
  return isRecord(state) ? state.position : null;
};

test('a conversation gets an entry, and Back returns to the list', async () => {
  const { screen, close } = await start();

  screen.value = 'dm:bob';
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));
  window.history.back();
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(address()).toBe('/app');
});

test('one entry serves every screen, and closing it from the page goes back', async () => {
  const { screen } = await start();
  const list = position();
  if (typeof list !== 'number') throw new Error('no history position');

  screen.value = 'search';
  await vi.waitFor(() => expect(position()).toBe(list + 1));
  screen.value = 'dm:bob';
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));
  expect(position()).toBe(list + 1);

  screen.value = null;
  await vi.waitFor(() => expect(position()).toBe(list));
  expect(address()).toBe('/app');
});

test('turning the phone keeps the open conversation, and Back still closes it', async () => {
  const { screen, close } = await start();
  screen.value = 'dm:bob';
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));

  screen.value = undefined;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(address()).toBe('/app?dm=bob');
  expect(close).not.toHaveBeenCalled();

  screen.value = 'dm:bob';
  await new Promise((resolve) => setTimeout(resolve, 50));
  window.history.back();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(address()).toBe('/app');
});

test('a conversation the page was reloaded in keeps the list as the entry below', async () => {
  const { screen, close, router } = await start();
  await router.push('/app?dm=bob');
  const opened = position();
  stop();
  stop = followPhoneHistory({ screen: () => screen.value, close }, router);
  screen.value = 'dm:bob';
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(position()).toBe(opened);

  window.history.back();
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(address()).toBe('/app');
});

test('a screen opened while the previous one is still closing stays open', async () => {
  const { screen, close } = await start();
  screen.value = 'dm:bob';
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));

  screen.value = null;
  await nextTick();
  screen.value = 'dm:eve';
  await vi.waitFor(() => expect(address()).toBe('/app?dm=eve'));
  expect(screen.value).toBe('dm:eve');
  expect(close).not.toHaveBeenCalled();
});
