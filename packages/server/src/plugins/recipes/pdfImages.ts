export interface PdfImageInput {
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly bytes: Uint8Array;
}

export interface PreparedPdfImage {
  readonly width: number;
  readonly height: number;
  readonly bitsPerComponent: number;
  readonly colorSpace: '/DeviceRGB' | '/DeviceGray' | '/DeviceCMYK';
  readonly filter: '/DCTDecode' | '/FlateDecode';
  readonly data: Uint8Array;
  readonly decodeArray?: string | undefined;
  readonly smask?:
    | {
        readonly width: number;
        readonly height: number;
        readonly data: Uint8Array;
      }
    | undefined;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Hard upper bound on decoded PDF image edge length (matches MAX_COOKBOOK_PHOTO_EDGE_PX). */
export const MAX_PDF_IMAGE_EDGE_PX = 1200 as const;
/** Hard upper bound on decoded PNG pixel count to prevent 128 MiB Cloudflare Worker OOM. */
export const MAX_PDF_IMAGE_PIXELS = MAX_PDF_IMAGE_EDGE_PX * MAX_PDF_IMAGE_EDGE_PX;
/** Hard upper bound on inflated PNG scanline bytes (16-bit RGBA at MAX_PDF_IMAGE_PIXELS + filter bytes). */
export const MAX_PNG_INFLATED_BYTES = MAX_PDF_IMAGE_PIXELS * 8 + MAX_PDF_IMAGE_EDGE_PX;

async function runTransformStream(
  stream: CompressionStream | DecompressionStream,
  input: Uint8Array,
  maxOutputBytes?: number
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  // Attach a catch handler immediately so a corrupt stream or early abort
  // never leaves an unhandled promise rejection on the writer side.
  let writeError: unknown = null;
  let hasWriteError = false;
  const writeDone = writer
    .write(new Uint8Array(input))
    .then(() => writer.close())
    .catch((err: unknown) => {
      hasWriteError = true;
      writeError = err;
    });

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (maxOutputBytes !== undefined && total > maxOutputBytes) {
        throw new Error(`Stream output exceeded limit of ${maxOutputBytes} bytes`);
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel(err).catch(() => undefined);
    await writer.abort(err).catch(() => undefined);
    await writeDone;
    throw err;
  } finally {
    reader.releaseLock();
    try {
      writer.releaseLock();
    } catch {
      // Writer lock may already be released after abort/close.
    }
  }

  await writeDone;
  if (hasWriteError) {
    throw writeError;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  return runTransformStream(new CompressionStream('deflate'), input);
}

export async function inflateBytes(input: Uint8Array, maxOutputBytes?: number): Promise<Uint8Array> {
  return runTransformStream(new DecompressionStream('deflate'), input, maxOutputBytes);
}

function isSofMarker(marker: number): boolean {
  // PDF 1.4 /DCTDecode supports 8-bit Huffman-coded DCT frames only (SOF0, SOF1, SOF2).
  return marker === 0xc0 || marker === 0xc1 || marker === 0xc2;
}

function isUnsupportedSofMarker(marker: number): boolean {
  return (
    marker === 0xc3 ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

/**
 * Parses a JPEG byte stream to extract dimensions, color space, and precision
 * for zero-recompression `/Filter /DCTDecode` PDF embedding.
 */
export function parseJpegImage(bytes: Uint8Array): PreparedPdfImage | null {
  if (bytes.byteLength < 11 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) {
      return null;
    }
    const marker = bytes[offset] ?? 0;
    offset += 1;

    // Standalone markers with no payload
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      if (marker === 0xd9) {
        return null;
      }
      continue;
    }

    if (offset + 2 > bytes.byteLength) {
      return null;
    }
    const segLen = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (segLen < 2 || offset + segLen > bytes.byteLength) {
      return null;
    }

    if (isUnsupportedSofMarker(marker)) {
      return null;
    }

    if (isSofMarker(marker)) {
      if (segLen < 8) {
        return null;
      }
      const bitsPerComponent = bytes[offset + 2] ?? 0;
      const height = ((bytes[offset + 3] ?? 0) << 8) | (bytes[offset + 4] ?? 0);
      const width = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const components = bytes[offset + 7] ?? 0;
      if (
        bitsPerComponent !== 8 ||
        width <= 0 ||
        height <= 0 ||
        (components !== 1 && components !== 3 && components !== 4) ||
        segLen < 8 + components * 3
      ) {
        return null;
      }
      const colorSpace = components === 1 ? '/DeviceGray' : components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
      return {
        width,
        height,
        bitsPerComponent,
        colorSpace,
        filter: '/DCTDecode',
        data: bytes,
        ...(components === 4 ? { decodeArray: '[1 0 1 0 1 0 1 0]' } : {}),
      };
    }

    offset += segLen;
  }
  return null;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  if (pb <= pc) {
    return b;
  }
  return c;
}

function unfilterPngScanlines(
  raw: Uint8Array,
  height: number,
  stride: number,
  bpp: number
): Uint8Array | null {
  if (raw.byteLength < height * (stride + 1)) {
    return null;
  }
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filterType = raw[y * (stride + 1)] ?? 0;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    const prevOut = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowIn + x] ?? 0;
      const a = x >= bpp ? (out[rowOut + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[prevOut + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (out[prevOut + x - bpp] ?? 0) : 0;
      let recon = val;
      if (filterType === 1) {
        recon = (val + a) & 0xff;
      } else if (filterType === 2) {
        recon = (val + b) & 0xff;
      } else if (filterType === 3) {
        recon = (val + ((a + b) >> 1)) & 0xff;
      } else if (filterType === 4) {
        recon = (val + paethPredictor(a, b, c)) & 0xff;
      } else if (filterType !== 0) {
        return null;
      }
      out[rowOut + x] = recon;
    }
  }
  return out;
}

function readSampleBits(row: Uint8Array, rowOffset: number, bitOffset: number, bitDepth: number): number {
  const byteIndex = rowOffset + (bitOffset >> 3);
  const shift = 8 - bitDepth - (bitOffset & 7);
  const mask = (1 << bitDepth) - 1;
  return ((row[byteIndex] ?? 0) >> shift) & mask;
}

/**
 * Decodes a non-interlaced PNG into Flate-compressed RGB/Gray bytes plus an optional
 * 8-bit Flate-compressed `/SMask` alpha stream for PDF `/XObject` `/Image` embedding.
 */
export async function decodePngImage(bytes: Uint8Array): Promise<PreparedPdfImage | null> {
  if (bytes.byteLength < 33) {
    return null;
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return null;
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let hasIhdr = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let idatTotal = 0;

  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.byteLength) {
      return null;
    }

    if (type === 'IHDR') {
      if (length !== 13) {
        return null;
      }
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8] ?? 0;
      colorType = bytes[dataStart + 9] ?? 0;
      const compression = bytes[dataStart + 10] ?? 0;
      const filterMethod = bytes[dataStart + 11] ?? 0;
      interlace = bytes[dataStart + 12] ?? 0;
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_PDF_IMAGE_EDGE_PX ||
        height > MAX_PDF_IMAGE_EDGE_PX ||
        width * height > MAX_PDF_IMAGE_PIXELS ||
        compression !== 0 ||
        filterMethod !== 0 ||
        interlace !== 0
      ) {
        return null;
      }
      hasIhdr = true;
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      const chunk = bytes.subarray(dataStart, dataEnd);
      idatChunks.push(chunk);
      idatTotal += chunk.byteLength;
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!hasIhdr || idatTotal === 0) {
    return null;
  }

  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0;
  if (
    channels === 0 ||
    (bitDepth !== 1 && bitDepth !== 2 && bitDepth !== 4 && bitDepth !== 8 && bitDepth !== 16)
  ) {
    return null;
  }
  if (colorType === 3 && (!palette || palette.byteLength < 3 || bitDepth === 16)) {
    return null;
  }

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const expectedInflatedBytes = height * (stride + 1);
  if (
    !Number.isSafeInteger(expectedInflatedBytes) ||
    expectedInflatedBytes <= 0 ||
    expectedInflatedBytes > MAX_PNG_INFLATED_BYTES
  ) {
    return null;
  }

