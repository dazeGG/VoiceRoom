/** Who a frame shows and in what situation; everything about it fits in the frame's address. */
import { HOUR, MINUTE, SECOND, midnightOf, type Zone } from './time';

export const DEVICES = {
  desktop: { label: 'Компьютер 1440×900', width: 1440, height: 900, phone: false },
  laptop: { label: 'Ноутбук 1366×768', width: 1366, height: 768, phone: false },
  phone: { label: 'Телефон 390×844', width: 390, height: 844, phone: true },
  landscape: { label: 'Телефон боком 844×390', width: 844, height: 390, phone: true }
} as const;
export type Device = keyof typeof DEVICES;

export const CALLS = {
  voice: 'Только голос',
  cameras: 'Включены камеры',
  screen: 'Показ экрана',
  chat: 'Открыт чат',
  alone: 'Никого больше',
  twelve: '12 человек',
  mixed: 'Полночь у всех разная'
} as const;
export type CallKind = keyof typeof CALLS;

export const HATS = { soon: 'Придёт через 3 с', have: 'Уже есть', never: 'Не пришла за 2 минуты' } as const;
export type HatKind = keyof typeof HATS;

export const JOINS = { before: 'До полуночи', late: 'В 00:20', morning: 'После 8:00' } as const;
export type JoinKind = keyof typeof JOINS;

export const VIEWS = { room: 'room', leave: 'leave', register: 'register', lobby: 'lobby' } as const;
export type View = keyof typeof VIEWS;

export interface Person {
  key: string;
  name: string;
  /** `null`: the server does not know this person's zone. */
  zone: Zone | null;
  account: boolean;
}

const person = (key: string, name: string, zone: Zone | null = 'moscow', account = true): Person => ({
  key,
  name,
  zone,
  account
});

const ALINA = person('alina', 'Алина');
const MAX = person('max', 'Макс');
const IGOR = person('igor', 'Игорь', 'moscow', false);
const VERA = person('vera', 'Вера', 'kaliningrad');
const SASHA = person('sasha', 'Саша', 'yekaterinburg');
const DIMA = person('dima', 'Дима');

/** The people of «Один момент, разные люди», each with the device their frame shows. */
export const CAST: ReadonlyArray<{ person: Person; device: Device; join: JoinKind; about: string }> = [
  { person: ALINA, device: 'desktop', join: 'before', about: 'аккаунт, Москва, компьютер' },
  { person: MAX, device: 'phone', join: 'before', about: 'аккаунт, Москва, телефон' },
  { person: IGOR, device: 'desktop', join: 'before', about: 'гость, Москва, компьютер' },
  { person: VERA, device: 'desktop', join: 'before', about: 'аккаунт, Калининград (на час позже)' },
  { person: SASHA, device: 'laptop', join: 'before', about: 'аккаунт, Екатеринбург (на 2 часа раньше)' },
  { person: DIMA, device: 'desktop', join: 'late', about: 'аккаунт, Москва, зайдёт в голос в 00:20' }
];

const EXTRAS = ['Тимур', 'Лена', 'Олег', 'Катя', 'Роман', 'Настя', 'Глеб', 'Юля'];

export interface Scenario {
  /** A key of the cast, or `account` / `guest` for the one large frame. */
  who: string;
  device: Device;
  call: CallKind | 'group';
  hat: HatKind | 'group';
  join: JoinKind;
  reduced: boolean;
  view: View;
}

const COLORS = ['blue', 'cyan', 'coral', 'magenta', 'olive', 'green', 'amber', 'teal', 'rose', 'indigo', 'sky', 'rust'];

/** The same person keeps the same colour in every frame. */
export function colorOf(name: string): string {
  return COLORS[(name.charCodeAt(0) * 3 + name.charCodeAt(name.length - 1) + name.length) % COLORS.length] ?? 'blue';
}

export function viewerOf(scenario: Scenario): Person {
  return CAST.find(({ person: { key } }) => key === scenario.who)?.person ?? (scenario.who === 'guest' ? IGOR : ALINA);
}

