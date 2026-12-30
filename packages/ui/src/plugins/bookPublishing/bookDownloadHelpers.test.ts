import { describe, expect, it } from 'vitest';
import type {
  UiBookCachedRender,
  UiBookMemberStatusResponse,
  UiBookVolumePlan,
  UiBookVolumePlanEntry,
} from '../../lib/bookPublishingModel.js';
import {
  EPUB_PROGRESS_STEPS,
  formatBatchCompileLabel,
  formatEditionBadgeLabel,
  formatElapsedTime,
  formatFileSizeKb,
  formatVolumeCompileLabel,
  getFormatMeta,
  inferCachedFormat,
  PDF_PROGRESS_STEPS,
  resolveAvailableFormats,
  resolveInitialMemberFormat,
  resolveVolumePlanForFormat,
  shouldRefreshVolumePlanOnError,
  supportsInlineBookPdfModal,
} from './bookDownloadHelpers.js';

function makeCachedRender(overrides: Partial<UiBookCachedRender> = {}): UiBookCachedRender {
  return {
    content_hash: 'hash-abc',
    compiled_at: '2026-01-01T00:00:00Z',
    renderer: 'deterministic-pdf',
    up_to_date: true,
    spec: {
      title: 'Archive Book',
      subtitle: '',
      dedication: '',
      trimPreset: 'quarto-8.5x11',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      edition: 'public',
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    },
    report: {
      title: 'Archive Book',
      subtitle: '',
      edition: 'public',
      colophonNotice: 'Privacy-redacted',
      counts: {
        includedPeople: 12,
        excludedLivingPeople: 2,
        includedMedia: 4,
        excludedLivingMedia: 1,
        rawContentPages: 40,
        paddingPages: 0,
        finalPageCount: 40,
      },
      coverDimensions: {
        totalWidthIn: 17.5,
        totalHeightIn: 11.25,
        spineWidthIn: 0.5,
        allowSpineText: true,
        providerSku: 'SKU-1',
      },
      warnings: [],
    },
    artifacts: {
      interior_pdf_url: '/api/books/interior.pdf',
      cover_pdf_url: '/api/books/cover.pdf',
      interior_bytes: 204800,
      cover_bytes: 51200,
      expires_at: '2026-01-02T00:00:00Z',
    },
    ...overrides,
  };
}

function makeVolumeEntry(overrides: Partial<UiBookVolumePlanEntry> = {}): UiBookVolumePlanEntry {
  return {
    volume_number: 1,
    total_volumes: 3,
    roman_numeral: 'I',
    volume_key: 'vol-1',
    title: 'Volume I: Founders',
    subtitle: '1800–1899',
    people_count: 50,
    cited_sources_count: 10,
    media_count: 8,
    estimated_pages: 180,
    segments: [],
    ...overrides,
  };
}

function makeVolumePlan(overrides: Partial<UiBookVolumePlan> = {}): UiBookVolumePlan {
  return {
    is_multi_volume: true,
    total_volumes: 3,
    total_people_count: 150,
    total_estimated_pages: 540,
    max_volume_pages: 200,
    volumes: [
      makeVolumeEntry({ volume_number: 1, roman_numeral: 'I', volume_key: 'vol-1' }),
      makeVolumeEntry({ volume_number: 2, roman_numeral: 'II', volume_key: 'vol-2' }),
      makeVolumeEntry({ volume_number: 3, roman_numeral: 'III', volume_key: 'vol-3' }),
    ],
    ...overrides,
  };
}

function makeStatus(overrides: Partial<UiBookMemberStatusResponse> = {}): UiBookMemberStatusResponse {
  return {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    epub_available: true,
    branches: [],
    readiness: null,
    ...overrides,
  };
}

