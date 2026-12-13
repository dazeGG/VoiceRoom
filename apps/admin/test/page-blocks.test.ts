// The blocks pages are made of: a section with its note, one big number, facts, a ranking and a meter.

import { cleanup, render, screen, within } from '@testing-library/vue';
import { afterEach, expect, test } from 'vitest';
import { BigNumber, FactList, FactRow, MeterRow, PageSection, RankList } from '../src/ui';

afterEach(cleanup);

test('a section is named by its heading and carries its note beside it', () => {
  render(PageSection, {
    props: { title: 'Откуда приходят', note: 'Визиты за период' },
    slots: { default: '<p>Тело</p>' }
  });
  const section = screen.getByRole('region', { name: 'Откуда приходят' });
  expect(within(section).getByRole('heading', { level: 2, name: 'Откуда приходят' })).toBeTruthy();
  expect(within(section).getByText('Визиты за период')).toBeTruthy();
  expect(within(section).getByText('Тело')).toBeTruthy();
});

test('a big number shows what it is, its value and its change against the previous period', () => {
  render(BigNumber, {
    props: { label: 'Визиты · 30 дней', value: '1 240', change: '+22%', against: 'к прошлому периоду' }
  });
  expect(screen.getByText('Визиты · 30 дней')).toBeTruthy();
  expect(screen.getByText('1 240')).toBeTruthy();
  expect(screen.getByText(/\+22%/).textContent).toContain('к прошлому периоду');
});

test('a big number without a change says nothing about one', () => {
  render(BigNumber, { props: { value: '96' } });
  expect(screen.getByText('96')).toBeTruthy();
  expect(screen.queryByText(/%/)).toBeNull();
});

test('facts are a description list of what and how much', () => {
  render({
    components: { FactList, FactRow },
    template:
      '<FactList label="О звонке"><FactRow label="Длительность" value="12 мин" /><FactRow label="Участники" :value="3" note="двое гостей" /></FactList>'
  });
  const list = screen.getByLabelText('О звонке');
  expect(list.tagName).toBe('DL');
  expect(within(list).getByText('Длительность').nextElementSibling?.textContent).toBe('12 мин');
  expect(within(list).getByText('Участники').nextElementSibling?.textContent).toContain('3');
  expect(within(list).getByText('двое гостей')).toBeTruthy();
});

test('a ranking lists its rows with the count and the share, each row as long as its count against the largest', () => {
  render(RankList, {
    props: {
      label: 'Источники визитов',
      heading: 'Визиты',
      items: [
        { label: 'Прямой переход', count: 500 },
        { label: 'Поиск', count: 250 },
        { label: 'Соцсети', count: 250, share: 0.1 }
      ]
    }
  });
  const rows = within(screen.getByRole('list', { name: 'Источники визитов' })).getAllByRole('listitem');
  expect(rows.map((row) => row.textContent?.replace(/[\s\u00a0]+/g, ' ').trim())).toEqual([
    'Прямой переход 500 50 %',
    'Поиск 250 25 %',
    // A share given by the caller wins over the one worked out.
    'Соцсети 250 10 %'
  ]);
  expect(rows.map((row) => row.style.getPropertyValue('--rank-bar'))).toEqual(['100%', '50%', '50%']);
});

test('a ranking of nothing has no bars and no shares to divide by zero', () => {
  render(RankList, { props: { label: 'Пусто', items: [{ label: 'Ничего', count: 0 }] } });
  const row = within(screen.getByRole('list', { name: 'Пусто' })).getByRole('listitem');
  expect(row.style.getPropertyValue('--rank-bar')).toBe('0%');
  expect(row.textContent).not.toContain('NaN');
});

test('a meter is a named level with its value in words, or says there is no reading', () => {
  const view = render(MeterRow, { props: { label: 'Диск', percent: 62.4, valueText: '50 из 80 ГБ' } });
  expect(screen.getByRole('progressbar', { name: 'Диск' }).getAttribute('aria-valuenow')).toBe('62.4');
  expect(screen.getByText('50 из 80 ГБ')).toBeTruthy();
  view.unmount();
  render(MeterRow, { props: { label: 'Память', percent: null } });
  expect(screen.getByText('Нет данных')).toBeTruthy();
  expect(screen.getByRole('progressbar', { name: 'Память' }).hasAttribute('aria-valuenow')).toBe(false);
});
