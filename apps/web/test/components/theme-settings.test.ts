// The theme list and editor in «Внешний вид», driven as a person would.
import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { GRAPHITE_BACKGROUND, tintBackground, toOklch, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AppearanceSettings from '@/features/home/components/settings/AppearanceSettings.vue';
import SettingsDialog from '@/features/home/components/settings/SettingsDialog.vue';
import SettingsModal from '@/features/home/components/SettingsModal.vue';
import { encodeTheme } from '@/shared/theme/theme-code';
import { DEFAULT_THEME, THEMES_STORAGE_KEY, useThemeStore } from '@/shared/theme/theme.store';
import { stubFetch } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { settle, stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

const SUNSET_CODE = 'VR-21K5W-ZYF6T-78J48';
const sunset: ThemeSeed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };
const NEWER_CODE = 'VR-5228M-CVAZE-30D1W';
const BROKEN_CODE = 'VR-21K5W-ZYF6T-78J4';
const ICE = '#66d5f7';
const VIOLET = '#b8a1ff';

beforeEach(() => {
  stubOverlayDom();
  stubMatchMedia();
});

afterEach(() => {
  vi.restoreAllMocks();
  useThemeStore().setGlobalCss('');
  useThemeStore().select(DEFAULT_THEME);
  localStorage.clear();
});

/** What the whole app is painted with; empty while a standard theme's class paints it. */
function painted(name: '--vr-accent' | '--vr-bg' | '--radius-10'): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name);
}

async function show() {
  const view = await renderWithApp(AppearanceSettings);
  const store = useThemeStore();
  return { view, store };
}

const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => userEvent.click(button(name));
const radio = (name: RegExp) => screen.getByRole('radio', { name });
const toggle = () => screen.getByRole('switch', { name: 'Подстроить интерфейс под акцент' });
const codeField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Код темы' });
const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Название темы' });
const accentSwatch = () => screen.getByRole('button', { name: /^Акцент: / });
const backgroundSwatch = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Фон: #/ });
const radius = () => screen.getByRole('slider', { name: 'Скругление' });
const heading = (name: string) => screen.getByRole('heading', { name, level: 3 });

async function typeCode(code: string): Promise<void> {
  await userEvent.clear(codeField());
  await userEvent.type(codeField(), code);
}

async function pickAccent(preset: string): Promise<void> {
  await userEvent.click(accentSwatch());
  await userEvent.click(await screen.findByRole('button', { name: preset }));
  await userEvent.click(accentSwatch());
}

function addOwn(name = 'Закат', seed = sunset): void {
  useThemeStore().add({ name, seed, css: '' });
}

test('the list shows every theme and the row of the one that is on', async () => {
  const { store } = await show();
  expect(screen.getAllByRole('radio').map((item) => item.textContent?.trim())).toEqual([
    'Graphite Volt',
    'Graphite Ice',
    'Graphite Coral'
  ]);
  expect(button('Добавить')).toBeTruthy();
  const row = within(screen.getByRole('region', { name: 'Выбранная тема' }));
  expect(row.getByText(encodeTheme(store.active.seed))).toBeTruthy();
  expect(row.queryByRole('button', { name: 'Удалить тему' })).toBeNull();
  expect(row.queryByRole('button', { name: 'Вернуть исходную' })).toBeNull();
  expect(screen.queryByText(/Тема хранится только на этом устройстве/)).toBeNull();

  await userEvent.click(radio(/Ice/));
  expect(store.active.id).toBe('graphite-ice');
  expect(row.getByText(encodeTheme(store.active.seed))).toBeTruthy();
});

