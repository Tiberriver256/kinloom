import {
  QR_DEFAULT_QUIET_ZONE_MODULES as CORE_QR_DEFAULT_QUIET_ZONE_MODULES,
  QR_MAX_UTF8_BYTES as CORE_QR_MAX_UTF8_BYTES,
  generateQrCodeMatrix as coreGenerateQrCodeMatrix,
  renderQrCodeSvg as coreRenderQrCodeSvg,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  generateQrCodeMatrix,
  QR_DEFAULT_QUIET_ZONE_MODULES,
  QR_MAX_UTF8_BYTES,
  renderQrCodeSvg,
} from './qrCodeSvg.js';

describe('bookPublishing qrCodeSvg compatibility re-export', () => {
  it('re-exports the @kinloom/core QR encoder with identical SVG and matrix output', () => {
    expect(QR_DEFAULT_QUIET_ZONE_MODULES).toBe(CORE_QR_DEFAULT_QUIET_ZONE_MODULES);
    expect(QR_MAX_UTF8_BYTES).toBe(CORE_QR_MAX_UTF8_BYTES);
    expect(generateQrCodeMatrix).toBe(coreGenerateQrCodeMatrix);
    expect(renderQrCodeSvg).toBe(coreRenderQrCodeSvg);

    const url = 'https://archive.example.com/family-chronicle';
    expect(renderQrCodeSvg(url)).toBe(coreRenderQrCodeSvg(url));
    expect(renderQrCodeSvg(url, { darkColor: '#1D2D44', lightColor: '#F5F0E6', quietZoneModules: 6 })).toBe(
      coreRenderQrCodeSvg(url, { darkColor: '#1D2D44', lightColor: '#F5F0E6', quietZoneModules: 6 })
    );
  });
});