describe('bookDownloadHelpers', () => {
  describe('formatFileSizeKb', () => {
    it('returns 0 KB for non-finite, zero, or negative byte counts', () => {
      expect(formatFileSizeKb(0)).toBe('0 KB');
      expect(formatFileSizeKb(-512)).toBe('0 KB');
      expect(formatFileSizeKb(Number.NaN)).toBe('0 KB');
      expect(formatFileSizeKb(Number.POSITIVE_INFINITY)).toBe('0 KB');
    });

    it('clamps small positive sizes to at least 1 KB and formats KB/MB cleanly', () => {
      expect(formatFileSizeKb(1)).toBe('1 KB');
      expect(formatFileSizeKb(400)).toBe('1 KB');
      expect(formatFileSizeKb(1536)).toBe('2 KB');
      expect(formatFileSizeKb(1024 * 1024)).toBe('1.0 MB');
      expect(formatFileSizeKb(2.5 * 1024 * 1024)).toBe('2.5 MB');
    });
  });

  describe('formatElapsedTime', () => {
    it('formats seconds as m:ss with zero-padded seconds and clamps negatives', () => {
      expect(formatElapsedTime(-10)).toBe('0:00');
      expect(formatElapsedTime(0)).toBe('0:00');
      expect(formatElapsedTime(5.9)).toBe('0:05');
      expect(formatElapsedTime(10)).toBe('0:10');
      expect(formatElapsedTime(65)).toBe('1:05');
      expect(formatElapsedTime(600)).toBe('10:00');
    });
  });

  describe('getFormatMeta', () => {
    it('returns metadata for each known download format', () => {
      expect(getFormatMeta('portrait-pdf').shortLabel).toBe('Portrait PDF');
      expect(getFormatMeta('landscape-pdf').shortLabel).toBe('Landscape PDF');
      expect(getFormatMeta('epub').shortLabel).toBe('Kindle EPUB');
    });
  });

  describe('inferCachedFormat', () => {
    it('prefers explicit cached.format when present', () => {
      const cached = makeCachedRender({ format: 'landscape-pdf' });
      expect(inferCachedFormat(cached)).toBe('landscape-pdf');
    });

    it('infers epub when epub_url is present without explicit format', () => {
      const base = makeCachedRender();
      const cached = makeCachedRender({
        artifacts: { ...base.artifacts, epub_url: '/api/books/family.epub' },
      });
      expect(inferCachedFormat(cached)).toBe('epub');
    });

    it('infers landscape-pdf vs portrait-pdf from trimPreset when format is omitted', () => {
      const base = makeCachedRender();
      expect(
        inferCachedFormat(makeCachedRender({ spec: { ...base.spec, trimPreset: 'us-letter-landscape' } }))
      ).toBe('landscape-pdf');
      expect(
        inferCachedFormat(makeCachedRender({ spec: { ...base.spec, trimPreset: 'quarto-8.5x11' } }))
      ).toBe('portrait-pdf');
    });
  });

  describe('resolveAvailableFormats', () => {
    it('filters to cached formats only when canCompile is false', () => {
      const portrait = makeCachedRender({ format: 'portrait-pdf' });
      const epub = makeCachedRender({ format: 'epub' });
      const statusWithMap = makeStatus({
        cached_renders_by_format: { 'portrait-pdf': portrait, epub },
      });
      expect(resolveAvailableFormats(statusWithMap, false).map((f) => f.id)).toEqual([
        'portrait-pdf',
        'epub',
      ]);

      const statusWithLegacy = makeStatus({
        cached_render: makeCachedRender({ format: 'landscape-pdf' }),
      });
      expect(resolveAvailableFormats(statusWithLegacy, false).map((f) => f.id)).toEqual(['landscape-pdf']);

      const statusEmpty = makeStatus();
      expect(resolveAvailableFormats(statusEmpty, false)).toEqual([]);
    });

    it('uses pdf_available, epub_available, and cached_renders_by_format when canCompile is true', () => {
      expect(
        resolveAvailableFormats(makeStatus({ pdf_available: true, epub_available: true }), true).map(
          (f) => f.id
        )
      ).toEqual(['portrait-pdf', 'landscape-pdf', 'epub']);

      expect(
        resolveAvailableFormats(makeStatus({ pdf_available: false, epub_available: true }), true).map(
          (f) => f.id
        )
      ).toEqual(['epub']);

      expect(
        resolveAvailableFormats(
          makeStatus({
            pdf_available: false,
            epub_available: false,
            cached_renders_by_format: { 'landscape-pdf': makeCachedRender({ format: 'landscape-pdf' }) },
          }),
          true
        ).map((f) => f.id)
      ).toEqual(['landscape-pdf']);
    });
  });

  describe('resolveInitialMemberFormat', () => {
    it('selects epub when pdf is unavailable and epub is available', () => {
      expect(resolveInitialMemberFormat(makeStatus({ pdf_available: false, epub_available: true }))).toBe(
        'epub'
      );
    });

    it('prefers portrait-pdf when cached in cached_renders_by_format', () => {
      expect(
        resolveInitialMemberFormat(
          makeStatus({
            cached_renders_by_format: { 'portrait-pdf': makeCachedRender({ format: 'portrait-pdf' }) },
            cached_render: makeCachedRender({ format: 'landscape-pdf' }),
          })
        )
      ).toBe('portrait-pdf');
    });

    it('falls back to inferred cached_render format, then portrait-pdf', () => {
      expect(
        resolveInitialMemberFormat(
          makeStatus({ cached_render: makeCachedRender({ format: 'landscape-pdf' }) })
        )
      ).toBe('landscape-pdf');
      expect(resolveInitialMemberFormat(makeStatus())).toBe('portrait-pdf');
    });
  });

  describe('resolveVolumePlanForFormat', () => {
    it('returns null for null status', () => {
      expect(resolveVolumePlanForFormat(null, 'portrait-pdf', '')).toBeNull();
    });

    it('prefers format-specific plans and prevents EPUB from falling back to PDF branch plans', () => {
      const epubPlan = makeVolumePlan({ total_volumes: 2 });
      const pdfBranchPlan = makeVolumePlan({ total_volumes: 4 });
      const status = makeStatus({
        volume_plans_by_format: { epub: { '': epubPlan } },
        volume_plans_by_branch: { '': pdfBranchPlan, branchA: pdfBranchPlan },
        volume_plan: pdfBranchPlan,
      });

      expect(resolveVolumePlanForFormat(status, 'epub', '')).toBe(epubPlan);
      expect(resolveVolumePlanForFormat(status, 'epub', 'branchA')).toBeNull();
      expect(resolveVolumePlanForFormat(status, 'portrait-pdf', 'branchA')).toBe(pdfBranchPlan);
    });

    it('falls back to root volume_plan only for empty branchId on PDF formats', () => {
      const rootPlan = makeVolumePlan({ total_volumes: 2 });
      const status = makeStatus({ volume_plan: rootPlan });

      expect(resolveVolumePlanForFormat(status, 'portrait-pdf', '')).toBe(rootPlan);
      expect(resolveVolumePlanForFormat(status, 'landscape-pdf', 'branch-1')).toBeNull();
    });
  });

  describe('formatEditionBadgeLabel', () => {
    it('formats multi-volume, single EPUB, and single PDF badges', () => {
      const multiPlan = makeVolumePlan({ is_multi_volume: true, total_volumes: 3 });
      const singlePlan = makeVolumePlan({ is_multi_volume: false, total_volumes: 1 });
      const status = makeStatus({
        volume_plans_by_format: {
          'portrait-pdf': { '': multiPlan },
          'landscape-pdf': { '': singlePlan },
        },
      });

      expect(formatEditionBadgeLabel(status, 'portrait-pdf', '')).toBe('3 volumes');
      expect(formatEditionBadgeLabel(status, 'landscape-pdf', '')).toBe('1 volume');
      expect(formatEditionBadgeLabel(status, 'epub', '')).toBe('Single e-book');
    });
  });

  describe('shouldRefreshVolumePlanOnError', () => {
    it('returns true for volume error codes and matching error messages', () => {
      expect(shouldRefreshVolumePlanOnError({ code: 'INVALID_VOLUME_NUMBER' })).toBe(true);
      expect(shouldRefreshVolumePlanOnError({ code: 'BOOK_TOO_LARGE' })).toBe(true);
      expect(shouldRefreshVolumePlanOnError(new Error('Volume 4 is out of range'))).toBe(true);
      expect(
        shouldRefreshVolumePlanOnError('Exceeds single-request PDF render limit; request a volume.')
      ).toBe(true);
    });

    it('returns false for unrelated errors', () => {
      expect(shouldRefreshVolumePlanOnError(new Error('Network timeout'))).toBe(false);
      expect(shouldRefreshVolumePlanOnError({ code: 'UNAUTHORIZED' })).toBe(false);
      expect(shouldRefreshVolumePlanOnError(null)).toBe(false);
    });
  });

  describe('formatBatchCompileLabel', () => {
    it('formats compiling states with and without an active volume number', () => {
      expect(
        formatBatchCompileLabel({
          compiling: true,
          activeVolumeNumber: 2,
          totalVolumes: 4,
          remainingCount: 2,
          readyCount: 2,
          shortLabel: 'Portrait PDF',
        })
      ).toBe('Generating Volume 2 of 4…');

      expect(
        formatBatchCompileLabel({
          compiling: true,
          activeVolumeNumber: null,
          totalVolumes: 4,
          remainingCount: 4,
          readyCount: 0,
          shortLabel: 'Kindle EPUB',
        })
      ).toBe('Generating Kindle EPUB Set…');
    });

    it('formats rebuild, refresh, remaining (singular/plural), and generate-all labels when idle', () => {
      expect(
        formatBatchCompileLabel({
          compiling: false,
          activeVolumeNumber: null,
          totalVolumes: 3,
          remainingCount: 0,
          readyCount: 3,
          shortLabel: 'Portrait PDF',
        })
      ).toBe('Rebuild All 3 Volumes');

      expect(
        formatBatchCompileLabel({
          compiling: false,
          activeVolumeNumber: null,
          totalVolumes: 3,
          remainingCount: 0,
          readyCount: 3,
          shortLabel: 'Portrait PDF',
          isUpToDate: true,
        })
      ).toBe('Refresh Download Links');

      expect(
        formatBatchCompileLabel({
          compiling: false,
          activeVolumeNumber: null,
          totalVolumes: 3,
          remainingCount: 1,
          readyCount: 2,
          shortLabel: 'Portrait PDF',
        })
      ).toBe('Generate Remaining 1 Volume');

      expect(
        formatBatchCompileLabel({
          compiling: false,
          activeVolumeNumber: null,
          totalVolumes: 4,
          remainingCount: 2,
          readyCount: 2,
          shortLabel: 'Portrait PDF',
        })
      ).toBe('Generate Remaining 2 Volumes');

      expect(
        formatBatchCompileLabel({
          compiling: false,
          activeVolumeNumber: null,
          totalVolumes: 3,
          remainingCount: 3,
          readyCount: 0,
          shortLabel: 'Portrait PDF',
        })
      ).toBe('Generate All 3 Volumes');
    });
  });

  describe('formatVolumeCompileLabel', () => {
    it('uses numeric labels for EPUB and roman numerals for PDF', () => {
      const vol = makeVolumeEntry({ volume_number: 2, roman_numeral: 'II' });
      expect(formatVolumeCompileLabel(vol, true, false)).toBe('Generate Volume 2');
      expect(formatVolumeCompileLabel(vol, true, true)).toBe('Generating Volume 2…');
      expect(formatVolumeCompileLabel(vol, false, false)).toBe('Generate Vol. II');
      expect(formatVolumeCompileLabel(vol, false, true)).toBe('Generating Vol. II…');
    });
  });

  describe('progress step constants', () => {
    it('defines ordered PDF and EPUB compile stages', () => {
      expect(PDF_PROGRESS_STEPS.map((s) => s.stage)).toEqual([
        'checking_cache',
        'preparing_media',
        'typesetting',
        'rendering_interior',
        'rendering_cover',
        'saving',
      ]);
      expect(EPUB_PROGRESS_STEPS.map((s) => s.stage)).toEqual([
        'checking_cache',
        'preparing_media',
        'typesetting',
        'saving',
      ]);
    });
  });

  describe('supportsInlineBookPdfModal', () => {
    const withNavigator = (
      overrides: { pdfViewerEnabled?: boolean | undefined; userAgent?: string; maxTouchPoints?: number },
      fn: () => void
    ): void => {
      const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          pdfViewerEnabled: overrides.pdfViewerEnabled,
          userAgent: overrides.userAgent ?? 'Mozilla/5.0 (X11; Linux x86_64) Chrome/135.0.0.0',
          maxTouchPoints: overrides.maxTouchPoints ?? 0,
        },
      });
      try {
        fn();
      } finally {
        if (origDesc) {
          Object.defineProperty(globalThis, 'navigator', origDesc);
        }
      }
    };

    it('returns true on desktop browsers and when pdfViewerEnabled is true or undefined', () => {
      withNavigator({ pdfViewerEnabled: true }, () => {
        expect(supportsInlineBookPdfModal()).toBe(true);
      });
      withNavigator({ pdfViewerEnabled: undefined }, () => {
        expect(supportsInlineBookPdfModal()).toBe(true);
      });
    });

    it('returns false on Android Chrome where navigator.pdfViewerEnabled is false', () => {
      withNavigator(
        {
          pdfViewerEnabled: false,
          userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/135.0.0.0 Mobile',
          maxTouchPoints: 5,
        },
        () => {
          expect(supportsInlineBookPdfModal()).toBe(false);
        }
      );
    });

    it('returns false on iPhone/iPad Safari and iPadOS desktop-mode user agents', () => {
      withNavigator(
        {
          pdfViewerEnabled: true,
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
          maxTouchPoints: 5,
        },
        () => {
          expect(supportsInlineBookPdfModal()).toBe(false);
        }
      );
      withNavigator(
        {
          pdfViewerEnabled: true,
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
          maxTouchPoints: 5,
        },
        () => {
          expect(supportsInlineBookPdfModal()).toBe(false);
        }
      );
    });
  });
});
