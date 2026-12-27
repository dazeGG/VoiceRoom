// "What's new" runs like stories: slides turn on their own, hold while the
// reader points at them, wait behind a more urgent dialog, and each release is
// recorded as seen however the dialog closes.

import { fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi, type MockInstance } from 'vitest';
import { defineComponent, h, ref, type VNode } from 'vue';
import { Dialog } from '@voiceroom/ui-kit/components';
import { WHATS_NEW_RELEASE } from '@/shared/whats-new-release';
import WhatsNewDialog from '@/features/home/components/WhatsNewDialog.vue';
import { WHATS_NEW_SLIDE_MS, type WhatsNewAction, type WhatsNewSlides } from '@/features/home/model/whats-new';
import { stubFetch } from '../fixtures/fetch';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

// The story machinery is tested on slides of its own: two clips and a still, the last without an action.
const slides: WhatsNewSlides = [
  { video: '/whats-new/test/a.mp4', poster: '/whats-new/test/a.webp', alt: 'Clip A', title: 'Title A', text: 'Text A' },
  {
    video: '/whats-new/test/b.mp4',
    poster: '/whats-new/test/b.webp',
    alt: 'Clip B',
    title: 'Title B',
    text: 'Text B',
    action: 'hats'
  },
  { poster: '/whats-new/test/c.webp', alt: 'Still C', title: 'Title C', text: 'Text C' }
];

let playVideo: MockInstance<HTMLMediaElement['play']>;
let pauseVideo: MockInstance<HTMLMediaElement['pause']>;

beforeEach(() => {
  stubMatchMedia();
  playVideo = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  pauseVideo = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});

function stubRelease(lastSeen: string | null) {
  return stubFetch({
    'GET /api/auth/whats-new': { body: { ok: true, whatsNew: { lastSeen } } },
    'POST /api/auth/whats-new/seen': {
      body: { ok: true, whatsNew: { lastSeen: WHATS_NEW_RELEASE } }
    }
  });
}

function host(render: () => VNode[]) {
  return defineComponent({ setup: () => render });
}

const title = () => document.querySelector('.stories__title')?.textContent;
const runningFill = () => document.querySelector('.stories__fill--run');

function currentVideo(label: string): HTMLVideoElement {
  const video = screen.getByLabelText(label);
  if (!(video instanceof HTMLVideoElement)) throw new Error('Expected the slide video');
  return video;
}

test('each clip slide shows a single labeled, muted, inline and looping video with its poster', async () => {
  stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog');
  // Others (the VoiceRoom R invitation) must see that this window covers the page.
  expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
  for (const [i, slide] of slides.entries()) {
    if (i > 0) await userEvent.keyboard('{ArrowRight}');
    if (!slide.video) continue;
    const video = currentVideo(slide.alt);
    expect(document.querySelectorAll('video')).toHaveLength(1);
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(video.preload).toBe('auto');
    expect(video.getAttribute('src')).toBe(slide.video);
    expect(video.getAttribute('poster')).toBe(slide.poster);
  }
});

test('a slide without a clip shows its picture and its time still runs once the picture is loaded', async () => {
  stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog');
  await userEvent.keyboard('{ArrowRight}{ArrowRight}');
  const picture = screen.getByRole('img', { name: 'Still C' });
  expect(picture.getAttribute('src')).toBe('/whats-new/test/c.webp');
  expect(document.querySelector('video')).toBeNull();
  const fill = runningFill();
  expect(fill?.classList.contains('stories__fill--paused')).toBe(true);
  await fireEvent.load(picture);
  expect(fill?.classList.contains('stories__fill--paused')).toBe(false);
});