  const idat = new Uint8Array(idatTotal);
  let idatPos = 0;
  for (const chunk of idatChunks) {
    idat.set(chunk, idatPos);
    idatPos += chunk.byteLength;
  }

  let inflated: Uint8Array;
  try {
    inflated = await inflateBytes(idat, expectedInflatedBytes);
  } catch {
    return null;
  }

  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const pixels = unfilterPngScanlines(inflated, height, stride, bpp);
  if (!pixels) {
    return null;
  }

  const pixelCount = width * height;
  const isGrayOnly = colorType === 0 || colorType === 4;
  const colorSpace: '/DeviceRGB' | '/DeviceGray' = isGrayOnly ? '/DeviceGray' : '/DeviceRGB';
  const colorBytes = new Uint8Array(pixelCount * (isGrayOnly ? 1 : 3));
  let alphaBytes: Uint8Array | null = null;
  let hasTransparency = false;

  if (colorType === 2 && bitDepth === 8) {
    colorBytes.set(pixels.subarray(0, pixelCount * 3));
  } else if (colorType === 6 && bitDepth === 8) {
    alphaBytes = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      const s = i * 4;
      const d = i * 3;
      colorBytes[d] = pixels[s] ?? 0;
      colorBytes[d + 1] = pixels[s + 1] ?? 0;
      colorBytes[d + 2] = pixels[s + 2] ?? 0;
      const a = pixels[s + 3] ?? 255;
      alphaBytes[i] = a;
      if (a < 255) {
        hasTransparency = true;
      }
    }
  } else if (colorType === 0 && bitDepth === 8) {
    colorBytes.set(pixels.subarray(0, pixelCount));
  } else if (colorType === 4 && bitDepth === 8) {
    alphaBytes = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      colorBytes[i] = pixels[i * 2] ?? 0;
      const a = pixels[i * 2 + 1] ?? 255;
      alphaBytes[i] = a;
      if (a < 255) {
        hasTransparency = true;
      }
    }
  } else if (colorType === 3 && palette) {
    if (trns && trns.byteLength > 0) {
      alphaBytes = new Uint8Array(pixelCount);
    }
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * stride;
      for (let x = 0; x < width; x += 1) {
        const idx = readSampleBits(pixels, rowOffset, x * bitDepth, bitDepth);
        const pIdx = y * width + x;
        const d = pIdx * 3;
        colorBytes[d] = palette[idx * 3] ?? 0;
        colorBytes[d + 1] = palette[idx * 3 + 1] ?? 0;
        colorBytes[d + 2] = palette[idx * 3 + 2] ?? 0;
        if (alphaBytes && trns) {
          const a = idx < trns.byteLength ? (trns[idx] ?? 255) : 255;
          alphaBytes[pIdx] = a;
          if (a < 255) {
            hasTransparency = true;
          }
        }
      }
    }
  } else if (bitDepth === 16) {
    if (colorType === 4 || colorType === 6) {
      alphaBytes = new Uint8Array(pixelCount);
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const base = i * channels * 2;
      if (colorType === 0) {
        colorBytes[i] = pixels[base] ?? 0;
      } else if (colorType === 4 && alphaBytes) {
        colorBytes[i] = pixels[base] ?? 0;
        const a = pixels[base + 2] ?? 255;
        alphaBytes[i] = a;
        if (a < 255) {
          hasTransparency = true;
        }
      } else if (colorType === 2) {
        colorBytes[i * 3] = pixels[base] ?? 0;
        colorBytes[i * 3 + 1] = pixels[base + 2] ?? 0;
        colorBytes[i * 3 + 2] = pixels[base + 4] ?? 0;
      } else if (colorType === 6 && alphaBytes) {
        colorBytes[i * 3] = pixels[base] ?? 0;
        colorBytes[i * 3 + 1] = pixels[base + 2] ?? 0;
        colorBytes[i * 3 + 2] = pixels[base + 4] ?? 0;
        const a = pixels[base + 6] ?? 255;
        alphaBytes[i] = a;
        if (a < 255) {
          hasTransparency = true;
        }
      }
    }
  } else if (colorType === 0 && bitDepth < 8) {
    const maxVal = (1 << bitDepth) - 1;
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * stride;
      for (let x = 0; x < width; x += 1) {
        const sample = readSampleBits(pixels, rowOffset, x * bitDepth, bitDepth);
        colorBytes[y * width + x] = Math.round((sample * 255) / maxVal);
      }
    }
  } else {
    return null;
  }

  const compressedColor = await deflateBytes(colorBytes);
  const compressedAlpha = alphaBytes && hasTransparency ? await deflateBytes(alphaBytes) : null;

  return {
    width,
    height,
    bitsPerComponent: 8,
    colorSpace,
    filter: '/FlateDecode',
    data: compressedColor,
    ...(compressedAlpha
      ? {
          smask: {
            width,
            height,
            data: compressedAlpha,
          },
        }
      : {}),
  };
}

export async function preparePdfImage(photo: PdfImageInput): Promise<PreparedPdfImage | null> {
  if (photo.bytes.byteLength === 0) {
    return null;
  }
  if (photo.mimeType === 'image/jpeg') {
    return parseJpegImage(photo.bytes);
  }
  return decodePngImage(photo.bytes);
}
