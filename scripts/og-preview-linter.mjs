import fs from 'node:fs';
import { createRequire } from 'node:module';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import sharp from 'sharp';
import { KINLOOM_OG_DIMENSIONS } from '../packages/core/dist/index.js';
import { getBundledOgFontBuffers } from '../packages/worker/dist/adapters/ogFontData.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const DEFAULT_RIGHT_PANEL = { x: 808, y: 92, width: 310, height: 446 };
const MIN_GUTTER_PX = 36;
const MIN_DUPLICATE_TEXT_LENGTH = 4;
const MARKETING_CREDIT_RE = /\bbuilt with kinloom\b/i;
const MID_WORD_ELLIPSIS_RE = /[A-Za-zÀ-ÿ]…/;

let wasmReadyPromise = null;

async function ensureResvgWasmReady() {
  if (!wasmReadyPromise) {
    wasmReadyPromise = (async () => {
      const require = createRequire(import.meta.url);
      const wasmPath = require.resolve('@resvg/resvg-wasm/index_bg.wasm');
      const bytes = fs.readFileSync(wasmPath);
      const buffer = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      try {
        await initWasm(buffer);
      } catch (err) {
        if (!(err instanceof Error && /already initialized/i.test(err.message))) {
          throw err;
        }
      }
    })().catch((err) => {
      wasmReadyPromise = null;
      throw err;
    });
  }
  await wasmReadyPromise;
}

export function decodeXmlEntities(raw) {
  return raw
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)));
}

export function parsePngHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24) {
    return { validMagic: false, width: 0, height: 0, byteLength: bytes?.byteLength ?? 0 };
  }
  const validMagic = PNG_MAGIC.every((byte, idx) => bytes[idx] === byte);
  if (!validMagic) {
    return { validMagic: false, width: 0, height: 0, byteLength: bytes.byteLength };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    validMagic: true,
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
    byteLength: bytes.byteLength,
  };
}

function parseAttr(attrText, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i');
  const match = re.exec(attrText);
  return match ? match[1] : null;
}

export function extractSvgTextNodes(svg) {
  const nodes = [];
  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match = textRe.exec(svg);
  while (match !== null) {
    const attrs = match[1] ?? '';
    const inner = (match[2] ?? '').replace(/<[^>]+>/g, '');
    const text = decodeXmlEntities(inner).replace(/\s+/g, ' ').trim();
    const xRaw = parseAttr(attrs, 'x');
    const yRaw = parseAttr(attrs, 'y');
    const fontSizeRaw = parseAttr(attrs, 'font-size');
    const textAnchor = parseAttr(attrs, 'text-anchor') ?? 'start';
    nodes.push({
      rawElement: match[0],
      text,
      normalizedText: text.toUpperCase(),
      x: xRaw !== null ? Number.parseFloat(xRaw) : 0,
      y: yRaw !== null ? Number.parseFloat(yRaw) : 0,
      fontSize: fontSizeRaw !== null ? Number.parseFloat(fontSizeRaw) : 0,
      textAnchor,
    });
    match = textRe.exec(svg);
  }
  return nodes;
}

export function extractRightPanelRect(svg) {
  const withoutDefs = svg.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '');
  const translateGroupMatch =
    /<g\s+transform="translate\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)\)">\s*<rect\b([^>]*)\/>/i.exec(
      withoutDefs
    );
  if (translateGroupMatch) {
    const gx = Number.parseFloat(translateGroupMatch[1] ?? '0');
    const gy = Number.parseFloat(translateGroupMatch[2] ?? '0');
    const attrs = translateGroupMatch[3] ?? '';
    const width = Number.parseFloat(parseAttr(attrs, 'width') ?? '0');
    const height = Number.parseFloat(parseAttr(attrs, 'height') ?? '0');
    if (gx >= 600 && width >= 200 && height >= 200) {
      return { x: gx, y: gy, width, height };
    }
  }

  const rectRe = /<rect\b([^>]*)\/>/gi;
  let match = rectRe.exec(withoutDefs);
  while (match !== null) {
    const attrs = match[1] ?? '';
    const x = Number.parseFloat(parseAttr(attrs, 'x') ?? '0');
    const y = Number.parseFloat(parseAttr(attrs, 'y') ?? '0');
    const width = Number.parseFloat(parseAttr(attrs, 'width') ?? '0');
    const height = Number.parseFloat(parseAttr(attrs, 'height') ?? '0');
    if (x >= 600 && width >= 200 && height >= 200) {
      return { x, y, width, height };
    }
    match = rectRe.exec(withoutDefs);
  }
  return { ...DEFAULT_RIGHT_PANEL };
}