test('reduced motion keeps the poster visible and the slides turn by hand', async () => {
  stubRelease(null);
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog');
  const first = slides[0];
  const video = currentVideo(first.alt);
  expect(video.autoplay).toBe(false);
  expect(video.hasAttribute('src')).toBe(false);
  expect(video.getAttribute('poster')).toBe(first.poster);
  expect(playVideo).not.toHaveBeenCalled();
  expect(runningFill()).toBeNull();

  await userEvent.keyboard('{ArrowRight}');
  expect(title()).toBe(slides.at(1)?.title);
});

test('the story counts every slide and does not turn back from the first', async () => {
  stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog', { name: slides[0].title });
  expect(screen.getByText(`Что нового в VoiceRoom · 1 из ${slides.length}`)).toBeTruthy();
  await userEvent.keyboard('{ArrowLeft}');
  expect(title()).toBe(slides[0].title);
});

test('progress waits for playback and hover holds the slide while the clip keeps playing', async () => {
  stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  const first = slides[0];
  const dialog = await screen.findByRole('dialog', { name: first.title });
  expect(document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent).toBe(first.text);

  const video = currentVideo(first.alt);
  const fill = runningFill();
  if (!(fill instanceof HTMLElement)) throw new Error('Expected the story progress');
  expect(fill.style.animationDuration).toBe(`${WHATS_NEW_SLIDE_MS}ms`);
  expect(fill.classList.contains('stories__fill--paused')).toBe(true);
  await fireEvent.playing(video);
  expect(fill.classList.contains('stories__fill--paused')).toBe(false);

  await fireEvent.pointerEnter(dialog, { pointerType: 'mouse' });
  expect(pauseVideo).not.toHaveBeenCalled();
  expect(video.autoplay).toBe(true);
  expect(fill.classList.contains('stories__fill--paused')).toBe(true);
  await fireEvent.pointerLeave(dialog, { pointerType: 'mouse' });
  expect(playVideo.mock.contexts).toEqual([video]);
  expect(fill.classList.contains('stories__fill--paused')).toBe(false);

  await fireEvent.animationEnd(fill);
  expect(title()).toBe(slides.at(1)?.title);
});

test('focusing a control holds the slide while the clip keeps playing', async () => {
  stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog');
  const video = currentVideo(slides[0].alt);
  await fireEvent.playing(video);
  await fireEvent.focusIn(screen.getByRole('button', { name: 'Далее' }));
  expect(pauseVideo).not.toHaveBeenCalled();
  expect(video.autoplay).toBe(true);
  expect(runningFill()?.classList.contains('stories__fill--paused')).toBe(true);
});

test('the story waits behind a more urgent dialog and tells the lobby when it is up', async () => {
  stubRelease(null);
  const onOpenChange = vi.fn();
  const view = await renderWithApp(WhatsNewDialog, {
    props: { slides, paused: true, onOpenChange }
  });
  await vi.waitFor(() => expect(document.querySelector('.stories__fill')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();

  await view.rerender({ slides, paused: false, onOpenChange });
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
});

test('Escape closes it and records the release as seen', async () => {
  const { calls } = stubRelease(null);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await screen.findByRole('dialog');

  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() =>
    expect(calls.find((call) => call.url === '/api/auth/whats-new/seen')).toMatchObject({
      method: 'POST',
      body: { release: WHATS_NEW_RELEASE }
    })
  );
});

async function goToSlideWith(action: WhatsNewAction): Promise<void> {
  const target = slides.findIndex((slide) => slide.action === action);
  expect(target).toBeGreaterThan(0);
  for (let i = 0; i < target; i += 1) await userEvent.keyboard('{ArrowRight}');
  expect(title()).toBe(slides.at(target)?.title);
}

test('the hats slide closes the story and asks the lobby to open the hat section', async () => {
  const { calls } = stubRelease(null);
  const onAct = vi.fn();
  await renderWithApp(WhatsNewDialog, { props: { slides, onAct } });
  await screen.findByRole('dialog');
  await goToSlideWith('hats');

  await userEvent.click(screen.getByRole('button', { name: 'Выбрать шапку' }));
  expect(onAct).toHaveBeenCalledExactlyOnceWith('hats');
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(calls.filter((call) => call.url === '/api/auth/whats-new/seen')).toHaveLength(1));
});

