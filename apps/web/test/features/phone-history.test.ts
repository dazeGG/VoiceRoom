// The history entries of a phone's screens: Back closes the screen, and a screen closed from its
// own button takes its entry with it.

import { isRecord } from '@voiceroom/shared/guards';
import { createRouter, createWebHistory, type Router } from 'vue-router';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from '@testing-library/vue';
import { defineComponent, h, nextTick, ref } from 'vue';
import { useUnsavedDraft } from '@/features/home/model/use-leave-guard';
import { followPhoneHistory, usePhoneScreenHistory } from '../../src/features/home/model/use-phone-history.ts';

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

function mountAccountStack(router: Router, portrait = ref(true), dirty = ref(false)) {
  function Draft(): null {
    useUnsavedDraft(() => dirty.value);
    return null;
  }
  const result: { stack?: ReturnType<typeof usePhoneScreenHistory> } = {};
  const page = render(
    defineComponent({
      setup() {
        result.stack = usePhoneScreenHistory(
          router,
          () => portrait.value,
          () => {}
        );
        return () => h(Draft);
      }
    })
  );
  if (!result.stack) throw new Error('missing phone stack');
  return { ...result.stack, unmount: () => page.unmount() };
}

test('nested account screens survive rotation and reload and back or forward moves one level', async () => {
  const { router } = await start();
  const portrait = ref(true);
  let page = mountAccountStack(router, portrait);
  page.openScreen('microphone');
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'sound', 'microphone']));
  portrait.value = false;
  await nextTick();
  expect(page.screens.value).toEqual(['settings', 'sound', 'microphone']);
  portrait.value = true;
  await nextTick();
  page.unmount();
  stop();
  router.options.history.destroy();
  const reloadedRouter = createRouter({
    history: createWebHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
  });
  await reloadedRouter.push(address());
  page = mountAccountStack(reloadedRouter, portrait);
  expect(page.screens.value).toEqual(['settings', 'sound', 'microphone']);

  window.history.back();
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'sound']));
  page.closeScreen();
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings']));
  window.history.forward();
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'sound']));
  reloadedRouter.options.history.destroy();
});

test('a pasted screen address builds its parent entries before going back', async () => {
  const { router } = await start();
  await router.replace('/app?phone=settings.security.password');
  const page = mountAccountStack(router);
  await vi.waitFor(() => expect(router.options.history.state.back).toBe('/app?phone=settings.security'));
  window.history.back();
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'security']));
  window.history.back();
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings']));
});

test('jumping from a nested account screen replaces its forward history with the chat', async () => {
  const { router, screen } = await start();
  const page = mountAccountStack(router);
  page.openScreen('about');
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'about']));
  page.leaveScreens(() => (screen.value = 'dm:bob'));
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));
  screen.value = null;
  await vi.waitFor(() => expect(address()).toBe('/app'));
  expect(page.screens.value).toEqual([]);
  window.history.forward();
  await vi.waitFor(() => expect(address()).toBe('/app?dm=bob'));
  expect(page.screens.value).toEqual([]);
});

test('browser back respects the unsaved theme draft before changing levels', async () => {
  const { router } = await start();
  const dirty = ref(false);
  const page = mountAccountStack(router, ref(true), dirty);
  page.openScreen('appearance');
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings', 'appearance']));
  dirty.value = true;
  window.history.back();
  await vi.waitFor(() => expect(page.leaving.value).toBeDefined());
  page.answerLeave(false);
  await vi.waitFor(() => expect(address()).toBe('/app?phone=settings.appearance'));
  expect(page.screens.value).toEqual(['settings', 'appearance']);
  window.history.back();
  await vi.waitFor(() => expect(page.leaving.value).toBeDefined());
  page.answerLeave(true);
  await vi.waitFor(() => expect(page.screens.value).toEqual(['settings']));
});
