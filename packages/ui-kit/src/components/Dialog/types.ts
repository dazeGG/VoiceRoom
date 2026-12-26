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
  /** `flush`: an evenly padded header over a divider and a body without padding, for a NavList running edge to edge. */
  trim?: 'standard' | 'flush' | 'bare';
  overflowVisible?: boolean;
  closable?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  initialFocus?: string;
  /** Marks a surface that user CSS may not restyle. Dialogs opened from inside inherit it. */
  locked?: boolean;
}
