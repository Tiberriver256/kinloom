import {
  type ArchiveBundle,
  type BookIntermediateRepresentation,
  compileArchive,
  extractCollectionsFromSnapshot,
  type KinloomServerPluginContext,
} from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import type { NormalizedBookRenderSpec } from './artifactCache.js';
import {
  computeCoverDimensionsOffline,
  computeInteriorGeometry,
  MAX_HARDCOVER_PAGES,
  normalizeBookPageCount,
} from './geometry.js';
import { BookPrivacyError, runBookPrivacyGate } from './privacyGate.js';
import type { BookPublishingRuntimeConfig } from './runtimeContext.js';
import type { BookBuildReport, BookPhysicalSpec } from './types.js';
import { type BookVolumePlan, planArchivalBookVolumes } from './volumePlanner.js';

export function serializeVolumePlan(plan: BookVolumePlan): Record<string, unknown> {
  return {
    is_multi_volume: plan.isMultiVolume,
    total_volumes: plan.totalVolumes,
    total_people_count: plan.totalPeopleCount,
    total_estimated_pages: plan.totalEstimatedPages,
    max_volume_pages: plan.maxVolumePages,
    volumes: plan.volumes.map((v) => ({
      volume_number: v.volumeNumber,
      total_volumes: v.totalVolumes,
      roman_numeral: v.romanNumeral,
      volume_key: v.volumeKey,
      title: v.title,
      subtitle: v.subtitle,
      people_count: v.peopleCount,
      cited_sources_count: v.citedSourcesCount,
      media_count: v.mediaCount,
      estimated_pages: v.estimatedPages,
      segments: v.segments.map((seg) => ({
        chapter_id: seg.chapterId,
        chapter_title: seg.chapterTitle,
        part_index: seg.partIndex,
        part_count: seg.partCount,
        label: seg.label,
        people_count: seg.peopleCount,
        year_span: seg.yearSpan,
        first_person_name: seg.firstPersonName,
        last_person_name: seg.lastPersonName,
      })),
    })),
  };
}

export function buildEpubBuildReportFromIr(params: {
  readonly ir: BookIntermediateRepresentation;
  readonly spec: NormalizedBookRenderSpec;
  readonly chapterCount: number;
}): BookBuildReport {
  const { ir, spec, chapterCount } = params;
  const pageCount = Math.max(1, chapterCount);
  const clampedPrintPageCount = Math.max(24, Math.min(MAX_HARDCOVER_PAGES, pageCount));
  const physicalSpec: BookPhysicalSpec = {
    trimPreset: spec.trimPreset,
    binding: spec.binding,
    paperStock: spec.paperStock,
    interiorPageCount: clampedPrintPageCount,
  };
  const interiorGeometry = computeInteriorGeometry(physicalSpec);
  const coverDimensions = computeCoverDimensionsOffline(physicalSpec);
  let runningPage = 1;
  const chapters = ir.volumes.flatMap((vol) =>
    vol.chapters.map((ch) => {
      const startPage = runningPage;
      runningPage += 1;
      const mediaCount = ch.people.reduce((sum, p) => sum + (p.portraitFile ? 1 : 0) + p.media.length, 0);
      return {
        id: ch.id,
        title: ch.title,
        startPage,
        personCount: ch.people.length,
        mediaCount,
      };
    })
  );
  return {
    title: ir.title,
    subtitle: ir.subtitle,
    familyName: ir.familyName,
    edition: ir.edition,
    colophonNotice: ir.privacyNotice,
    generatedAt: ir.generatedAt,
    scope: {
      branchId: spec.branchId || null,
      rootPersonId: spec.rootPersonId || null,
    },
    counts: {
      includedPeople: ir.stats.includedPeople,
      excludedLivingPeople: ir.stats.excludedLivingPeople,
      includedEvents: ir.stats.includedEvents,
      includedPlaces: ir.stats.includedPlaces,
      includedSources: ir.stats.includedSources,
      includedMedia: ir.stats.includedMedia,
      excludedLivingMedia: ir.stats.excludedLivingMedia,
      includedNarratives: 0,
      rawContentPages: pageCount,
      paddingPages: 0,
      finalPageCount: pageCount,
    },
    spec: {
      trimPreset: spec.trimPreset,
      binding: spec.binding,
      paperStock: spec.paperStock,
      interiorPageCount: pageCount,
    },
    interiorGeometry,
    coverDimensions,
    chapters,
    imageAudits: [],
    warnings: [],
    privacy: {
      edition: ir.edition,
      livingPeopleExcluded: ir.stats.excludedLivingPeople,
      livingMediaExcluded: ir.stats.excludedLivingMedia,
      reviewFlagsDetected: 0,
      reviewFlagsAcknowledged: true,
    },
  };
}

