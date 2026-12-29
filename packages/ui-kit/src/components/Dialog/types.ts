export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | 'xxl' | 'full';

export interface DialogProps {
  open: boolean;
  title: string;
  onClose?: () => void;
  description?: string;
  size?: DialogSize;
  layer?: 'raised' | 'nested' | 'security' | 'auth';
  /** `sheet`: a bottom sheet for phones; drag its handle or header down to close. */
  layout?: 'standard' | 'media' | 'panel' | 'sheet';
  modal?: boolean;
  /**
   * `flush`: an evenly padded header over a divider and a body without padding, for a NavList running edge to edge.
   * `spotlight`: an announcement. The title names the dialog but is not drawn, the cross floats in the corner
   * and the body is a centred column that draws its own heading.
   */
  trim?: 'standard' | 'flush' | 'bare' | 'spotlight';
  /** `beta`: the VoiceRoom R surface, with a soft light under a mouse. */
  tone?: 'beta';
  /** `false`: a press beside the card does not close the dialog; the cross and Escape still do. */
  outsideClose?: boolean;
  /** How long the cross stays unavailable, drawn as a ring running out around it. Pass it with `closeDisabled`. */
  closeHoldMs?: number | undefined;
  overflowVisible?: boolean;
  closable?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  initialFocus?: string;
  /** Marks a surface that user CSS may not restyle. Dialogs opened from inside inherit it. */
  locked?: boolean;
}