export function othersOf(scenario: Scenario): Person[] {
  const viewer = viewerOf(scenario);
  const except = (list: Person[]) => list.filter(({ key }) => key !== viewer.key);
  switch (scenario.call) {
    case 'alone':
      return [];
    case 'group':
      return except([ALINA, MAX, IGOR, VERA, SASHA, DIMA]);
    case 'twelve':
      return except([
        MAX,
        VERA,
        SASHA,
        ...EXTRAS.map((name, index) => person(`extra-${index}`, name)),
        viewer.key === 'alina' ? IGOR : ALINA
      ]);
    case 'mixed':
      return except([
        MAX,
        VERA,
        SASHA,
        person('timur', 'Тимур', 'samara'),
        person('lena', 'Лена', null),
        person('oleg', 'Олег')
      ]);
    default:
      return except([MAX, VERA, SASHA]);
  }
}

/** When this person enters the voice call, on the shared timeline. */
export function joinMoment(scenario: Scenario, key: string): number {
  const viewer = viewerOf(scenario);
  // Дима of the group comes at 00:20 Moscow time, the same moment in everyone's frame.
  if (scenario.call === 'group' && key === 'dima') return midnightOf('moscow') + 20 * MINUTE;
  if (key !== viewer.key || scenario.join === 'before') return -24 * HOUR;
  return midnightOf(viewer.zone ?? 'moscow') + (scenario.join === 'late' ? 20 * MINUTE : 8 * HOUR + 30 * MINUTE);
}

/** When the server grants the viewer the midnight hat; `null` if it never does. */
export function hatMoment(scenario: Scenario): number | null {
  const viewer = viewerOf(scenario);
  if (!viewer.account || scenario.hat === 'never') return null;
  if (scenario.hat === 'have') return -24 * HOUR;
  const midnight = midnightOf(viewer.zone ?? 'moscow');
  const joined = joinMoment(scenario, viewer.key);
  // The hat is for voice before 8:00 on 1 January.
  if (joined >= midnight + 8 * HOUR) return null;
  const wait = (scenario.hat === 'group' ? 40 : 3) * SECOND;
  return Math.max(midnight, joined) + wait;
}

/** The moments up to `t` a frame lives through, so that the room remembers what a live one would. */
export function momentsUpTo(scenario: Scenario, t: number): number[] {
  const viewer = viewerOf(scenario);
  const midnight = midnightOf(viewer.zone ?? 'moscow');
  const hat = hatMoment(scenario);
  const moments = [
    midnight - MINUTE,
    midnight - 10 * SECOND,
    midnight,
    midnight + 7 * SECOND,
    midnight + 2 * MINUTE,
    midnight + 10 * MINUTE,
    ...(hat === null ? [] : [hat]),
    ...[viewer, ...othersOf(scenario)].map(({ key }) => joinMoment(scenario, key))
  ];
  const first = midnight - MINUTE;
  return [...new Set([...moments.filter((moment) => moment >= first && moment < t), t])].sort((a, b) => a - b);
}

function pick<Key extends string>(options: Record<Key, unknown>, value: string | null, fallback: Key): Key {
  return Object.keys(options).find((key): key is Key => key === value) ?? fallback;
}

export function readScenario(query: URLSearchParams): Scenario {
  const call = query.get('call');
  const hat = query.get('hat');
  return {
    who: query.get('who') ?? 'account',
    device: pick(DEVICES, query.get('device'), 'desktop'),
    call: call === 'group' ? 'group' : pick(CALLS, call, 'voice'),
    hat: hat === 'group' ? 'group' : pick(HATS, hat, 'soon'),
    join: pick(JOINS, query.get('join'), 'before'),
    reduced: query.get('motion') === 'reduced',
    view: pick(VIEWS, query.get('view'), 'room')
  };
}

export function scenarioQuery(scenario: Scenario): Record<string, string> {
  return {
    who: scenario.who,
    device: scenario.device,
    call: scenario.call,
    hat: scenario.hat,
    join: scenario.join,
    motion: scenario.reduced ? 'reduced' : 'full',
    view: scenario.view
  };
}

export function castScenario(member: (typeof CAST)[number]): Scenario {
  return {
    who: member.person.key,
    device: member.device,
    call: 'group',
    hat: 'group',
    join: member.join,
    reduced: false,
    view: 'room'
  };
}