export function wrapBookRenderError(
  stage: string,
  err: unknown,
  pageCountHint?: number,
  volumeTitle?: string
): KinloomHttpError {
  if (err instanceof KinloomHttpError) {
    return err;
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const compact = rawMessage.replace(/\s+/g, ' ').trim().slice(0, 260);
  if (/\b429\b|rate limit|too many requests/i.test(compact)) {
    return new KinloomHttpError(
      429,
      'PDF_RENDERER_BUSY',
      'The PDF rendering service is temporarily busy. Please wait a few seconds and try again.'
    );
  }
  if (/timeout|timed out|\b504\b|\b408\b|navigation timeout/i.test(compact)) {
    const editionLabel = volumeTitle
      ? `${volumeTitle} (${pageCountHint}-page volume)`
      : `This ${pageCountHint}-page edition`;
    const sizeHint =
      pageCountHint && pageCountHint >= 200
        ? ` ${editionLabel} is very large—try selecting a single Family Branch or downloading the Kindle EPUB 3.0 edition instead.`
        : ' Please try again, or select a single Family Branch or Kindle EPUB 3.0.';
    return new KinloomHttpError(
      504,
      'PDF_RENDER_TIMEOUT',
      `Book generation timed out while ${stage}.${sizeHint}`
    );
  }
  if (/\b413\b|payload too large|entity too large|memory|out of memory|oom/i.test(compact)) {
    const subject = volumeTitle ?? 'This complete archive';
    return new KinloomHttpError(
      413,
      'BOOK_TOO_LARGE',
      `${subject} exceeded the single-request PDF render limit while ${stage}. Try selecting a single Family Branch or downloading the Kindle EPUB 3.0 edition.`
    );
  }
  return new KinloomHttpError(
    502,
    'PDF_RENDER_FAILED',
    `Could not finish ${stage}: ${compact || 'unexpected renderer error'}`
  );
}

export async function loadArchiveBundleForBook(
  ports: KinloomServerPorts,
  siteConfig: Parameters<typeof compileArchive>[0]['siteConfig']
): Promise<ArchiveBundle> {
  const snapshot = await ports.repository.loadActiveSnapshot();
  const collections = extractCollectionsFromSnapshot(snapshot);
  const nowIso = ports.clock.nowIso();
  // Compile in 'private' mode here so runBookPrivacyGate() has full visibility into living names
  // to scrub prose, strip portraits, and report accurate excludedLivingPeopleCount!
  const compiled = compileArchive({
    people: collections.people,
    events: collections.events,
    places: collections.places,
    sources: collections.sources,
    kinship: collections.kinship,
    media: collections.media,
    narratives: collections.narratives,
    siteConfig,
    mode: 'private',
    generatedAt: nowIso,
    referenceYear: siteConfig.privacy.referenceYear ?? ports.clock.currentYear(),
    maxRevisionId: snapshot.head_revision_id,
  });
  return compiled.bundle;
}

export async function loadArchiveBundleFastForStatus(
  ports: KinloomServerPorts,
  siteConfig: Parameters<typeof compileArchive>[0]['siteConfig']
): Promise<ArchiveBundle> {
  if (ports.bundleCache && typeof ports.bundleCache.getCached === 'function') {
    try {
      const cached = await ports.bundleCache.getCached(null);
      if (cached.status === 'hit') {
        const rawBody = cached.object.body;
        const parsed =
          cached.object.parsedBundle ??
          (typeof rawBody === 'string'
            ? (JSON.parse(rawBody) as ArchiveBundle)
            : ((await new Response(rawBody as ReadableStream<Uint8Array>).json()) as ArchiveBundle));
        if (parsed?.meta?.build_mode === 'private' && Array.isArray(parsed.people)) {
          return parsed;
        }
      }
    } catch {
      // Fall back to fresh snapshot compile when bundleCache is unavailable.
    }
  }
  return loadArchiveBundleForBook(ports, siteConfig);
}

/**
 * Applies the mandatory public book privacy gate (`edition: 'public'`, `includeLiving: false`,
 * `allowLivingPortraits: false`) to a raw archive bundle once and returns both the gate summary
 * and a redacted `ArchiveBundle` suitable for `planArchivalBookVolumes` so cutoff-living people
 * never appear in volume plans, segment names, or page estimates.
 */
export function buildPublicRedactedArchiveForReadiness(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomServerPluginContext['siteConfig'];
  readonly referenceYear: number;
}) {
  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition: 'public',
    includeLiving: false,
    allowLivingPortraits: false,
    acknowledgeReviewFlags: true,
    referenceYear: params.referenceYear,
  });
  const redactedBundle: ArchiveBundle = {
    ...params.bundle,
    people: [...redacted.people],
    events: [...redacted.events],
    residence_spans: [...redacted.residenceSpans],
    places: [...redacted.places],
    kinship: [...redacted.kinship],
    sources: [...redacted.sources],
    media: [...redacted.media],
    narratives: [...redacted.narratives],
  };
  return { redacted, redactedBundle };
}

