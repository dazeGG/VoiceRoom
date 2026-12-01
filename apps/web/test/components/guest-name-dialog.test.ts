// The name a guest gives before entering a room: under the button, one line
// says which terms they accept and links the personal data policy. It informs;
// a call needs no consent, so the only box is «Запомнить имя», ticked.

import { fireEvent, screen, within } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { nextTick } from 'vue';
import { useLocaleStore } from '@/shared/i18n';
import RoomOverlays from '@/features/room/components/RoomOverlays.vue';
import { useGuestNameUiStore } from '@voiceroom/call/engine/core/guest-name-ui.store';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { renderWithApp } from '../helpers/render';

test('the guest name dialog links the terms and the personal data policy; its only box remembers the name', async () => {
  const view = await renderWithApp(RoomOverlays);
  useGuestNameUiStore(view.pinia).open = true;
  const dialog = await screen.findByRole('dialog', { name: 'Как вас зовут?' });
  const terms = within(dialog).getByRole('link', { name: 'Пользовательское соглашение' });
  const privacy = within(dialog).getByRole('link', { name: 'Политике обработки персональных данных' });
  expect(terms.getAttribute('href')).toMatch(/\/terms$/);
  expect(privacy.getAttribute('href')).toMatch(/\/privacy$/);
  expect(within(dialog).getByRole('checkbox', { name: 'Запомнить имя' }).getAttribute('aria-checked')).toBe('true');
  expect(within(dialog).getByRole('button', { name: 'Войти' })).toBeTruthy();
  const rawName = 'Алиса {p0} Élodie';
  await fireEvent.update(within(dialog).getByRole('textbox'), rawName);
  for (const [locale, title, termsName, privacyName, action] of [
    ['en', 'What is your name?', 'User Agreement', 'Personal data processing policy', 'Join'],
    [
      'fr',
      'Quel est ton nom ?',
      "Contrat d'utilisation",
      'Politique de traitement des données personnelles',
      'Rejoindre'
    ]
  ] as const) {
    await useLocaleStore(view.pinia).select(locale);
    await nextTick();
    expect(screen.getByRole('dialog', { name: title })).toBe(dialog);
    expect(within(dialog).getByRole('link', { name: termsName }).getAttribute('href')).toMatch(/\/terms$/);
    expect(within(dialog).getByRole('link', { name: privacyName }).getAttribute('href')).toMatch(/\/privacy$/);
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: action })).toBeTruthy();
    expect(within(dialog).getByDisplayValue(rawName)).toBeTruthy();
    expect(useGuestNameUiStore(view.pinia).inputValue).toBe(rawName);
  }
});

test('a remembered guest enters without the dialog; an unticked box keeps the name out of the browser', async () => {
  const view = await renderWithApp(RoomOverlays);
  await useLocaleStore(view.pinia).select('ru');
  await installWebCallPortsForTest();
  const names = await import('@voiceroom/call/engine/ui/names');
  const ui = useGuestNameUiStore(view.pinia);
  localStorage.setItem('voice-room:name', 'Алиса');
  expect(await names.requestGuestNameForRoom()).toBe('Алиса');
  expect(ui.open).toBe(false);

  localStorage.removeItem('voice-room:name');
  const asked = names.requestGuestNameForRoom();
  expect(ui.open).toBe(true);
  const dialog = await screen.findByRole('dialog', { name: 'Как вас зовут?' });
  await fireEvent.update(within(dialog).getByRole('textbox'), 'Боб');
  await fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Запомнить имя' }));
  await fireEvent.submit(within(dialog).getByRole('textbox').closest('form') ?? dialog);
  expect(await asked).toBe('Боб');
  expect(localStorage.getItem('voice-room:name')).toBeNull();

  const askedAgain = names.requestGuestNameForRoom();
  const reopened = await screen.findByRole('dialog', { name: 'Как вас зовут?' });
  expect(within(reopened).getByRole('checkbox', { name: 'Запомнить имя' }).getAttribute('aria-checked')).toBe('true');
  await fireEvent.update(within(reopened).getByRole('textbox'), 'Боб');
  await fireEvent.submit(within(reopened).getByRole('textbox').closest('form') ?? reopened);
  expect(await askedAgain).toBe('Боб');
  expect(localStorage.getItem('voice-room:name')).toBe('Боб');
});

test('an unremembered entry preserves a name saved in another tab while the prompt is open', async () => {
  const view = await renderWithApp(RoomOverlays);
  await useLocaleStore(view.pinia).select('ru');
  await installWebCallPortsForTest();
  const names = await import('@voiceroom/call/engine/ui/names');
  localStorage.removeItem('voice-room:name');
  const asked = names.requestGuestNameForRoom();
  localStorage.setItem('voice-room:name', 'Алиса');
  const dialog = await screen.findByRole('dialog', { name: 'Как вас зовут?' });
  await fireEvent.update(within(dialog).getByRole('textbox'), 'Боб');
  await fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Запомнить имя' }));
  await fireEvent.submit(within(dialog).getByRole('textbox').closest('form') ?? dialog);
  expect(await asked).toBe('Боб');
  expect(localStorage.getItem('voice-room:name')).toBe('Алиса');
  localStorage.removeItem('voice-room:name');
});