test('an own theme gets its caption and can be deleted, brought back and left deleted', async () => {
  await show();
  addOwn();
  await settle();
  expect(radio(/Закат/).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText(/Тема хранится только на этом устройстве/)).toBeTruthy();

  await press('Удалить тему');
  expect(screen.queryByRole('radio', { name: /Закат/ })).toBeNull();
  expect(screen.getByText('Тема «Закат» удалена')).toBeTruthy();
  expect(document.activeElement).toBe(button('Вернуть'));

  await press('Вернуть');
  expect(radio(/Закат/).getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(radio(/Закат/));
  expect(screen.queryByText('Тема «Закат» удалена')).toBeNull();

  await press('Удалить тему');
  await userEvent.click(radio(/Coral/));
  expect(screen.queryByText('Тема «Закат» удалена')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Вернуть' })).toBeNull();
});

test('a deleted theme comes back to its old place', async () => {
  const { store } = await show();
  addOwn('Первая');
  addOwn('Вторая');
  store.select(store.themes.find(({ name }) => name === 'Первая')?.id ?? '');
  await settle();
  await press('Удалить тему');
  await press('Вернуть');
  expect(store.themes.slice(3).map(({ name }) => name)).toEqual(['Первая', 'Вторая']);
});

test('a new theme starts from the accent and radius of the one that is on, on graphite', async () => {
  const { store } = await show();
  addOwn('Основа', { accent: ICE, background: '#1d1222', radius: 4, overrides: { online: '#ff0000' } });
  await settle();
  await press('Добавить');

  expect(document.activeElement).toBe(heading('Добавить тему'));
  expect(accentSwatch().getAttribute('aria-label')).toBe(`Акцент: ${ICE}`);
  expect(backgroundSwatch().getAttribute('aria-label')).toBe(`Фон: ${GRAPHITE_BACKGROUND}`);
  expect(screen.getByText('4 px')).toBeTruthy();
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  expect(nameField().value).toBe('');
  expect(nameField().placeholder).toBe('Моя тема');
  expect(codeField().value).toBe('');
  expect(screen.queryByText('Название и CSS останутся прежними')).toBeNull();
  expect(painted('--vr-bg')).toBe(GRAPHITE_BACKGROUND);

  await press('Добавить');
  expect(store.active).toMatchObject({
    name: 'Моя тема',
    standard: false,
    css: '',
    seed: { accent: ICE, background: GRAPHITE_BACKGROUND, radius: 4, overrides: {} }
  });
  expect(document.activeElement).toBe(radio(/Моя тема/));
  expect(localStorage.getItem(THEMES_STORAGE_KEY)).toContain('Моя тема');
});

test('a code is applied by the button or Enter and keeps the name and the CSS', async () => {
  await show();
  await press('Добавить');
  await userEvent.type(nameField(), 'Вечер');

  await typeCode(SUNSET_CODE.toLowerCase());
  expect(backgroundSwatch().getAttribute('aria-label')).toBe(`Фон: ${GRAPHITE_BACKGROUND}`);
  await press('Применить код');
  expect(screen.getByText('Цвета и скругление взяты из кода')).toBeTruthy();
  expect(codeField().value).toBe(SUNSET_CODE);
  expect(nameField().value).toBe('Вечер');
  expect(accentSwatch().getAttribute('aria-label')).toBe(`Акцент: ${sunset.accent}`);
  expect(screen.getByText('14 px')).toBeTruthy();
  expect(painted('--vr-bg')).toBe(sunset.background);

  await typeCode(`${encodeTheme({ ...sunset, radius: 2 })}{Enter}`);
  expect(screen.getByText('2 px')).toBeTruthy();
});

test('an unreadable code is reported on apply, not while typing', async () => {
  await show();
  await press('Добавить');

  await typeCode(BROKEN_CODE);
  expect(screen.queryByText(/Не удалось прочитать код/)).toBeNull();
  await press('Применить код');
  expect(screen.getByText('Не удалось прочитать код, проверьте, что он скопирован целиком')).toBeTruthy();
  expect(codeField().getAttribute('aria-invalid')).toBe('true');

  await userEvent.type(codeField(), '8');
  expect(screen.queryByText(/Не удалось прочитать код/)).toBeNull();

  await typeCode(`${NEWER_CODE}{Enter}`);
  expect(screen.getByText('Не удалось прочитать код, обновите VoiceRoom')).toBeTruthy();
});

test('saving applies a code that was only typed, and a bad one blocks it', async () => {
  const { store } = await show();
  await press('Добавить');

  await typeCode(BROKEN_CODE);
  await press('Добавить');
  expect(heading('Добавить тему')).toBeTruthy();
  expect(screen.getByText(/проверьте, что он скопирован целиком/)).toBeTruthy();
  expect(document.activeElement).toBe(codeField());
  expect(store.themes).toHaveLength(3);

  await typeCode(SUNSET_CODE);
  await press('Добавить');
  expect(store.active.seed).toEqual(sunset);
});

test('the switch tints the background after the accent and gives the previous one back', async () => {
  await show();
  await press('Добавить');
  await typeCode(`${SUNSET_CODE}{Enter}`);
  expect(toggle().getAttribute('aria-checked')).toBe('false');

  await userEvent.click(toggle());
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  expect(backgroundSwatch().disabled).toBe(true);
  expect(painted('--vr-bg')).toBe(tintBackground(sunset.accent));

  await pickAccent('Зелёный');
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  expect(painted('--vr-bg')).toBe(tintBackground('#5fe0b0'));

  await userEvent.click(toggle());
  expect(backgroundSwatch().disabled).toBe(false);
  expect(painted('--vr-bg')).toBe(sunset.background);
});

test('switching the tint off without an earlier background falls back to graphite', async () => {
  await show();
  addOwn('Тон', { accent: ICE, background: tintBackground(ICE), radius: 10, overrides: {} });
  await settle();
  await press('Настроить');
  expect(toggle().getAttribute('aria-checked')).toBe('true');

  await userEvent.click(toggle());
  expect(backgroundSwatch().getAttribute('aria-label')).toBe(`Фон: ${GRAPHITE_BACKGROUND}`);
  // An Ice accent on graphite is the Ice theme itself, painted by its class.
  expect(document.documentElement.classList.contains('theme--graphite-ice')).toBe(true);
});

test('every colour can be set by hand and returned to auto', async () => {
  const { store } = await show();
  await press('Добавить');
  await press('Все цвета');
  expect(screen.getAllByText('Авто')).toHaveLength(12);

  await userEvent.click(screen.getByRole('button', { name: /^Опасное действие: / }));
  const hex = await screen.findByRole('textbox', { name: 'Код цвета' });
  // A red dark enough to lose the white text on it is out of reach.
  await fireEvent.update(hex, '#c03030');
  await userEvent.click(screen.getByRole('button', { name: /^Опасное действие: / }));
  expect(screen.getByRole('button', { name: 'Все цвета Изменено: 1' })).toBeTruthy();
  expect(screen.getAllByText('Авто')).toHaveLength(11);

  await press('Вернуть авто: Опасное действие');
  expect(screen.getByRole('button', { name: 'Все цвета' })).toBeTruthy();
  expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Опасное действие: /);
  await press('Добавить');
  expect(store.active.seed.overrides).toEqual({});
});

test('a standard theme is edited in place and can be restored', async () => {
  const { store } = await show();
  await press('Настроить');
  expect(document.activeElement).toBe(heading('Graphite Volt'));
  expect(screen.getByText('Название и CSS останутся прежними')).toBeTruthy();
  expect(painted('--vr-accent')).toBe('');

  radius().focus();
  await userEvent.keyboard('{ArrowRight}{ArrowRight}');
  expect(painted('--radius-10')).toBe('12px');
  await press('Сохранить');

  expect(store.themes).toHaveLength(3);
  expect(store.active).toMatchObject({ id: 'graphite-volt', name: 'Graphite Volt', seed: { radius: 12 } });
  expect(document.activeElement).toBe(button('Настроить'));
  expect(screen.getByText(encodeTheme(store.active.seed))).toBeTruthy();

  await press('Вернуть исходную');
  expect(store.active.seed.radius).toBe(10);
  expect(screen.queryByRole('button', { name: 'Вернуть исходную' })).toBeNull();
  expect(document.activeElement).toBe(button('Скопировать код'));
});

test.each([
  ['cancel', () => press('Отмена')],
  ['back', () => press('Назад к темам')]
])('%s drops the draft and returns to the control that opened it', async (_name, leave) => {
  const { store } = await show();
  await press('Добавить');
  await pickAccent('Фиолетовый');
  expect(painted('--vr-accent')).toBe(VIOLET);

  await leave();
  expect(painted('--vr-accent')).toBe('');
  expect(store.themes).toHaveLength(3);
  expect(document.activeElement).toBe(button('Добавить'));

  await press('Настроить');
  await leave();
  expect(document.activeElement).toBe(button('Настроить'));
});

test('unmounting the section drops the draft', async () => {
  const { view } = await show();
  await press('Добавить');
  await pickAccent('Фиолетовый');
  view.unmount();
  expect(painted('--vr-accent')).toBe('');
});

async function openDraftInSettings() {
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить' }));
  await pickAccent('Фиолетовый');
  expect(painted('--vr-accent')).toBe(VIOLET);
}

async function showSettings(props: Record<string, unknown> = {}) {
  stubFetch({});
  return renderWithApp(SettingsDialog, {
    props: {
      tab: 'appearance',
      guest: true,
      user: null,
      notificationUsers: [],
      notificationRooms: [],
      loggingOut: false,
      securityHighlight: null,
      ...props
    }
  });
}

const question = () => screen.queryByRole('alertdialog', { name: 'Закрыть без сохранения?' });
const answer = async (name: 'Остаться' | 'Закрыть') => {
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
  await settle();
};

const closings: [string, () => Promise<unknown>][] = [
  ['the close button', () => press('Закрыть')],
  ['Escape', () => userEvent.keyboard('{Escape}')],
  [
    'a press beside the card',
    async () => {
      const overlay = document.querySelector('.ui-overlay');
      if (!overlay) throw new Error('The settings have no overlay');
      // jsdom has no stylesheet, so the pointer-events rule of the overlay is not applied.
      await userEvent.setup({ pointerEventsCheck: 0 }).click(overlay);
    }
  ]
];

test.each(closings)('%s asks before a changed draft is lost', async (_name, close) => {
  const view = await showSettings();
  await openDraftInSettings();
  await settle();

  await close();
  await settle();
  expect(question()).toBeTruthy();
  expect(view.emitted('close')).toBeUndefined();
  await answer('Остаться');
  expect(question()).toBeNull();
  expect(view.emitted('close')).toBeUndefined();
  expect(heading('Добавить тему')).toBeTruthy();
  expect(painted('--vr-accent')).toBe(VIOLET);

  await close();
  await settle();
  await answer('Закрыть');
  expect(view.emitted('close')).toHaveLength(1);
});

test('another settings section asks, and only an agreement drops the draft', async () => {
  const view = await showSettings();
  await openDraftInSettings();
  await press('Звук');
  await answer('Остаться');
  expect(heading('Добавить тему')).toBeTruthy();
  expect(painted('--vr-accent')).toBe(VIOLET);
  expect(button('Внешний вид').getAttribute('aria-current')).toBeTruthy();

  await press('Звук');
  await answer('Закрыть');
  expect(painted('--vr-accent')).toBe('');
  expect(button('Звук').getAttribute('aria-current')).toBeTruthy();
  expect(view.emitted('close')).toBeUndefined();
  await press('Внешний вид');
  expect(button('Добавить')).toBeTruthy();
});

test('a section chosen from outside asks too', async () => {
  const view = await showSettings();
  await openDraftInSettings();
  await view.rerender({ tab: 'sound' });
  await settle();
  expect(question()).toBeTruthy();
  await answer('Остаться');
  expect(view.emitted('update:tab')?.at(-1)).toEqual(['appearance']);
  expect(heading('Добавить тему')).toBeTruthy();
  expect(painted('--vr-accent')).toBe(VIOLET);
});

test('writing to the developer closes the settings, so it asks first', async () => {
  const view = await showSettings({ guest: false, user: authUser() });
  await openDraftInSettings();
  await press('Написать разработчику');
  expect(view.emitted('writeDeveloper')).toBeUndefined();
  await answer('Закрыть');
  expect(view.emitted('writeDeveloper')).toHaveLength(1);
});

test('signing out does not ask', async () => {
  const view = await showSettings({ guest: false, user: authUser() });
  await openDraftInSettings();
  await userEvent.click(screen.getByRole('button', { name: /^Выйти/ }));
  expect(question()).toBeNull();
  expect(view.emitted('logout')).toHaveLength(1);
});

test.each([
  ['nothing was touched', async () => {}],
  [
    'a change was taken back',
    async () => {
      await userEvent.type(nameField(), 'Закат');
      await userEvent.clear(nameField());
    }
  ]
])('closing does not ask when %s', async (_name, edit) => {
  const view = await showSettings();
  await press('Добавить');
  await edit();
  await press('Закрыть');
  expect(question()).toBeNull();
  expect(view.emitted('close')).toHaveLength(1);
});

test.each([
  ['a name', () => userEvent.type(nameField(), 'Закат')],
  ['a code that was only typed', () => typeCode(SUNSET_CODE)],
  [
    'CSS',
    async () => {
      await press('Свой CSS');
      await fireEvent.update(screen.getByRole('textbox', { name: 'Свой CSS' }), 'body {}');
    }
  ]
])('%s is something to lose', async (_name, edit) => {
  await showSettings();
  await press('Добавить');
  await edit();
  await press('Закрыть');
  expect(question()).toBeTruthy();
});

test.each(['Отмена', 'Назад к темам'])('«%s» is explicit and does not ask', async (name) => {
  await showSettings();
  await openDraftInSettings();
  await press(name);
  expect(question()).toBeNull();
  expect(painted('--vr-accent')).toBe('');
  await press('Звук');
  expect(question()).toBeNull();
});

test.each([
  ['closing the settings', { open: false, user: authUser() }],
  ['signing out', { open: false, user: null }],
  ['another account', { open: true, user: authUser({ id: 'another' }) }]
])('%s drops the draft', async (_name, next) => {
  stubFetch({});
  const view = await renderWithApp(SettingsModal, { props: { open: true, tab: 'appearance', user: authUser() } });
  await openDraftInSettings();
  await view.rerender({ tab: 'appearance', ...next });
  expect(painted('--vr-accent')).toBe('');
  expect(useThemeStore().themes).toHaveLength(3);
});

test('a device that refuses to store keeps the theme for the session and says so', async () => {
  const { view, store } = await show();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  await press('Добавить');
  await press('Добавить');

  expect(store.active.name).toBe('Моя тема');
  expect(view.emitted('toast')).toEqual([['Не удалось сохранить тему на устройстве', { variant: 'error' }]]);
});

test('CSS over one megabyte is not saved and the field says why', async () => {
  const { store } = await show();
  await press('Добавить');
  await press('Свой CSS');
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Свой CSS' });
  // Two bytes a letter: the limit counts bytes, not characters.
  await fireEvent.update(field, 'я'.repeat(500_001));
  expect(screen.getByText('Не удалось сохранить тему, CSS больше 1 МБ')).toBeTruthy();

  await press('Свой CSS');
  await press('Добавить');
  expect(store.themes).toHaveLength(3);
  const shown = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Свой CSS' });
  await vi.waitFor(() => expect(document.activeElement).toBe(shown));

  await fireEvent.update(shown, 'body {}');
  await press('Добавить');
  expect(store.active.css).toBe('body {}');
});

test('the CSS field links to the help page', async () => {
  await show();
  await press('Добавить');
  await press('Свой CSS');
  const link = screen.getByRole('link', { name: 'в справке' });
  expect(link.getAttribute('href')).toBe('https://docs.voiceroom.ru/appearance/custom-css/');
  expect(link.getAttribute('target')).toBe('_blank');
});

test('copying shows a check for a moment, and a failed copy selects the code', async () => {
  const writeText = vi.fn(async () => {});
  await show();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const code = encodeTheme(useThemeStore().active.seed);
  await fireEvent.click(button('Скопировать код'));
  await settle();
  expect(writeText).toHaveBeenCalledWith(code);
  expect(button('Скопировано')).toBeTruthy();

  writeText.mockRejectedValueOnce(new Error('denied'));
  await fireEvent.click(button('Скопировано'));
  await settle();
  expect(screen.getByText('Нажмите Ctrl+C')).toBeTruthy();
  expect(window.getSelection()?.toString()).toBe(code);
});

test('the grid and the editor work from the keyboard', async () => {
  const { store } = await show();
  radio(/Volt/).focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(store.active.id).toBe('graphite-ice');
  await userEvent.tab();
  expect(document.activeElement).toBe(button('Добавить'));
  await userEvent.keyboard('{Enter}');
  expect(document.activeElement).toBe(heading('Добавить тему'));

  await userEvent.tab();
  expect(document.activeElement).toBe(codeField());
  await userEvent.tab();
  expect(document.activeElement).toBe(button('Применить код'));
  await userEvent.tab();
  expect(document.activeElement).toBe(nameField());
  await userEvent.tab();
  expect(document.activeElement).toBe(accentSwatch());
  await userEvent.tab();
  expect(document.activeElement).toBe(toggle());
  await userEvent.keyboard(' ');
  expect(toggle().getAttribute('aria-checked')).toBe('true');
});

test('in safe mode the stored CSS can still be fixed and saved', async () => {
  const { store } = await show();
  store.add({ name: 'Закат', seed: sunset, css: 'body { display: none }' });
  sessionStorage.setItem('voiceroom.theme.safe', '1');
  const stop = store.initTheme();
  try {
    await settle();
    expect(store.safeMode).toBe(true);
    await press('Настроить');
    await press('Свой CSS');
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Свой CSS' });
    expect(field.value).toBe('body { display: none }');

    await fireEvent.update(field, 'body {}');
    await press('Сохранить');
    expect(store.active.css).toBe('body {}');
    expect(store.safeMode).toBe(false);
  } finally {
    stop();
    sessionStorage.clear();
    store.leaveSafeMode();
  }
});

test('a theme deleted in another tab while it was edited is saved as a new one', async () => {
  const { view, store } = await show();
  const stop = store.initTheme();
  try {
    addOwn();
    await settle();
    await press('Настроить');
    await userEvent.type(nameField(), ' 2');
    localStorage.setItem(THEMES_STORAGE_KEY, '[]');
    window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: THEMES_STORAGE_KEY }));
    await settle();

    await press('Сохранить');
    expect(store.themes.slice(3).map(({ name }) => name)).toEqual(['Закат 2']);
    expect(store.active.name).toBe('Закат 2');
    expect(localStorage.getItem(THEMES_STORAGE_KEY)).toContain('Закат 2');
    expect(view.emitted('toast')).toBeUndefined();
  } finally {
    stop();
  }
});

