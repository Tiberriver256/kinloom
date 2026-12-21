/**
 * Compatibility re-export of the shared zero-dependency ISO/IEC 18004 QR Code
 * encoder & SVG renderer now maintained in `@kinloom/core`.
 */
export {
  generateQrCodeMatrix,
  QR_DEFAULT_QUIET_ZONE_MODULES,
  QR_MAX_UTF8_BYTES,
  type QrCodeMatrix,
  type RenderQrCodeSvgOptions,
  renderQrCodeSvg,
} from '@kinloom/core';