test('a release already seen is not shown', async () => {
  stubRelease(WHATS_NEW_RELEASE);
  await renderWithApp(WhatsNewDialog, { props: { slides } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('reverse Tab from the focused final slide stays inside the modal', async () => {
  stubRelease(null);
  const Host = host(() => [h('button', 'Background action'), h(WhatsNewDialog, { slides })]);
  await renderWithApp(Host);
  const dialog = await screen.findByRole('dialog');
  await vi.waitFor(() => expect(document.activeElement).toBe(dialog.querySelector('.stories__stage')));
  for (let i = 1; i < slides.length; i += 1) await userEvent.keyboard('{ArrowRight}');
  await userEvent.tab({ shift: true });
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test('pausing for a real dialog does not mark seen and appearance receives final focus', async () => {
  const { calls } = stubRelease(null);
  const urgent = ref(false);
  const appearance = ref(false);
  const Host = host(() => [
    h(WhatsNewDialog, { slides, paused: urgent.value, onAct: () => (appearance.value = true) }),
    h(Dialog, { open: urgent.value, title: 'Urgent', onClose: () => (urgent.value = false) }),
    h(Dialog, { open: appearance.value, title: 'Appearance', onClose: () => (appearance.value = false) })
  ]);
  await renderWithApp(Host);
  await screen.findByRole('dialog');
  urgent.value = true;
  const urgentDialog = await screen.findByRole('dialog', { name: 'Urgent' });
  await vi.waitFor(() => expect(urgentDialog.contains(document.activeElement)).toBe(true));
  expect(calls.filter((call) => call.url === '/api/auth/whats-new/seen')).toHaveLength(0);
  await userEvent.keyboard('{Escape}');
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('.stories__stage')));
  await goToSlideWith('hats');
  await userEvent.click(screen.getByRole('button', { name: 'Выбрать шапку' }));
  const settings = await screen.findByRole('dialog', { name: 'Appearance' });
  await vi.waitFor(() => expect(settings.contains(document.activeElement)).toBe(true));
  expect(calls.filter((call) => call.url === '/api/auth/whats-new/seen')).toHaveLength(1);
});

test.each([false, true])(
  'slides and the overlay close without transition events (reduced motion: %s)',
  async (reduced) => {
    stubRelease(null);
    if (reduced) stubMatchMedia(['(prefers-reduced-motion: reduce)']);
    await renderWithApp(WhatsNewDialog, { props: { slides }, global: { stubs: { transition: false } } });
    const firstDialog = await screen.findByRole('dialog');
    const first = firstDialog.querySelector<HTMLElement>('.stories__slide');
    if (!first) throw new Error('Expected the first slide');
    first.style.transitionDuration = '0.12s';
    first.style.transitionDelay = '0s';
    first.style.transitionProperty = 'opacity';
    await fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    expect(first.isConnected).toBe(!reduced);
    if (!reduced) expect(first.hasAttribute('inert')).toBe(true);
    await screen.findByText('Title B');
    expect(first.isConnected).toBe(false);

    const dialog = screen.getByRole('dialog');
    const overlay = dialog.closest<HTMLElement>('.stories__overlay');
    if (!overlay) throw new Error('Expected the story overlay');
    overlay.style.transitionDuration = '0.12s';
    overlay.style.transitionDelay = '0s';
    overlay.style.transitionProperty = 'opacity';
    await fireEvent.click(screen.getByRole('button', { name: 'Пропустить' }));
    expect(overlay.isConnected).toBe(!reduced);
    if (!reduced) expect(overlay.hasAttribute('inert')).toBe(true);
    await vi.waitFor(() => expect(overlay.isConnected).toBe(false));
  }
);