test('the small picture in the editor shows standard colours by their class', async () => {
  const { view } = await show();
  await press('Настроить');
  const picture = () => view.container.querySelector('.theme-editor__preview .theme-preview');
  expect(picture()?.classList.contains('theme--graphite-volt')).toBe(true);
  expect(picture()?.getAttribute('style')).not.toContain('--vr-bg');

  await pickAccent('Фиолетовый');
  expect(picture()?.getAttribute('style')).toContain('--vr-bg');
});

test('in safe mode opening the editor keeps the standard look until something changes', async () => {
  const { store } = await show();
  addOwn();
  sessionStorage.setItem('voiceroom.theme.safe', '1');
  const stop = store.initTheme();
  try {
    await settle();
    await press('Настроить');
    expect(painted('--vr-bg')).toBe('');
  } finally {
    stop();
    sessionStorage.clear();
    store.leaveSafeMode();
  }
});

test.each([
  ['Фон', '#ffffff'],
  ['Карточки', '#ffffff'],
  ['Основной текст', '#000000']
])('«%s» cannot be set to %s: a theme stays dark and readable', async (label, typed) => {
  const { store } = await show();
  await press('Добавить');
  await press('Все цвета');
  const swatch = screen.getAllByRole('button', { name: new RegExp(`^${label}: `) }).at(-1);
  if (!swatch) throw new Error(`No swatch for ${label}`);
  await userEvent.click(swatch);
  await fireEvent.update(await screen.findByRole('textbox', { name: 'Код цвета' }), typed);
  await userEvent.click(swatch);
  await press('Добавить');
  const [color] = Object.values(store.active.seed.overrides);
  const { l } = toOklch(color ?? typed);
  if (typed === '#ffffff') expect(l).toBeLessThan(0.31);
  else expect(l).toBeGreaterThan(0.84);
});

