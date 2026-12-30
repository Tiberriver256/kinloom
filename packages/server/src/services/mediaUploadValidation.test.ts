import { describe, expect, it, vi } from 'vitest';
import { KinloomHttpError } from '../errors.js';
import * as imageMetadataStripper from './imageMetadataStripper.js';
import {
  type MediaUploadRejectionInfo,
  matchesMagicBytesForMime,
  normalizeUploadMimeType,
  rejectMediaUpload,
  toOwnedArrayBuffer,
  validateAndSanitizeImageUpload,
  validateAndSanitizeMediaUpload,
} from './mediaUploadValidation.js';

describe('mediaUploadValidation', () => {
  it('normalizes Content-Type headers, checks magic bytes across formats, and maps rejection reasons to HTTP statuses', () => {
    expect(normalizeUploadMimeType('  IMAGE/JPEG ; charset=binary ')).toBe('image/jpeg');
    expect(normalizeUploadMimeType('')).toBe('');

    expect(matchesMagicBytesForMime('image/png', new Uint8Array([0x89, 0x50]))).toBe(false);
    expect(matchesMagicBytesForMime('image/gif', new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe(
      true
    );
    expect(matchesMagicBytesForMime('image/gif', new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]))).toBe(
      true
    );
    expect(matchesMagicBytesForMime('image/gif', new Uint8Array([0x00, 0x01]))).toBe(false);
    expect(matchesMagicBytesForMime('application/pdf', new Uint8Array([0x25, 0x50]))).toBe(false);
    expect(matchesMagicBytesForMime('audio/mpeg', new Uint8Array([0x01, 0x02]))).toBe(true);

    const rejections: MediaUploadRejectionInfo[] = [];
    expect(() =>
      rejectMediaUpload({
        reason: 'file_too_large',
        contentType: 'image/jpeg',
        sizeBytes: 2048,
        maxBytes: 1024,
        message: 'Too large',
        onUploadRejected: (info) => rejections.push(info),
      })
    ).toThrow(KinloomHttpError);

    expect(rejections).toEqual([
      {
        reason: 'file_too_large',
        status: 413,
        contentType: 'image/jpeg',
        sizeBytes: 2048,
        maxBytes: 1024,
      },
    ]);
  });

  it('maps unexpected non-KinloomHttpError stripImageMetadata failures to 415 UNSUPPORTED_MEDIA_TYPE with magic_bytes_mismatch telemetry', () => {
    const spy = vi.spyOn(imageMetadataStripper, 'stripImageMetadata').mockImplementation(() => {
      throw new RangeError('unexpected parser error');
    });

    try {
      const rejections: MediaUploadRejectionInfo[] = [];
      const jpegMagic = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

      expect(() =>
        validateAndSanitizeMediaUpload({
          bytes: jpegMagic,
          contentType: 'image/jpeg',
          preserveOrientation: true,
          onUploadRejected: (info) => rejections.push(info),
          validateEarly: () => undefined,
        })
      ).toThrowError(
        expect.objectContaining({
          status: 415,
          code: 'UNSUPPORTED_MEDIA_TYPE',
        })
      );

      expect(() =>
        validateAndSanitizeImageUpload({
          bytes: jpegMagic,
          contentType: 'image/jpeg',
          maxBytes: 1024,
          allowedMimes: new Set(['image/jpeg']),
          preserveOrientation: false,
          onUploadRejected: (info) => rejections.push(info),
        })
      ).toThrowError(
        expect.objectContaining({
          status: 415,
          code: 'UNSUPPORTED_MEDIA_TYPE',
        })
      );

      expect(rejections).toEqual([
        {
          reason: 'magic_bytes_mismatch',
          status: 415,
          contentType: 'image/jpeg',
          sizeBytes: 4,
        },
        {
          reason: 'magic_bytes_mismatch',
          status: 415,
          contentType: 'image/jpeg',
          sizeBytes: 4,
        },
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('reuses tight fresh ArrayBuffers from stripping and copies original or subarray inputs', () => {
    const original = new Uint8Array([1, 2, 3, 4]);
    const sameRefBuf = toOwnedArrayBuffer(original, original);
    expect(sameRefBuf).not.toBe(original.buffer);
    expect(new Uint8Array(sameRefBuf)).toEqual(original);

    const freshTight = new Uint8Array([5, 6, 7]);
    const reusedBuf = toOwnedArrayBuffer(freshTight, original);
    expect(reusedBuf).toBe(freshTight.buffer);

    const subarrayView = freshTight.subarray(1);
    const copiedSubarrayBuf = toOwnedArrayBuffer(subarrayView, original);
    expect(copiedSubarrayBuf).not.toBe(freshTight.buffer);
    expect(new Uint8Array(copiedSubarrayBuf)).toEqual(new Uint8Array([6, 7]));
  });
});
