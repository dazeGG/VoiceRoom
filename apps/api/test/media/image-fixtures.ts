import sharp from 'sharp';

export function twoPageTiff(): Promise<Buffer> {
  const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
  return sharp(pixels, { raw: { width: 2, height: 2, pageHeight: 1, channels: 3 } })
    .tiff({ compression: 'none' })
    .toBuffer();
}