const GLOBAL = 'Свой CSS для всех тем';
const globalField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: GLOBAL });

test('CSS for all themes is kept as it is typed and stays when the theme changes', async () => {
  const { view, store } = await show();
  await press(GLOBAL);
  await fireEvent.update(globalField(), 'body {}');
  await vi.waitFor(() => expect(store.globalCss).toBe('body {}'));
  await userEvent.click(radio(/Coral/));
  expect(store.active.css).toBe('');
  expect(store.globalCss).toBe('body {}');
  expect(button(`${GLOBAL} Включён`)).toBeTruthy();

  // Leaving before the pause after typing is over loses nothing.
  await fireEvent.update(globalField(), 'body { color: red }');
  view.unmount();
  expect(store.globalCss).toBe('body { color: red }');
});

test('too much CSS for all themes is reported and the saved text stays', async () => {
  const { view, store } = await show();
  store.setGlobalCss('body {}');
  await settle();
  await press(GLOBAL + ' Включён');
  await fireEvent.update(globalField(), 'я'.repeat(500_001));
  expect(screen.getByText('Не удалось сохранить CSS, он больше 1 МБ')).toBeTruthy();
  view.unmount();
  expect(store.globalCss).toBe('body {}');
});

test('in safe mode the CSS for all themes can be fixed and switched back on', async () => {
  const { store } = await show();
  const stop = store.initTheme();
  store.setGlobalCss('body {}');
  await userEvent.keyboard('{Control>}{Alt>}{Shift>}[KeyT]{/Shift}{/Alt}{/Control}');
  expect(store.safeMode).toBe(true);
  await settle();
  await press(GLOBAL + ' Отключён');
  await fireEvent.update(globalField(), 'body { color: red }');
  await press('Включить');
  expect(store.safeMode).toBe(false);
  expect(screen.queryByRole('button', { name: 'Включить' })).toBeNull();
  stop();
});
