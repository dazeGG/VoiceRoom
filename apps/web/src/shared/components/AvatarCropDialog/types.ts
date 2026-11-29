export type AvatarCropShape = 'circle' | 'squircle';

export interface AvatarCropDialogProps {
  file: File | null;
  name: string;
  open: boolean;
  shape: AvatarCropShape;
  title: string;
  kind: 'user' | 'room';
  exportSize?: 128 | 256;
  onClose: () => void;
  onSave: (blob: Blob, accent: string | null) => Promise<void>;
}
