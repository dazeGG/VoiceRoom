import type { ProductDay, ProductStats } from '@voiceroom/shared/contracts/admin';
import type { ChartSeries } from '../../charts/chart-series.ts';
import { formatHours } from '../../format.ts';

export interface ProductChart {
  title: string;
  series: ChartSeries[];
  kind?: 'bar';
  format?: (value: number) => string;
  note?: string;
}

/** The charts of the product days: who was active, what they did and how long they spoke. */
export function productCharts(answer: ProductStats, note: string): ProductChart[] {
  const days = answer.days;
  const pick = (key: keyof Omit<ProductDay, 'day'>) => days.map((day) => day[key]);
  const totalAccounts = days.reduce<number[]>((totals, day) => {
    totals.push((totals.at(-1) ?? answer.accountsBefore) + day.newAccounts);
    return totals;
  }, []);
  return [
    {
      title: 'Активные аккаунты',
      series: [
        { name: 'Всего', values: pick('activeAccounts'), color: 'var(--vr-accent)' },
        { name: 'Приложение', values: pick('desktopApp'), color: 'var(--vr-success)' },
        { name: 'Браузер', values: pick('browser'), color: 'var(--vr-info)' },
        { name: 'Телефон', values: pick('mobile'), color: 'var(--vr-warning)' }
      ],
      note: `Один аккаунт за день может зайти с нескольких клиентов. ${note}`
    },
    {
      title: 'Аккаунты',
      series: [{ name: 'Всего аккаунтов', values: totalAccounts, color: 'var(--vr-accent)' }],
      note: 'Нарастающим итогом, включая позже удалённые.'
    },
    {
      title: 'Регистрации',
      kind: 'bar',
      series: [{ name: 'Новых аккаунтов', values: pick('newAccounts'), color: 'var(--vr-accent)' }]
    },
    {
      title: 'Сообщения',
      kind: 'bar',
      series: [
        { name: 'В комнатах', values: pick('roomMessages'), color: 'var(--vr-accent)' },
        { name: 'В личке', values: pick('directMessages'), color: 'var(--vr-info)' }
      ],
      note: 'Включая удалённые позже. Гости пишут без аккаунта.'
    },
    {
      title: 'Созданные комнаты',
      kind: 'bar',
      series: [
        { name: 'Постоянные', values: pick('staticRoomsCreated'), color: 'var(--vr-accent)' },
        { name: 'Временные', values: pick('temporaryRoomsCreated'), color: 'var(--vr-warning)' }
      ]
    },
    {
      title: 'Часы в войсе',
      kind: 'bar',
      format: formatHours,
      series: [
        { name: 'Аккаунты', values: pick('voiceAccountHours'), color: 'var(--vr-success)' },
        { name: 'Гости', values: pick('voiceGuestHours'), color: 'var(--vr-warning)' }
      ],
      note: `Заход относится к дню, в который начался. ${note}`
    },
    {
      title: 'Заходы в войс',
      series: [
        { name: 'Заходов', values: pick('voiceJoins'), color: 'var(--vr-accent)' },
        { name: 'Аккаунтов в войсе', values: pick('voiceAccounts'), color: 'var(--vr-success)' }
      ]
    },
    {
      title: 'Пики онлайна за день',
      series: [
        { name: 'Аккаунтов', values: pick('peakOnline'), color: 'var(--vr-accent)' },
        { name: 'Гостей', values: pick('peakGuests'), color: 'var(--vr-warning)' },
        { name: 'В войсе', values: pick('peakVoicePeers'), color: 'var(--vr-success)' }
      ],
      note: `Наибольшее число одновременно за день, по замерам каждые 15 минут. ${note}`
    }
  ];
}
