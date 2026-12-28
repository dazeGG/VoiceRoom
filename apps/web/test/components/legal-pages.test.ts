// The public legal pages name the operator and the contact address, carry the
// attribution the emoji and geolocation licences require, open on a phone, and
// the sign-up form points to them.

import { screen, within } from '@testing-library/vue';
import { beforeEach, expect, test, vi } from 'vitest';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import { useSessionStore } from '@/features/auth/session.store';
import Licenses from '@/features/legal/Licenses.vue';
import PrivacyPolicy from '@/features/legal/PrivacyPolicy.vue';
import TermsOfService from '@/features/legal/TermsOfService.vue';
import { isMobileRoute } from '@/platform/mobile-routes';
import { instanceOf } from '../helpers/assert';
import { renderWithApp } from '../helpers/render';

beforeEach(() => {
  for (const [name, open] of [
    ['showModal', true],
    ['close', false]
  ] as const) {
    if (name in HTMLDialogElement.prototype) continue;
    Object.defineProperty(HTMLDialogElement.prototype, name, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = open;
      }
    });
  }
});

test('the privacy policy names the operator, the contact and the retention periods', async () => {
  const { container } = await renderWithApp(PrivacyPolicy);
  const text = container.textContent ?? '';
  expect(text).toContain('Ефремов Владимир Владимирович');
  expect(text).toContain('152-ФЗ');
  expect(text).toContain('не записываем и не храним');
  expect(text).toMatch(/восстановить в течение 7 дней/);
  expect(text).toMatch(/История входов — 90 дней/);
  expect(text).toMatch(/не дольше 30 дней/);
  // What the administration sees of the calls, and how long a stay keeps its room.
  expect(text).toContain('администрация сервиса видит, кто сейчас в звонках комнат');
  expect(text).toContain('Содержимое звонков мы не слушаем и не записываем');
  expect(text).toMatch(/История участия в звонках связана с вами 90 дней/);
  expect(text).toMatch(/в какие дни вы пользовались сервисом, — 90 дней/);
  expect(text).toContain('из записи удаляются комната, аккаунт, имя гостя');
  expect(text).toMatch(/остаются время в звонке, тип комнаты и регион\s+сервера связи — для общей статистики/);
  expect(text).toContain('Затем остаются только общие счётчики');
  expect(text).toContain('по условному идентификатору аккаунта или браузера');
  expect(text).toContain('даты первого и последнего известного посещения, первого входа в голос и регистрации');
  expect(text).toContain('гостю — идентификатор браузера');
  expect(text).toContain('Мы удаляем эти даты вместе с аккаунтом или по запросу.');
  expect(text).toMatch(/до 15 дней, включая время на автоматическую ротацию и очистку/);
  expect(text).toMatch(/сохраняются при обновлении сервиса/);
  expect(screen.getAllByRole('link', { name: 'support@voiceroom.ru' })[0]?.getAttribute('href')).toBe(
    'mailto:support@voiceroom.ru'
  );
});

test('the terms set the minimum age and say how to report', async () => {
  const { container } = await renderWithApp(TermsOfService);
  const text = container.textContent ?? '';
  expect(text).toContain('с 14 лет');
  expect(text).toContain('«Пожаловаться»');
  expect(text).toContain('ст. 1253.1');
  expect(screen.getAllByRole('link', { name: 'Политике обработки персональных данных' })[0]?.getAttribute('href')).toBe(
    '/privacy'
  );
});

test('the legal pages cover the Android app and say what reaches RuStore', async () => {
  const policy = (await renderWithApp(PrivacyPolicy)).container.textContent ?? '';
  expect(policy).toContain('приложение для Android');
  expect(policy).toContain('микрофон и камера могут продолжать работать, когда приложение свёрнуто');
  expect(policy).toContain('Если показ уведомлений разрешён, Android показывает уведомление об активном звонке');
  expect(policy).toContain('ООО «Много приложений»');
  expect(policy).toMatch(/служба\s+доставки\s+технически\s+может\s+его\s+прочитать/);
  expect(policy).toContain('«Скрывать текст уведомлений»');
  expect(policy).toMatch(/Токен\s+устройства\s+для\s+уведомлений/);
  expect(screen.getByRole('link', { name: 'политике конфиденциальности' }).getAttribute('href')).toBe(
    'https://www.rustore.ru/help/legal/privacy-policy-users'
  );
  const terms = (await renderWithApp(TermsOfService)).container.textContent ?? '';
  expect(terms).toContain('в приложении для Android');
});

test('the licences page carries the Twemoji and DB-IP attribution', async () => {
  await renderWithApp(Licenses);
  const twemoji = instanceOf(screen.getByRole('link', { name: 'Twemoji' }).closest('li'), HTMLElement, 'Twemoji');
  expect(twemoji.textContent).toContain('© Twitter, Inc.');
  expect(within(twemoji).getByRole('link', { name: 'CC BY 4.0' }).getAttribute('href')).toBe(
    'https://creativecommons.org/licenses/by/4.0/'
  );
  const dbip = instanceOf(screen.getByRole('link', { name: 'DB-IP City Lite' }).closest('li'), HTMLElement, 'DB-IP');
  expect(dbip.textContent).toMatch(/IP Geolocation by\s+DB-IP/);
});

test('a phone may open the legal pages but still not the account screens', () => {
  for (const route of ['/terms', '/privacy', '/licenses', '/app', '/r/[roomId]'])
    expect(isMobileRoute(route)).toBe(true);
  for (const route of ['/login', '/register', '/admin/reports', null]) expect(isMobileRoute(route)).toBe(false);
});

