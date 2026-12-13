export type MascotVariant = 'blink' | 'look' | 'scare' | 'still';

export interface MascotIconProps {
  variant?: MascotVariant;
  size?: number;
  /** `accent` follows the theme; `brand` keeps the VoiceRoom volt in every theme, as the official account's mark does. */
  tone?: 'accent' | 'brand';
  /** The New Year look: a red hat worn aslant over one ear. Not drawn for `scare`, whose head moves. */
  festive?: boolean;
}
