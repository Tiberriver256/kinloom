import type {
  UiBookBindingStyle,
  UiBookEdition,
  UiBookPaperStock,
  UiBookStatusResponse,
  UiBookTrimPresetId,
} from '../../lib/bookPublishingModel.js';

export interface UiPrepressTrimSpec {
  readonly id: UiBookTrimPresetId;
  readonly shortLabel: string;
  readonly trimWidthIn: number;
  readonly trimHeightIn: number;
  readonly luluTrimToken: string;
  readonly pageScaleFactor: number;
}

export const UI_PREPRESS_TRIM_SPECS: Readonly<Record<UiBookTrimPresetId, UiPrepressTrimSpec>> = {
  'us-letter-landscape': {
    id: 'us-letter-landscape',
    shortLabel: '11 × 8.5\u00A0in.',
    trimWidthIn: 11.0,
    trimHeightIn: 8.5,
    luluTrimToken: '1100X0850',
    pageScaleFactor: 1.0,
  },
  'a4-landscape': {
    id: 'a4-landscape',
    shortLabel: '11.69 × 8.27\u00A0in.',
    trimWidthIn: 11.69,
    trimHeightIn: 8.27,
    luluTrimToken: '1169X0827',
    pageScaleFactor: 0.98,
  },
  'photo-10x8-landscape': {
    id: 'photo-10x8-landscape',
    shortLabel: '10 × 8\u00A0in.',
    trimWidthIn: 10.0,
    trimHeightIn: 8.0,
    luluTrimToken: '1000X0800',
    pageScaleFactor: 1.06,
  },
  'small-9x7-landscape': {
    id: 'small-9x7-landscape',
    shortLabel: '9 × 7\u00A0in.',
    trimWidthIn: 9.0,
    trimHeightIn: 7.0,
    luluTrimToken: '0900X0700',
    pageScaleFactor: 1.16,
  },
  'quarto-8.5x11': {
    id: 'quarto-8.5x11',
    shortLabel: '8.5 × 11\u00A0in.',
    trimWidthIn: 8.5,
    trimHeightIn: 11.0,
    luluTrimToken: '0850X1100',
    pageScaleFactor: 0.96,
  },
  'trade-6x9': {
    id: 'trade-6x9',
    shortLabel: '6 × 9\u00A0in.',
    trimWidthIn: 6.0,
    trimHeightIn: 9.0,
    luluTrimToken: '0600X0900',
    pageScaleFactor: 1.12,
  },
};

export const UI_PAPER_STOCK_PPI: Readonly<Record<UiBookPaperStock, number>> = {
  '80lb-coated-white-color': 444,
  '60lb-uncoated-white-color': 380,
};

export interface LivePrepressPreviewMetrics {
  readonly estimatedPages: number;
  readonly isExactCompiledCount: boolean;
  readonly trimWidthIn: number;
  readonly trimHeightIn: number;
  readonly bleedIn: number;
  readonly bleedWidthIn: number;
  readonly bleedHeightIn: number;
  readonly bleedWidthPx300: number;
  readonly bleedHeightPx300: number;
  readonly insideGutterIn: number;
  readonly outsideMarginIn: number;
  readonly topMarginIn: number;
  readonly bottomMarginIn: number;
  readonly spineWidthIn: number;
  readonly spineWidthMm: number;
  readonly wrapAllowanceIn: number;
  readonly hingeWidthIn: number;
  readonly coverTotalWidthIn: number;
  readonly coverTotalHeightIn: number;
  readonly coverWidthPx300: number;
  readonly coverHeightPx300: number;
  readonly allowSpineText: boolean;
  readonly providerSku: string;
}

