import { screen, within } from '@testing-library/vue';
import { expect, test } from 'vitest';
import AcquisitionRoomCreationPage from '../src/pages/acquisition/AcquisitionRoomCreationPage.vue';
import { stubApi } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';

const counts = { total: 4, account: 1, guest: 3, permanent: 1, temporary: 3 };
const range = { from: '2026-12-01', to: '2026-12-02', trackingSince: '2026-12-02' };

test('room creation loads independently of site analytics and shows the button breakdown', async () => {
  const calls = stubApi({
    'GET /api/admin/metrics/room-creation': {
      body: {
        ok: true,
        ...range,
        counts,
        buttons: [{ button: 'site_cta', ...counts }],
        days: [
          { date: range.from, total: null },
          { date: range.to, total: 4 }
        ]
      }
    }
  });
  renderAsStaff(AcquisitionRoomCreationPage);
  await screen.findByRole('heading', { name: 'Какой кнопкой создают комнаты' });
  const table = screen.getByRole('region', { name: 'Созданные комнаты по кнопкам' });
  const row = within(table).getByRole('row', { name: 'Сайт: «Создать комнату» 4 1 3 1 3' });
  expect(
    within(row)
      .getAllByRole('cell')
      .map((cell) => cell.textContent)
  ).toEqual(['4', '1', '3', '1', '3']);
  expect(screen.getByText('В начале периода данные недоступны.')).toBeTruthy();
  expect(calls.map(({ url }) => url.pathname)).toEqual(['/api/admin/metrics/room-creation']);
});

test('a range before counting started shows unavailable data', async () => {
  stubApi({
    'GET /api/admin/metrics/room-creation': {
      body: { ok: true, ...range, trackingSince: '2026-12-03', counts: null, buttons: [], days: [] }
    }
  });
  renderAsStaff(AcquisitionRoomCreationPage);
  expect(await screen.findByText('Нет данных за этот период')).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
});