/**
 * Computes public member readiness counts from a pre-redacted public gate result and
 * its matching volume plan.
 */
export function computeFastPublicReadinessCounts(params: {
  readonly redacted: ReturnType<typeof runBookPrivacyGate>;
  readonly completeVolumePlan: BookVolumePlan;
}) {
  const { redacted, completeVolumePlan } = params;
  const rawEstimatedPages = completeVolumePlan.totalEstimatedPages;
  const estimatedPages =
    redacted.people.length > 0 &&
    !completeVolumePlan.isMultiVolume &&
    rawEstimatedPages <= MAX_HARDCOVER_PAGES
      ? normalizeBookPageCount(Math.max(1, rawEstimatedPages)).finalPages
      : rawEstimatedPages;
  return {
    included_people: redacted.people.length,
    excluded_living_people: redacted.excludedLivingPeopleCount,
    included_media: redacted.media.length,
    excluded_living_media: redacted.excludedLivingMediaCount,
    estimated_pages: estimatedPages,
  };
}

/**
 * Lightweight admin readiness estimator accepting a raw (unfiltered) ArchiveBundle.
 * Runs `runBookPrivacyGate` (`edition: 'public'`, `includeLiving: false`,
 * `allowLivingPortraits: false`), `planArchivalBookVolumes`, and
 * `computeCoverDimensionsOffline` without HTML/SVG typesetting.
 * Returns `null` when estimated pages exceed `MAX_HARDCOVER_PAGES` (800).
 */
export function computeLightweightAdminReadiness(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomServerPluginContext['siteConfig'];
  readonly config: BookPublishingRuntimeConfig;
  readonly referenceYear: number;
}): {
  readonly included_people: number;
  readonly excluded_living_people: number;
  readonly included_media: number;
  readonly excluded_living_media: number;
  readonly estimated_pages: number;
  readonly spine_width_in: number;
  readonly allow_spine_text: boolean;
  readonly provider_sku: string;
  readonly review_flags_detected: number;
} | null {
  const { redacted, redactedBundle } = buildPublicRedactedArchiveForReadiness({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    referenceYear: params.referenceYear,
  });
  const volumePlan = planArchivalBookVolumes({
    bundle: redactedBundle,
    siteConfig: params.siteConfig,
    options: {
      trimPreset: params.config.defaultTrimPreset,
      binding: params.config.defaultBinding,
      paperStock: params.config.defaultPaperStock,
      edition: 'public',
      includeLiving: false,
      allowLivingPortraits: false,
    },
  });
  if (volumePlan.totalEstimatedPages > MAX_HARDCOVER_PAGES) {
    return null;
  }
  const pageCountNorm = normalizeBookPageCount(Math.max(1, volumePlan.totalEstimatedPages));
  const coverDimensions = computeCoverDimensionsOffline({
    trimPreset: params.config.defaultTrimPreset,
    binding: params.config.defaultBinding,
    paperStock: params.config.defaultPaperStock,
    interiorPageCount: pageCountNorm.finalPages,
  });
  return {
    included_people: redacted.people.length,
    excluded_living_people: redacted.excludedLivingPeopleCount,
    included_media: redacted.media.length,
    excluded_living_media: redacted.excludedLivingMediaCount,
    estimated_pages: pageCountNorm.finalPages,
    spine_width_in: coverDimensions.spineWidthIn,
    allow_spine_text: coverDimensions.allowSpineText,
    provider_sku: coverDimensions.providerSku,
    review_flags_detected: redacted.reviewFlags.length,
  };
}

export function mapPrivacyError(err: unknown): never {
  if (err instanceof BookPrivacyError) {
    throw new KinloomHttpError(422, err.code, err.message, {
      review_flags: err.reviewFlags,
    });
  }
  if (err instanceof RangeError) {
    throw new KinloomHttpError(422, 'BOOK_PREPRESS_ERROR', err.message);
  }
  throw err;
}
