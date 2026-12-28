import { formatNumber, getLocale, setLocaleReader, setMessageReader, t as translate } from '@voiceroom/ui-kit/i18n';
import type { AppLocale } from '@voiceroom/shared/localization';
import type { MessageKey } from './catalog-en.ts';
import { russian } from './catalog-ru.ts';

type Catalog = Readonly<Record<string, string | undefined>>;

const catalogs: Partial<Record<AppLocale, Catalog>> = { ru: russian };
const loaders = {
  en: () => import('./catalog-en.ts').then(({ english }) => english),
  fr: () => import('./catalog-fr.ts').then(({ french }) => french)
};

export async function loadLocaleMessages(locale: AppLocale): Promise<void> {
  if (locale !== 'ru' && !catalogs[locale]) catalogs[locale] = await loaders[locale]();
}

setMessageReader((locale, key) => {
  const catalog = catalogs[locale];
  return catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined;
});

export { formatNumber, getLocale, setLocaleReader };

type Placeholder<Key extends string> = Key extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Placeholder<Rest>
  : never;

/** Translate explicit app-owned copy; interpolation never interprets HTML. */
export function t<Key extends MessageKey>(
  key: Key,
  ...[parameters]: [Placeholder<Key>] extends [never]
    ? [parameters?: Readonly<Record<string, unknown>>]
    : [parameters: Readonly<Record<Placeholder<Key>, unknown>>]
): string {
  return translate(key, parameters);
}
