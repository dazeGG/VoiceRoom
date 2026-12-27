export type MascotVariant = 'blink' | 'greet' | 'look' | 'scare' | 'still';

export interface MascotIconProps {
  variant?: MascotVariant;
  size?: number;
  /** `accent` follows the theme; `brand` keeps the VoiceRoom volt in every theme, as the official account's mark does. */
  /** `beta` is the ice colour of VoiceRoom R. */
  tone?: 'accent' | 'brand' | 'beta';
  /** The New Year look: a red hat worn aslant over one ear. Not drawn for `scare`, whose head moves. */
  festive?: boolean;
}
