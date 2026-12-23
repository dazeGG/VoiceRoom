export interface AlertDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'default';
  busy?: boolean;
  /** Marks a surface that user CSS may not restyle. Inherited from an enclosing locked Dialog. */
  locked?: boolean;
}
