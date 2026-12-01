export type MascotVariant = 'blink' | 'look' | 'scare' | 'still';

export interface MascotIconProps {
  variant?: MascotVariant;
  size?: number;
  /** `accent` follows the theme; `brand` keeps the VoiceRoom volt in every theme, as the official account's mark does. */
  tone?: 'accent' | 'brand';
}
