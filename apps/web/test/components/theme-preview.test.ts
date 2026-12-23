import { render } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import ThemePreview from '@/shared/theme/ThemePreview.vue';

const seed: ThemeSeed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };

function rootOf(props: { seed: ThemeSeed; size: 'card' | 'large'; themeClass?: string }) {
  const view = render(ThemePreview, { props });
  const root = view.container.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new Error('no preview');
  return { view, root };
}

test('paints itself from the seed and leaves the page alone', () => {
  const { root } = rootOf({ seed, size: 'card' });
  for (const [name, value] of Object.entries(themeVariables(seed))) {
    if (name.startsWith('--vr-')) expect(root.style.getPropertyValue(name)).toBe(value);
  }
  expect(document.documentElement.getAttribute('style')).toBeNull();
  expect(document.body.getAttribute('style')).toBeNull();
  expect(root.getAttribute('aria-hidden')).toBe('true');
});

test('repaints when the seed changes', async () => {
  const { view, root } = rootOf({ seed, size: 'large' });
  await view.rerender({ seed: { ...seed, accent: '#66d5f7', radius: 0 } });
  expect(root.style.getPropertyValue('--vr-accent')).toBe('#66d5f7');
  expect(root.style.getPropertyValue('--theme-preview-radius')).toBe('0');
});

test('an unchanged standard theme is painted by its class, not by variables', () => {
  const { root } = rootOf({ seed: { ...seed, radius: 10 }, size: 'card', themeClass: 'theme--graphite-ice' });
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(root.style.getPropertyValue('--vr-accent')).toBe('');
  expect(root.style.getPropertyValue('--vr-bg')).toBe('');
});

test('only the large picture has names and the chat', () => {
  expect(rootOf({ seed, size: 'card' }).root.textContent).not.toContain('Комната Саши');
  const large = rootOf({ seed, size: 'large' }).root.textContent;
  for (const text of ['Комната Саши', 'Алина', 'Вы', 'Чат', 'Кто сегодня играет?', 'Сейчас зайду']) {
    expect(large).toContain(text);
  }
});
