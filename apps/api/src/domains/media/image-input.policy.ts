import sharp, { type Metadata, type SharpOptions } from 'sharp';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 64 * 1024 * 1024;

export const IMAGE_MIME = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  tiff: 'image/tiff'
} as const;

type ImageContainer = keyof typeof IMAGE_MIME;

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function isAvif(buffer: Buffer): boolean {
  if (buffer.length < 16 || buffer.toString('latin1', 4, 8) !== 'ftyp') return false;
  let boxSize = buffer.readUInt32BE(0);
  let brandOffset = 8;
  if (boxSize === 1) {
    if (buffer.length < 24 || buffer.readUInt32BE(8) !== 0) return false;
    boxSize = buffer.readUInt32BE(12);
    brandOffset = 16;
  }
  if (boxSize < brandOffset + 8 || boxSize > buffer.length || boxSize % 4 !== 0) return false;
  const isImageBrand = (offset: number) => {
    const brand = buffer.toString('latin1', offset, offset + 4);
    return brand === 'avif' || brand === 'avis';
  };
  if (isImageBrand(brandOffset)) return true;
  // The four-byte minor version between the major and compatible brands is not a brand.
  for (let offset = brandOffset + 8; offset < boxSize; offset += 4) {
    if (isImageBrand(offset)) return true;
  }
  return false;
}

export function detectExactContainer(buffer: Buffer): ImageContainer | '' {
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  const header = buffer.toString('latin1', 0, 12);
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'webp';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
  if (header.startsWith('II*\0') || header.startsWith('MM\0*')) return 'tiff';
  return isAvif(buffer) ? 'avif' : '';
}

export function matchesImageContainer(container: ImageContainer, metadata: Metadata): boolean {
  if (container === 'avif') return metadata.format === 'heif' && metadata.compression === 'av1';
  return metadata.format === container;
}

export function imagePageCount(container: ImageContainer, metadata: Metadata): number {
  return container === 'gif' || container === 'webp' ? (metadata.pages ?? 1) : 1;
}

export function openImage(
  buffer: Buffer,
  limitInputPixels: number,
  selection?: Pick<SharpOptions, 'animated' | 'page'>
) {
  return sharp(buffer, { failOn: 'error', limitInputPixels, sequentialRead: true, ...selection });
}
