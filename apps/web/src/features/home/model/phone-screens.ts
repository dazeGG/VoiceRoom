// The screens a portrait phone stacks over its bottom-bar tabs: «Настройки» and what it leads to.

export const PHONE_SCREEN_NAMES = [
  'settings',
  'profile',
  'hats',
  'mentions',
  'about',
  'notifications',
  'appearance',
  'sound',
  'microphone',
  'privacy',
  'security',
  'password'
] as const;

export type PhoneScreenName = (typeof PHONE_SCREEN_NAMES)[number];

export function phoneScreenPath(name: PhoneScreenName): PhoneScreenName[] {
  switch (name) {
    case 'profile':
    case 'hats':
    case 'mentions':
    case 'settings':
      return [name];
    case 'microphone':
      return ['settings', 'sound', name];
    case 'password':
      return ['settings', 'security', name];
    default:
      return ['settings', name];
  }
}

export function readPhoneScreens(value: unknown): PhoneScreenName[] {
  if (typeof value !== 'string') return [];
  const top = value.split('.').at(-1);
  if (!isPhoneScreenName(top)) return [];
  const path = phoneScreenPath(top);
  return path.join('.') === value ? path : [];
}

export function isPhoneScreenName(value: unknown): value is PhoneScreenName {
  return PHONE_SCREEN_NAMES.some((name) => name === value);
}
