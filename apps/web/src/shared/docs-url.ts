const PRODUCTION_DOCS = 'https://docs.voiceroom.ru';
const DEV_DOCS = 'https://docs.dev.voiceroom.ru';

/**
 * A help page on the docs site of the same stage: the dev app links to the dev docs, which carry
 * the pages of unreleased features; every other host, self-hosted ones too, gets the public docs.
 */
export function docsUrl(path: `/${string}`, host: string = window.location.hostname): string {
  const dev = host === 'dev.voiceroom.ru' || host.endsWith('.dev.voiceroom.ru');
  return `${dev ? DEV_DOCS : PRODUCTION_DOCS}${path}`;
}