test('the sign-up form links the terms and the policy, and the sign-in form does not', async () => {
  const props = { onAuthenticated: vi.fn() };
  const signUp = await renderWithApp(AuthDialog, { props: { ...props, mode: 'register' } });
  useSessionStore().loaded = true;
  expect(screen.getByText(/вам исполнилось 14 лет/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Пользовательское соглашение', hidden: true }).getAttribute('href')).toBe(
    '/terms'
  );
  expect(
    screen.getByRole('link', { name: 'Политикой обработки персональных данных', hidden: true }).getAttribute('href')
  ).toBe('/privacy');
  // The dialog focuses its first field a microtask after mounting.
  await new Promise((resolve) => setTimeout(resolve, 0));
  signUp.unmount();

  await renderWithApp(AuthDialog, { props: { ...props, mode: 'login' } });
  expect(screen.queryByText(/вам исполнилось 14 лет/)).toBeNull();
});

test('the privacy policy explains conversion data, both account links and their retention', async () => {
  const { container } = await renderWithApp(PrivacyPolicy);
  const text = container.textContent ?? '';
  expect(text).toContain('Если вы открываете ссылку на существующую комнату или пытаетесь войти в голос');
  expect(text).toContain('мы отмечаем, кто её создал: аккаунт или гостевой браузер.');
  expect(text).toContain('При регистрации мы связываем аккаунт с ранее замеченным гостевым браузером.');
  expect(text).toContain('категорию первого известного источника за последние 30 дней');
  expect(text).toContain(
    'При входе в существующий аккаунт мы отмечаем связь с гостевым браузером только для подсчёта числа людей.'
  );
  expect(text).toContain('отметки о входе с того же браузера хранятся 90 дней.');
  expect(text).toContain('до удаления аккаунта или удаления данных гостя по запросу.');
  expect(text).toContain(
    'Сотрудники с доступом к разделу «Люди» видят даты первых действий и последнего посещения, число действий и короткие обозначения недавних комнат.'
  );
  expect(text).toContain(
    'При каждом открытии карточки журнал фиксирует, кто её открыл, условный идентификатор человека и время.'
  );
  expect(text).toContain(
    'Чтобы ограничить число новых гостевых браузеров и установок с одного адреса, мы временно храним ключ адреса и дневные счётчики.'
  );
  expect(text).toContain(
    'Для статистики мы храним 90 дней идентификатор гостевого браузера и время отправки сообщения, а для принятого звонка — время и отметку о том, кто его принял: звонивший или получатель.'
  );
  expect(text).toContain(
    'После удаления данных гостевого браузера или установки мы сохраняем только хэш идентификатора и время удаления, чтобы старые записи не появлялись снова.'
  );
});

test('the published policy describes the site tracker, privacy controls and erasure', async () => {
  const { container } = await renderWithApp(PrivacyPolicy);
  expect(screen.getByRole('heading', { name: 'Статистика публичного сайта' })).toBeTruthy();
  const text = container.textContent ?? '';
  expect(text).toContain('нажатия кнопок создания комнаты, «Скачать» и «Открыть в браузере»');
  expect(text).toContain('Umami работает на нашем сервере в России');
  expect(text).toContain('Для статистики мы не ставим cookies');
  expect(text).toContain('Do Not Track (DNT) или Global Privacy Control (GPC)');
  expect(text).toContain('Доступ к статистике есть у уполномоченных сотрудников');
  expect(text).toContain('Записи событий и визитов удаляются через 90 дней');
  expect(text).toContain('Мы удалим записи, которые сможем связать с вашим визитом');
});

test('the published policy explains Desktop statistics, the activation link and the default-on opt-out', async () => {
  const { container } = await renderWithApp(PrivacyPolicy);
  expect(screen.getByRole('heading', { name: 'Статистика приложения для компьютера' })).toBeTruthy();
  const text = container.textContent ?? '';
  expect(text).toContain('случайный идентификатор установки');
  expect(text).toContain('мы временно храним ключ адреса и дневные счётчики');
  expect(text).toContain('В счётчиках нет IP-адресов и идентификаторов браузеров или установок.');
  expect(text).toContain('Счётчики за прошедшие дни удаляются при плановой очистке.');
  expect(text).toContain('один раз связываем идентификатор установки с аккаунтом');
  expect(text).toContain('«Отправлять анонимную статистику» включён по умолчанию');
  expect(text).toContain('Приложение удалит данные, которые ещё не успело отправить');
  expect(text).toContain('Подробные события и дневные сводки хранятся 90 дней с момента получения сервером');
  expect(text).toContain('Сервер отклоняет записи, если с указанного в них времени прошло больше 7 дней.');
  expect(text).toContain('При удалении аккаунта мы удаляем его связь с установкой');
});

test('the published policy explains the anonymous statistics of VoiceRoom R', async () => {
  const { container } = await renderWithApp(PrivacyPolicy);
  expect(screen.getByRole('heading', { name: 'Статистика VoiceRoom R' })).toBeTruthy();
  const text = container.textContent ?? '';
  expect(text).toContain('точную модель процессора и видеокарты');
  expect(text).toContain('нет вашего аккаунта, имени и IP-адреса');
  expect(text).toContain('меняет каждый месяц');
  expect(text).toMatch(/Отчёты хранятся 90\s+дней, затем остаются только общие итоги/);
  expect(text).toContain('Отключить отправку можно в настройках VoiceRoom R');
  expect(text).toContain('не связаны с данными о качестве звонков');
});
