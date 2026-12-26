import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { beforeEach, expect, test, vi } from 'vitest';
import PhoneAppearanceSettings from '@/features/home/components/phone/settings/PhoneAppearanceSettings.vue';
import { useLeaveGuard } from '@/features/home/model/use-leave-guard';
import { PHONE_TEXT_SIZE_STORAGE_KEY, usePhoneTextSizeStore } from '@/shared/chat/phone-text-size.store';
import { useThemeStore } from '@/shared/theme/theme.store';
import { stubMatchMedia } from '../helpers/match-media';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

beforeEach(() => {
  localStorage.clear();
  stubOverlayDom();
  stubMatchMedia();
});

test('phone chat text size is bounded, device-local, and defaults to 16', () => {
  const size = usePhoneTextSizeStore(createPinia());
  expect(size.size).toBe(16);
  size.setSize(300);
  expect(size.size).toBe(22);
  expect(usePhoneTextSizeStore(createPinia()).size).toBe(22);
  size.setSize(0);
  expect(size.size).toBe(14);
  size.setSize(Number.NaN);
  expect(size.size).toBe(16);
  localStorage.setItem(PHONE_TEXT_SIZE_STORAGE_KEY, 'unreadable');
  expect(usePhoneTextSizeStore(createPinia()).size).toBe(16);
});

test('appearance changes the preview size and can choose, add and delete a theme', async () => {
  const { pinia } = await renderWithApp(PhoneAppearanceSettings);
  const theme = useThemeStore(pinia);
  const preview = screen.getByText('Как вам такой размер?').parentElement;
  const slider = screen.getByRole('slider', { name: 'Размер текста в чатах' });
  slider.focus();
  await userEvent.keyboard('{End}');
  expect(preview?.style.getPropertyValue('--phone-message-text-size')).toBe('22px');
  expect(localStorage.getItem(PHONE_TEXT_SIZE_STORAGE_KEY)).toBe('22');

  await userEvent.click(screen.getByRole('radio', { name: /Ice/ }));
  expect(theme.active.id).toBe('graphite-ice');
  await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Название темы' }), 'Моя новая тема');
  await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));
  expect(theme.active.name).toBe('Моя новая тема');
  await userEvent.click(screen.getByRole('button', { name: 'Удалить тему' }));
  expect(screen.queryByRole('radio', { name: 'Моя новая тема' })).toBeNull();
});

test('both the editor and its parent guard protect a dirty theme draft', async () => {
  const advance = vi.fn();
  const stay = vi.fn();
  const Page = defineComponent({
    setup() {
      const guard = useLeaveGuard();
      return () => [
        h(PhoneAppearanceSettings, { onBack: () => guard.leave(advance, stay) }),
        guard.leaving.value ? h('p', 'Shell asks before leaving') : null
      ];
    }
  });
  await renderWithApp(Page);
  await userEvent.click(screen.getByRole('button', { name: 'Настроить' }));
  const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Название темы' });
  await userEvent.type(name, ' draft');

  await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
  let prompt = within(await screen.findByRole('dialog', { name: 'Отменить изменения темы?' }));
  await userEvent.click(prompt.getByRole('button', { name: 'Продолжить редактирование' }));
  expect(name.value).toMatch(/draft$/);
  await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
  prompt = within(await screen.findByRole('dialog', { name: 'Отменить изменения темы?' }));
  await userEvent.click(prompt.getByRole('button', { name: 'Отменить изменения' }));
  expect(await screen.findByRole('button', { name: 'Настроить' })).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: 'Настроить' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Название темы' }), ' draft');
  await userEvent.click(screen.getByRole('button', { name: 'Назад' }));
  expect(await screen.findByText('Shell asks before leaving')).toBeTruthy();
  expect(advance).not.toHaveBeenCalled();
});
