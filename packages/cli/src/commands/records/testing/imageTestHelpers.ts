import sharp from 'sharp';

export async function createSyntheticPng(
  width: number,
  height: number,
  rgb: { readonly r: number; readonly g: number; readonly b: number } = { r: 245, g: 245, b: 245 }
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: rgb,
    },
    limitInputPixels: false,
  })
    .png({ compressionLevel: 1 })
    .toBuffer();
}