function roundToThousandth(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function ceilToSixteenthInch(inches: number): number {
  return Math.ceil(inches * 16) / 16;
}

export function normalizeHardcoverPageEstimate(rawPages: number): number {
  const clamped = Math.max(24, Math.min(800, Math.round(rawPages)));
  return clamped % 2 === 0 ? clamped : clamped + 1;
}

export function computeLiveSpineWidthIn(pageCount: number, paperStock: UiBookPaperStock): number {
  const pages = normalizeHardcoverPageEstimate(pageCount);
  if (paperStock === '80lb-coated-white-color') {
    if (pages <= 84) return 0.25;
    if (pages <= 140) return 0.5;
    if (pages <= 168) return 0.625;
    if (pages <= 194) return 0.6875;
    if (pages <= 222) return 0.75;
  }
  const ppi = UI_PAPER_STOCK_PPI[paperStock];
  return roundToThousandth(ceilToSixteenthInch(pages / ppi + 0.25));
}

export function resolveLiveLuluPodSku(params: {
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
}): string {
  const trimToken = UI_PREPRESS_TRIM_SPECS[params.trimPreset].luluTrimToken;
  const paperToken = params.paperStock === '80lb-coated-white-color' ? '080CW444' : '060UC444';
  const finishToken = params.binding === 'hardcover-casewrap-glossy' ? 'GXX' : 'MXX';
  return `${trimToken}.FC.PRE.CW.${paperToken}.${finishToken}`;
}

export function computeLivePrepressMetrics(params: {
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
  readonly edition: UiBookEdition;
  readonly includeLiving: boolean;
  readonly branchId: string;
  readonly status: UiBookStatusResponse | null;
  readonly exactCompiledPages?: number | null | undefined;
  readonly exactCompiledSpineIn?: number | null | undefined;
}): LivePrepressPreviewMetrics {
  const spec = UI_PREPRESS_TRIM_SPECS[params.trimPreset];
  const defaultTrim = params.status?.defaults.trim_preset ?? 'us-letter-landscape';
  const defaultTrimSpec = UI_PREPRESS_TRIM_SPECS[defaultTrim];

  let estimatedPages: number;
  let isExactCompiledCount = false;

  if (typeof params.exactCompiledPages === 'number' && params.exactCompiledPages >= 24) {
    estimatedPages = normalizeHardcoverPageEstimate(params.exactCompiledPages);
    isExactCompiledCount = true;
  } else {
    const baseEstimated = params.status?.readiness?.estimated_pages ?? 24;
    const includedPeople = params.status?.readiness?.included_people ?? 0;
    const excludedLiving = params.status?.readiness?.excluded_living_people ?? 0;

    let raw = baseEstimated * (spec.pageScaleFactor / defaultTrimSpec.pageScaleFactor);
    if (params.edition === 'private' && params.includeLiving && excludedLiving > 0 && includedPeople > 0) {
      raw += excludedLiving * 1.5 * spec.pageScaleFactor;
    }
    if (params.branchId && (params.status?.branches.length ?? 0) > 1) {
      // Conservative branch subset reduction before server compilation
      const branchFactor = Math.max(0.45, 1 / Math.min(2.2, params.status?.branches.length ?? 1));
      raw = Math.max(24, 18 + (raw - 18) * branchFactor);
    }
    estimatedPages = normalizeHardcoverPageEstimate(raw);
  }

  const spineWidthIn =
    isExactCompiledCount && typeof params.exactCompiledSpineIn === 'number' && params.exactCompiledSpineIn > 0
      ? params.exactCompiledSpineIn
      : computeLiveSpineWidthIn(estimatedPages, params.paperStock);
  const spineWidthMm = Math.round(spineWidthIn * 25.4 * 10) / 10;

  const isNarrowPortrait = spec.trimWidthIn <= 6.8;
  const isMediumWidth = spec.trimWidthIn <= 8.8;
  const isCompactHeight = spec.trimHeightIn <= 7.5;

  const baseGutter =
    estimatedPages <= 150 ? 0.625 : estimatedPages <= 300 ? 0.75 : estimatedPages <= 500 ? 0.875 : 1.0;
  const insideGutterIn = Math.max(baseGutter, isNarrowPortrait ? 0.65 : 0.875);
  const outsideMarginIn = isNarrowPortrait ? 0.55 : isMediumWidth ? 0.68 : 0.825;
  const topMarginIn = isCompactHeight ? 0.66 : isNarrowPortrait ? 0.68 : 0.78;
  const bottomMarginIn = isCompactHeight ? 0.82 : isNarrowPortrait ? 0.84 : 0.96;

  const bleedIn = 0.125;
  const bleedWidthIn = roundToThousandth(spec.trimWidthIn + 2 * bleedIn);
  const bleedHeightIn = roundToThousandth(spec.trimHeightIn + 2 * bleedIn);

  const wrapAllowanceIn = 0.75;
  const hingeWidthIn = 0.375;
  const coverTotalWidthIn = roundToThousandth(2 * wrapAllowanceIn + 2 * spec.trimWidthIn + spineWidthIn);
  const coverTotalHeightIn = roundToThousandth(2 * wrapAllowanceIn + spec.trimHeightIn);
  const allowSpineText = estimatedPages >= 80 && spineWidthIn >= 0.375;

  return {
    estimatedPages,
    isExactCompiledCount,
    trimWidthIn: spec.trimWidthIn,
    trimHeightIn: spec.trimHeightIn,
    bleedIn,
    bleedWidthIn,
    bleedHeightIn,
    bleedWidthPx300: Math.round(bleedWidthIn * 300),
    bleedHeightPx300: Math.round(bleedHeightIn * 300),
    insideGutterIn,
    outsideMarginIn,
    topMarginIn,
    bottomMarginIn,
    spineWidthIn,
    spineWidthMm,
    wrapAllowanceIn,
    hingeWidthIn,
    coverTotalWidthIn,
    coverTotalHeightIn,
    coverWidthPx300: Math.round(coverTotalWidthIn * 300),
    coverHeightPx300: Math.round(coverTotalHeightIn * 300),
    allowSpineText,
    providerSku: resolveLiveLuluPodSku({
      trimPreset: params.trimPreset,
      binding: params.binding,
      paperStock: params.paperStock,
    }),
  };
}
