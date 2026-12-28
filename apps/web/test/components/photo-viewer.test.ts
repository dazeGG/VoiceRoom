import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import { fireEvent, render, screen, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import PhotoViewer from '@/shared/chat/PhotoViewer.vue';
import { instanceOf } from '../helpers/assert';
import { stubMatchMedia } from '../helpers/match-media';
import { stubOverlayDom } from '../helpers/overlay-dom';

async function openViewer() {
  stubOverlayDom();
  const close = vi.fn();
  render(PhotoViewer, {
    props: {
      items: [
        {
          id: 'photo',
          messageId: 'message',
          src: '/photo.jpg',
          downloadHref: '/photo.jpg',
          sender: 'Ada',
          time: '12:00'
        }
      ],
      startId: 'photo',
      quickReactions: [],
      reactionsOf: () => [],
      canReply: false,
      onClose: close
    },
    global: { plugins: [createPinia()] }
  });
  await nextTick();
  const image = instanceOf(document.querySelector('.photo-viewer__image'), HTMLImageElement, 'photo');
  const stage = instanceOf(image.parentElement, HTMLElement, 'photo stage');
  return { close, image, stage };
}

const pointer = { isPrimary: true, pointerId: 1, pointerType: 'touch', button: 0, clientX: 100 };

afterEach(() => {
  vi.unstubAllGlobals();
});

test('the photo follows a short drag immediately and settles in place on release', async () => {
  const { close, image, stage } = await openViewer();
  await fireEvent.pointerDown(stage, { ...pointer, clientY: 100 });
  await fireEvent.pointerMove(stage, { ...pointer, clientY: 140 });
  expect(image.style.transform).toBe('translate(0px, 40px)');
  expect(image.classList.contains('photo-viewer__image--settling')).toBe(false);

  await fireEvent.pointerUp(stage, { ...pointer, clientY: 140 });
  expect(image.style.transform).toBe('');
  expect(image.classList.contains('photo-viewer__image--settling')).toBe(true);
  expect(close).not.toHaveBeenCalled();
});

test('a completed swipe leaves the photo on screen to animate and closes without a transition event', async () => {
  stubMatchMedia([]);
  const { close, image, stage } = await openViewer();
  await fireEvent.pointerDown(stage, { ...pointer, clientY: 100 });
  await fireEvent.pointerMove(stage, { ...pointer, clientY: 230 });
  expect(stage.querySelector('img')?.style.transform).toBe('translate(0px, 130px)');
  await fireEvent.pointerUp(stage, { ...pointer, clientY: 230 });
  await nextTick();
  expect(image.classList.contains('photo-viewer__image--closing')).toBe(true);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

test('reduced motion closes a completed swipe immediately', async () => {
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  const { close, stage } = await openViewer();
  await fireEvent.pointerDown(stage, { ...pointer, clientY: 100 });
  await fireEvent.pointerMove(stage, { ...pointer, clientY: 230 });
  expect(stage.querySelector('img')?.style.transform).toBe('translate(0px, 130px)');
  await fireEvent.pointerUp(stage, { ...pointer, clientY: 230 });
  expect(close).toHaveBeenCalledOnce();
});
