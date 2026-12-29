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
  readonly decodeParms?: string | undefined;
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
  const payload: Uint8Array<ArrayBuffer> =
    input.buffer instanceof ArrayBuffer ? (input as Uint8Array<ArrayBuffer>) : new Uint8Array(input);
  const writeDone = writer
    .write(payload)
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

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  const singleChunk = chunks[0];
  if (chunks.length === 1 && singleChunk !== undefined) {
    return singleChunk;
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

/**
 * Streams a PNG IDAT zlib payload through DecompressionStream to enforce the exact
 * expected byte length and scanline filter-type bounds (`0..4`) without retaining
 * any decompressed scanline buffers in memory.
 */
async function validatePngScanlinesStream(
  input: Uint8Array,
  height: number,
  rowSpan: number
): Promise<boolean> {
  const expectedBytes = height * rowSpan;
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  let hasWriteError = false;
  const payload: Uint8Array<ArrayBuffer> =
    input.buffer instanceof ArrayBuffer ? (input as Uint8Array<ArrayBuffer>) : new Uint8Array(input);
  const writeDone = writer
    .write(payload)
    .then(() => writer.close())
    .catch(() => {
      hasWriteError = true;
    });

  let total = 0;
  let nextFilterOffset = 0;
  let rowsChecked = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunkStart = total;
      total += value.byteLength;
      if (total > expectedBytes) {
        throw new Error(`Stream output exceeded limit of ${expectedBytes} bytes`);
      }
      while (rowsChecked < height && nextFilterOffset < total) {
        const ft = value[nextFilterOffset - chunkStart] ?? 255;
        if (ft > 4) {
          throw new Error('Invalid PNG scanline filter type');
        }
        rowsChecked += 1;
        nextFilterOffset += rowSpan;
      }
    }
  } catch (err) {
    await reader.cancel(err).catch(() => undefined);
    await writer.abort(err).catch(() => undefined);
    await writeDone;
    return false;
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
    return false;
  }
  return total === expectedBytes && rowsChecked === height;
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

/**
 * Reconstructs PNG scanlines in-place inside `raw` (writing row `y` at `y * stride`
 * while reading from `y * (stride + 1) + 1`, which is strictly ahead of the write cursor).
 */
