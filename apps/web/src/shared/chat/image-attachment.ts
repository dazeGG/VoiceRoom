import { t } from '../i18n/runtime.ts';

const imageFormats = new Map<string, string[]>([
  ['image/jpeg', ['.jpg', '.jpeg', '.jpe']],
  ['image/png', ['.png']],
  ['image/webp', ['.webp']],
  ['image/gif', ['.gif']],
  ['image/avif', ['.avif']],
  ['image/tiff', ['.tif', '.tiff']]
]);
const extensions = new Set(Array.from(imageFormats.values()).flat());

export const IMAGE_ATTACHMENT_ACCEPT = [...imageFormats.keys(), ...extensions].join(',');
export const MAX_IMAGE_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export function imageAttachmentRequirements(): string {
  return t('Поддерживаются JPEG, PNG, WebP, GIF, AVIF и TIFF размером до 20 МБ');
}

export function isSupportedImage(file: File): boolean {
  if (file.type) return imageFormats.has(file.type);
  const dot = file.name.lastIndexOf('.');
  return dot >= 0 && extensions.has(file.name.slice(dot).toLowerCase());
}

export function mayBeImage(type: string): boolean {
  return imageFormats.has(type) || type.startsWith('image/') || type === '';
}