export function hasEmbeddedPortraitImage(svg) {
  return /<image\b[^>]*\b(?:href|xlink:href)\s*=\s*"data:image\/[^"]+"/i.test(svg);
}

export async function measureTextNodeBBox(rawTextElement) {
  await ensureResvgWasmReady();
  const wrapperSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${KINLOOM_OG_DIMENSIONS.width} ${KINLOOM_OG_DIMENSIONS.height}" width="${KINLOOM_OG_DIMENSIONS.width}" height="${KINLOOM_OG_DIMENSIONS.height}">${rawTextElement}</svg>`;
  const fonts = getBundledOgFontBuffers();
  const resvg = new Resvg(wrapperSvg, {
    fitTo: { mode: 'width', value: KINLOOM_OG_DIMENSIONS.width },
    font: {
      fontBuffers: [...fonts],
      defaultFontFamily: 'Newsreader',
      serifFamily: 'Newsreader',
      monospaceFamily: 'IBM Plex Mono SemiBold',
    },
  });
  try {
    const bbox = resvg.getBBox();
    if (!bbox) {
      return null;
    }
    return {
      x: Number(bbox.x.toFixed(1)),
      y: Number(bbox.y.toFixed(1)),
      width: Number(bbox.width.toFixed(1)),
      height: Number(bbox.height.toFixed(1)),
      rightX: Number((bbox.x + bbox.width).toFixed(1)),
      bottomY: Number((bbox.y + bbox.height).toFixed(1)),
    };
  } finally {
    resvg.free();
  }
}

async function inspectPortraitFrameVariance(pngBytes, panelRect) {
  const inset = 14;
  const left = Math.max(0, Math.round(panelRect.x + inset));
  const top = Math.max(0, Math.round(panelRect.y + inset));
  const width = Math.max(
    1,
    Math.min(KINLOOM_OG_DIMENSIONS.width - left, Math.round(panelRect.width - inset * 2))
  );
  const height = Math.max(
    1,
    Math.min(KINLOOM_OG_DIMENSIONS.height - top, Math.round(panelRect.height - inset * 2))
  );
  const { data, info } = await sharp(Buffer.from(pngBytes))
    .extract({ left, top, width, height })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const totalPixels = info.width * info.height;
  if (totalPixels === 0) {
    return { nonUniformRatio: 0 };
  }
  const r0 = data[0] ?? 0;
  const g0 = data[1] ?? 0;
  const b0 = data[2] ?? 0;
  let diffPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const delta =
      Math.abs((data[i] ?? 0) - r0) + Math.abs((data[i + 1] ?? 0) - g0) + Math.abs((data[i + 2] ?? 0) - b0);
    if (delta > 12) {
      diffPixels += 1;
    }
  }
  return { nonUniformRatio: diffPixels / totalPixels };
}

