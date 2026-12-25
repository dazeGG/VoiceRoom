import { t } from '@/shared/i18n';

/** What the greeting needs to know about a person who was in the call. */
export interface Guest {
  name: string;
  isLocal: boolean;
  newYearAt: number | null;
}

/** More names than this are cut to two and a count. */
const NAMED = 3;
// The counted word follows Russian grammar; the other languages translate both keys alike.
const russianPlural = new Intl.PluralRules('ru');

/** «Макс, Саша и ещё 3 человека» for a long list, «Макс, Саша и Вера» for a short one. */
function nameList(names: string[]): string {
  if (names.length === 1) return names[0] ?? '';
  if (names.length > NAMED) {
    const shown = names.slice(0, 2).join(', ');
    const count = names.length - 2;
    return russianPlural.select(count) === 'few'
      ? t('{p0} и ещё {p1} человека', { p0: shown, p1: count })
      : t('{p0} и ещё {p1} человек', { p0: shown, p1: count });
  }
  return t('{p0} и {p1}', { p0: names.slice(0, -1).join(', '), p1: names.at(-1) });
}

/** «Макс, Саша и вы встретили его вместе.», empty when nobody else was with me. */
export function togetherSentence(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length <= NAMED) return t('{p0} и вы встретили его вместе.', { p0: names.join(', ') });
  const shown = names.slice(0, 2).join(', ');
  const count = names.length - 2;
  return russianPlural.select(count) === 'few'
    ? t('{p0}, вы и ещё {p1} человека встретили его вместе.', { p0: shown, p1: count })
    : t('{p0}, вы и ещё {p1} человек встретили его вместе.', { p0: shown, p1: count });
}

/** Whose midnight is not mine: those already in 2027 and those still in 2026. */
export function othersSentence(others: Guest[], mine: number, now: number): string {
  const ahead: string[] = [];
  const behind: string[] = [];
  for (const person of others) {
    const at = person.newYearAt;
    if (at === null || at === undefined || at === mine) continue;
    (at <= now ? ahead : behind).push(person.name);
  }
  const parts = [
    ahead.length > 0 ? t('{p0} уже в 2027\u2060-\u2060м', { p0: nameList(ahead) }) : '',
    behind.length > 0 ? t('{p0} ещё в\u00a02026\u2060-\u2060м', { p0: nameList(behind) }) : ''
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(', ')}.` : '';
}