function unfilterPngScanlinesInPlace(
  raw: Uint8Array,
  height: number,
  stride: number,
  bpp: number
): Uint8Array | null {
  const rowSpan = stride + 1;
  if (raw.byteLength < height * rowSpan) {
    return null;
  }
  const headLimit = Math.min(bpp, stride);

  for (let y = 0; y < height; y += 1) {
    const rowHeader = y * rowSpan;
    const filterType = raw[rowHeader] ?? 0;
    const rowIn = rowHeader + 1;
    const rowOut = y * stride;
    const prevOut = rowOut - stride;

    switch (filterType) {
      case 0: {
        raw.copyWithin(rowOut, rowIn, rowIn + stride);
        break;
      }
      case 1: {
        for (let x = 0; x < headLimit; x += 1) {
          raw[rowOut + x] = raw[rowIn + x] ?? 0;
        }
        for (let x = headLimit; x < stride; x += 1) {
          raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + (raw[rowOut + x - bpp] ?? 0)) & 0xff;
        }
        break;
      }
      case 2: {
        if (y === 0) {
          raw.copyWithin(rowOut, rowIn, rowIn + stride);
        } else {
          for (let x = 0; x < stride; x += 1) {
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + (raw[prevOut + x] ?? 0)) & 0xff;
          }
        }
        break;
      }
      case 3: {
        if (y === 0) {
          for (let x = 0; x < headLimit; x += 1) {
            raw[rowOut + x] = raw[rowIn + x] ?? 0;
          }
          for (let x = headLimit; x < stride; x += 1) {
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + ((raw[rowOut + x - bpp] ?? 0) >> 1)) & 0xff;
          }
        } else {
          for (let x = 0; x < headLimit; x += 1) {
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + ((raw[prevOut + x] ?? 0) >> 1)) & 0xff;
          }
          for (let x = headLimit; x < stride; x += 1) {
            raw[rowOut + x] =
              ((raw[rowIn + x] ?? 0) + (((raw[rowOut + x - bpp] ?? 0) + (raw[prevOut + x] ?? 0)) >> 1)) &
              0xff;
          }
        }
        break;
      }
      case 4: {
        if (y === 0) {
          for (let x = 0; x < headLimit; x += 1) {
            raw[rowOut + x] = raw[rowIn + x] ?? 0;
          }
          for (let x = headLimit; x < stride; x += 1) {
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + (raw[rowOut + x - bpp] ?? 0)) & 0xff;
          }
        } else {
          for (let x = 0; x < headLimit; x += 1) {
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + (raw[prevOut + x] ?? 0)) & 0xff;
          }
          for (let x = headLimit; x < stride; x += 1) {
            const a = raw[rowOut + x - bpp] ?? 0;
            const b = raw[prevOut + x] ?? 0;
            const c = raw[prevOut + x - bpp] ?? 0;
            const pa = b - c;
            const pb = a - c;
            const pc = pa + pb;
            const apa = pa < 0 ? -pa : pa;
            const apb = pb < 0 ? -pb : pb;
            const apc = pc < 0 ? -pc : pc;
            const pr = apa <= apb && apa <= apc ? a : apb <= apc ? b : c;
            raw[rowOut + x] = ((raw[rowIn + x] ?? 0) + pr) & 0xff;
          }
        }
        break;
      }
      default:
        return null;
    }
  }
  return raw.subarray(0, height * stride);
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

  const firstIdatChunk = idatChunks[0];
  let idat: Uint8Array;
  if (idatChunks.length === 1 && firstIdatChunk !== undefined) {
    idat = firstIdatChunk;
  } else {
    idat = new Uint8Array(idatTotal);
    let idatPos = 0;
    for (const chunk of idatChunks) {
      idat.set(chunk, idatPos);
      idatPos += chunk.byteLength;
    }
  }

  // Zero-recompression PDF 1.4 Predictor 15 pass-through for 8-bit RGB and Grayscale PNGs
  // after streaming decompression-bomb, stream-integrity, and scanline filter-type validation.
  if (bitDepth === 8 && (colorType === 2 || colorType === 0) && trns === null) {
    const valid = await validatePngScanlinesStream(idat, height, stride + 1);
    if (!valid) {
      return null;
    }
    const colors = colorType === 0 ? 1 : 3;
    return {
      width,
      height,
      bitsPerComponent: 8,
      colorSpace: colorType === 0 ? '/DeviceGray' : '/DeviceRGB',
      filter: '/FlateDecode',
      decodeParms: `<< /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${width} >>`,
      data: idat,
    };
  }

  let inflated: Uint8Array;
  try {
    inflated = await inflateBytes(idat, expectedInflatedBytes);
  } catch {
    return null;
  }

  if (inflated.byteLength < expectedInflatedBytes) {
    return null;
  }

  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const pixels = unfilterPngScanlinesInPlace(inflated, height, stride, bpp);
  if (!pixels) {
    return null;
  }

  const pixelCount = width * height;
  const isGrayOnly = colorType === 0 || colorType === 4;
  const colorSpace: '/DeviceRGB' | '/DeviceGray' = isGrayOnly ? '/DeviceGray' : '/DeviceRGB';
  let colorBytes: Uint8Array;
  let alphaBytes: Uint8Array | null = null;
  let hasTransparency = false;

  if (colorType === 2 && bitDepth === 8) {
    colorBytes = pixels.subarray(0, pixelCount * 3);
  } else if (colorType === 6 && bitDepth === 8) {
    let s = 0;
    let d = 0;
    for (let i = 0; i < pixelCount; i += 1) {
      const r = pixels[s] ?? 0;
      const g = pixels[s + 1] ?? 0;
      const b = pixels[s + 2] ?? 0;
      const a = pixels[s + 3] ?? 255;
      pixels[d] = r;
      pixels[d + 1] = g;
      pixels[d + 2] = b;
      if (alphaBytes !== null) {
        alphaBytes[i] = a;
      } else if (a < 255) {
        alphaBytes = new Uint8Array(pixelCount);
        alphaBytes.fill(255, 0, i);
        alphaBytes[i] = a;
        hasTransparency = true;
      }
      s += 4;
      d += 3;
    }
    colorBytes = pixels.subarray(0, pixelCount * 3);
  } else if (colorType === 0 && bitDepth === 8) {
    colorBytes = pixels.subarray(0, pixelCount);
  } else if (colorType === 4 && bitDepth === 8) {
    let s = 0;
    for (let i = 0; i < pixelCount; i += 1) {
      const gray = pixels[s] ?? 0;
      const a = pixels[s + 1] ?? 255;
      pixels[i] = gray;
      if (alphaBytes !== null) {
        alphaBytes[i] = a;
      } else if (a < 255) {
        alphaBytes = new Uint8Array(pixelCount);
        alphaBytes.fill(255, 0, i);
        alphaBytes[i] = a;
        hasTransparency = true;
      }
      s += 2;
    }
    colorBytes = pixels.subarray(0, pixelCount);
  } else if (colorType === 3 && palette) {
    colorBytes = new Uint8Array(pixelCount * 3);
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
    colorBytes = new Uint8Array(pixelCount * (isGrayOnly ? 1 : 3));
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
    colorBytes = new Uint8Array(pixelCount);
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

  let compressedColor: Uint8Array;
  let compressedAlpha: Uint8Array | null = null;
  if (alphaBytes && hasTransparency) {
    [compressedColor, compressedAlpha] = await Promise.all([
      deflateBytes(colorBytes),
      deflateBytes(alphaBytes),
    ]);
  } else {
    compressedColor = await deflateBytes(colorBytes);
  }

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