export async function lintOgCard(params) {
  const {
    id,
    svg,
    pngBytes,
    expectPortrait = false,
    portraitFallbackTriggered = false,
    allowMarketingCredit = false,
  } = params;

  const errors = [];
  const warnings = [];

  const pngInfo = parsePngHeader(pngBytes);
  if (!pngInfo.validMagic) {
    errors.push({
      code: 'invalid-png',
      message: 'Output buffer is missing valid PNG magic bytes.',
    });
  } else if (
    pngInfo.width !== KINLOOM_OG_DIMENSIONS.width ||
    pngInfo.height !== KINLOOM_OG_DIMENSIONS.height
  ) {
    errors.push({
      code: 'invalid-png',
      message: `PNG dimensions ${pngInfo.width}x${pngInfo.height} do not match expected ${KINLOOM_OG_DIMENSIONS.width}x${KINLOOM_OG_DIMENSIONS.height}.`,
    });
  }

  const textNodes = extractSvgTextNodes(svg);
  const rightPanel = extractRightPanelRect(svg);

  const counts = new Map();
  for (const node of textNodes) {
    if (node.normalizedText.length < MIN_DUPLICATE_TEXT_LENGTH) {
      continue;
    }
    counts.set(node.normalizedText, (counts.get(node.normalizedText) ?? 0) + 1);
  }
  const duplicateStrings = [];
  for (const [text, count] of counts.entries()) {
    if (count > 1) {
      duplicateStrings.push({ text, count });
      errors.push({
        code: 'duplicate-text',
        message: `Duplicate visible string "${text}" appears ${count} times on the same card.`,
      });
    }
  }

  if (!allowMarketingCredit) {
    for (const node of textNodes) {
      if (MARKETING_CREDIT_RE.test(node.text)) {
        errors.push({
          code: 'marketing-credit',
          message: `Unexpected marketing text "${node.text}" rendered on default OG card.`,
        });
      }
    }
  }

  for (const node of textNodes) {
    if (MID_WORD_ELLIPSIS_RE.test(node.text)) {
      errors.push({
        code: 'mid-word-truncation',
        message: `Text "${node.text}" contains a mid-word or word-clipped ellipsis.`,
      });
    }
  }

  const textBoxes = [];
  let maxLeftTextRightX = 0;
  for (const node of textNodes) {
    if (!node.text) {
      continue;
    }
    const bbox = await measureTextNodeBBox(node.rawElement);
    if (!bbox) {
      continue;
    }
    const isLeftColumn = node.x < rightPanel.x && node.textAnchor !== 'end';
    const collidesWithFrame = isLeftColumn && bbox.rightX > rightPanel.x;
    const tightGutter = isLeftColumn && !collidesWithFrame && rightPanel.x - bbox.rightX < MIN_GUTTER_PX;

    if (isLeftColumn && bbox.rightX > maxLeftTextRightX) {
      maxLeftTextRightX = bbox.rightX;
    }

    textBoxes.push({
      text: node.text,
      fontSize: node.fontSize,
      isLeftColumn,
      collidesWithFrame,
      ...bbox,
    });

    if (collidesWithFrame) {
      const overflowPx = Number((bbox.rightX - rightPanel.x).toFixed(1));
      errors.push({
        code: 'text-frame-collision',
        message: `Text "${node.text}" extends to x=${bbox.rightX}px, colliding with right panel at x=${rightPanel.x}px (+${overflowPx}px overflow).`,
      });
    } else if (tightGutter) {
      const gapPx = Number((rightPanel.x - bbox.rightX).toFixed(1));
      errors.push({
        code: 'text-gutter-too-tight',
        message: `Text "${node.text}" reaches x=${bbox.rightX}px, leaving only ${gapPx}px before right panel x=${rightPanel.x}px (minimum ${MIN_GUTTER_PX}px).`,
      });
    }
  }

  const embeddedImage = hasEmbeddedPortraitImage(svg);
  if (expectPortrait) {
    if (!embeddedImage) {
      const reason = portraitFallbackTriggered
        ? `Portrait was dropped by the recommendedMaxBytes (${KINLOOM_OG_DIMENSIONS.recommendedMaxBytes} bytes) fallback and replaced by the pedigree placeholder.`
        : 'Portrait was expected but no embedded <image href="data:image/..."> element was rendered in the SVG.';
      errors.push({
        code: 'missing-portrait',
        message: reason,
      });
    } else if (pngInfo.validMagic && pngInfo.width === KINLOOM_OG_DIMENSIONS.width) {
      const { nonUniformRatio } = await inspectPortraitFrameVariance(pngBytes, rightPanel);
      if (nonUniformRatio < 0.01) {
        errors.push({
          code: 'missing-portrait',
          message:
            'Embedded portrait <image> rasterized as a blank uniform frame (for example an unsupported WebP data URI in resvg).',
        });
      }
    }
  }

  return {
    id,
    ok: errors.length === 0,
    errors,
    warnings,
    metrics: {
      pngBytes: pngInfo.byteLength,
      width: pngInfo.width,
      height: pngInfo.height,
      rightPanel,
      maxLeftTextRightX,
      hasEmbeddedImage: embeddedImage,
      portraitFallbackTriggered,
      duplicateStrings,
      textBoxes,
    },
  };
}

export async function lintOgDeck(cards) {
  const results = [];
  for (const card of cards) {
    results.push(await lintOgCard(card));
  }
  const errorCount = results.reduce((sum, r) => sum + r.errors.length, 0);
  const warningCount = results.reduce((sum, r) => sum + r.warnings.length, 0);
  const failedCards = results.filter((r) => !r.ok).length;
  return {
    ok: errorCount === 0,
    totalCards: results.length,
    failedCards,
    errorCount,
    warningCount,
    results,
  };
}
