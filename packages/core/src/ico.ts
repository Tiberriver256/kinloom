export interface IcoPngFrame {
  readonly size: number;
  readonly png: Uint8Array;
}

/**
 * Encodes one or more square PNG images (e.g. 16x16, 32x32, 48x48) into a
 * standards-compliant multi-size Windows/browser `.ico` container using
 * runtime-safe `Uint8Array` and `DataView` primitives.
 */
export function encodeIcoFromPngs(frames: readonly IcoPngFrame[]): Uint8Array {
  if (frames.length === 0) {
    throw new RangeError('At least one PNG frame is required to encode an ICO file.');
  }

  const headerSize = 6;
  const entrySize = 16;
  const directorySize = headerSize + frames.length * entrySize;
  const totalDataSize = frames.reduce((sum, frame) => sum + frame.png.byteLength, 0);
  const out = new Uint8Array(directorySize + totalDataSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // ICONDIR header: reserved(0), type(1 = ICO), count
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, frames.length, true);

  let dataOffset = directorySize;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    if (frame === undefined) {
      continue;
    }
    const entryOffset = headerSize + i * entrySize;
    const dimByte = frame.size >= 256 ? 0 : frame.size & 0xff;

    view.setUint8(entryOffset + 0, dimByte); // width
    view.setUint8(entryOffset + 1, dimByte); // height
    view.setUint8(entryOffset + 2, 0); // color palette count
    view.setUint8(entryOffset + 3, 0); // reserved
    view.setUint16(entryOffset + 4, 1, true); // color planes
    view.setUint16(entryOffset + 6, 32, true); // bits per pixel
    view.setUint32(entryOffset + 8, frame.png.byteLength, true); // image data size
    view.setUint32(entryOffset + 12, dataOffset, true); // image data offset

    out.set(frame.png, dataOffset);
    dataOffset += frame.png.byteLength;
  }

  return out;
}
