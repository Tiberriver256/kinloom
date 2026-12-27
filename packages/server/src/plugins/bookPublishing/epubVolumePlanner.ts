import {
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrCitationRef,
  type BookIrExhibitionPlateCard,
  type BookIrGazetteerEntry,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrNarrativeBlock,
  type BookIrPersonDossier,
  type BookIrStubContext,
  type BookIrVolume,
  EPUB_DEFAULT_MAX_BYTES,
  EPUB_TARGET_BYTES,
  type EpubMultiVolumePlan,
  type EpubVolumeCrossRefTarget,
  type EpubVolumePlanEntry,
} from '@kinloom/core';
import { mapWithConcurrency } from '../../lib/concurrency.js';
import {
  buildEpubBundleZip,
  type CompiledEpubBundleZip,
  type CompiledIrEpub,
  DEFAULT_SVG_RASTERIZE_CONCURRENCY,
  DEFAULT_ZIP_DEFLATE_CONCURRENCY,
  type EpubEmitOptions,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIr,
  emitEpubFromBookIrAsyncWithConcurrency,
  sha256HexSync,
} from './epubFromIr.js';

export interface EpubMediaMeasurement {
  readonly bytes: number;
  /** Optional SHA-256 hex digest so identical bytes under different paths count once per volume. */
  readonly sha256?: string | undefined;
}

export type EpubMediaByteMap =
  | ReadonlyMap<string, number | EpubMediaMeasurement>
  | Readonly<Record<string, number | EpubMediaMeasurement>>;

export interface PlanEpubVolumesOptions {
  /** Measured per-media byte map keyed by the media file path stored on Book IR items. */
  readonly mediaBytesByFile?: EpubMediaByteMap | undefined;
  /** Optional fallback media resolver used when a file is absent from `mediaBytesByFile`. */
  readonly resolveMediaAsset?: ((mediaFile: string) => EpubResolvedMediaAsset | null) | undefined;
  /** Hard byte ceiling per emitted EPUB volume (default `EPUB_DEFAULT_MAX_BYTES = 45 MiB`). */
  readonly maxBytes?: number | undefined;
  /** Soft packing target per volume (default `Math.min(EPUB_TARGET_BYTES, Math.floor(maxBytes * 0.93))`). */
  readonly targetBytes?: number | undefined;
  /** Fallback byte estimate for referenced images absent from both map and resolver (default 180 KiB). */
  readonly defaultUnmeasuredImageBytes?: number | undefined;
}

export interface EmitMultiVolumeEpubSetOptions extends EpubEmitOptions, PlanEpubVolumesOptions {
  /** Optional per-volume raster cover provider (for example Sharp 1000x1600 JPEG with volume badge). */
  readonly coverImageForVolume?:
    | ((
        volumeNumber: number,
        totalVolumes: number,
        volumeIr: BookIntermediateRepresentation,
        planEntry: EpubVolumePlanEntry
      ) => EpubResolvedMediaAsset | undefined)
    | undefined;
  /** When true (default when `totalVolumes >= 2`), also package a STORE-mode `.zip` box set. */
  readonly includeBundleZip?: boolean | undefined;
}

export interface EmitMultiVolumeEpubSetAsyncOptions
  extends Omit<EmitMultiVolumeEpubSetOptions, 'coverImageForVolume'> {
  /** Optional sync or async per-volume raster cover provider (for example Sharp 1000x1600 JPEG with volume badge). */
  readonly coverImageForVolume?:
    | ((
        volumeNumber: number,
        totalVolumes: number,
        volumeIr: BookIntermediateRepresentation,
        planEntry: EpubVolumePlanEntry
      ) => Promise<EpubResolvedMediaAsset | undefined> | EpubResolvedMediaAsset | undefined)
    | undefined;
}

export interface CompiledMultiVolumeEpubSet {
  readonly plan: EpubMultiVolumePlan;
  readonly volumes: readonly CompiledIrEpub[];
  readonly bundleZip?: CompiledEpubBundleZip | undefined;
  readonly warnings: readonly string[];
}

const DEFAULT_UNMEASURED_IMAGE_BYTES = 180 * 1024;
const FIXED_EPUB_CHROME_BYTES = 190 * 1024;
const PER_DOSSIER_BASE_BYTES = 2_200;
const TEXT_DEFLATE_FACTOR = 0.42;
const SVG_DEFLATE_FACTOR = 0.22;
const UTF8_ENCODER = new TextEncoder();

interface MeasuredMediaEntry {
  readonly dedupeKey: string;
  readonly bytes: number;
}

interface IndexedGalleryPlate {
  readonly media: MeasuredMediaEntry | null;
}

interface IndexedGazetteerEntry {
  readonly media: MeasuredMediaEntry | null;
  readonly textBytes: number;
}

interface BucketAccumulator {
  estimate(): VolumeEstimate;
  addRecords(records: readonly OrderedPersonRecord[]): void;
  estimateWithAdded(records: readonly OrderedPersonRecord[]): VolumeEstimate;
}

interface OrderedPersonRecord {
  readonly person: BookIrPersonDossier;
  readonly chapterId: string;
  readonly chapterIndex: number;
  readonly sourcePdfVolumeNumber: number;
  readonly measuredMedia: readonly MeasuredMediaEntry[];
  readonly linkedPlateIndices: readonly number[];
  readonly linkedGazetteerIndices: readonly number[];
  readonly hasLinkedFrontispiece: boolean;
  readonly textBytes: number;
}

interface AtomicUnit {
  readonly records: readonly OrderedPersonRecord[];
  readonly chapterIds: readonly string[];
  readonly sourcePdfVolumeNumber: number;
}

interface VolumeEstimate {
  readonly totalBytes: number;
  readonly mediaBytes: number;
  readonly textBytes: number;
  readonly uniqueMediaCount: number;
}

function lookupMediaByteEntry(
  map: EpubMediaByteMap | undefined,
  file: string
): number | EpubMediaMeasurement | undefined {
  if (!map) return undefined;
  if (map instanceof Map) {
    return map.get(file);
  }
  const rec = map as Readonly<Record<string, number | EpubMediaMeasurement>>;
  return Object.hasOwn(rec, file) ? rec[file] : undefined;
}

function createMediaMeasurer(options?: PlanEpubVolumesOptions): (file: string) => MeasuredMediaEntry {
  const cache = new Map<string, MeasuredMediaEntry>();
  const fallbackBytes = Math.max(
    0,
    Math.round(options?.defaultUnmeasuredImageBytes ?? DEFAULT_UNMEASURED_IMAGE_BYTES)
  );

  return (file: string): MeasuredMediaEntry => {
    const existing = cache.get(file);
    if (existing) return existing;

    const fromMap = lookupMediaByteEntry(options?.mediaBytesByFile, file);
    if (fromMap !== undefined) {
      const entry: MeasuredMediaEntry =
        typeof fromMap === 'number'
          ? { dedupeKey: `file:${file}`, bytes: Math.max(0, Math.round(fromMap)) }
          : {
              dedupeKey: fromMap.sha256 ? `sha256:${fromMap.sha256}` : `file:${file}`,
              bytes: Math.max(0, Math.round(fromMap.bytes)),
            };
      cache.set(file, entry);
      return entry;
    }

    if (options?.resolveMediaAsset) {
      const resolved = options.resolveMediaAsset(file);
      if (!resolved || resolved.bytes.byteLength === 0) {
        const missing: MeasuredMediaEntry = { dedupeKey: `file:${file}`, bytes: 0 };
        cache.set(file, missing);
        return missing;
      }
      const hash = resolved.sha256 ?? sha256HexSync(resolved.bytes);
      const measured: MeasuredMediaEntry = {
        dedupeKey: `sha256:${hash}`,
        bytes: resolved.bytes.byteLength,
      };
      cache.set(file, measured);
      return measured;
    }

    if (file.startsWith('data:image/')) {
      const commaIdx = file.indexOf(',');
      const b64Len = commaIdx >= 0 ? file.length - commaIdx - 1 : 0;
      const decodedEstimate = Math.floor((b64Len * 3) / 4);
      const entry: MeasuredMediaEntry = {
        dedupeKey: `sha256:${sha256HexSync(UTF8_ENCODER.encode(file))}`,
        bytes: decodedEstimate,
      };
      cache.set(file, entry);
      return entry;
    }

    const fallback: MeasuredMediaEntry = { dedupeKey: `file:${file}`, bytes: fallbackBytes };
    cache.set(file, fallback);
    return fallback;
  };
}

function collectPersonMediaFiles(person: BookIrPersonDossier): readonly string[] {
  const files: string[] = [];
  if (person.portraitFile) files.push(person.portraitFile);
  for (const ex of person.inlineExhibits ?? []) {
    if (ex.file) files.push(ex.file);
  }
  for (const plate of person.personExhibitionPlates ?? []) {
    if (plate.file) files.push(plate.file);
  }
  return files;
}

function collectPersonPlaceIds(person: BookIrPersonDossier): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const pid of person.vitalPlaceIds ?? []) ids.add(pid);
  for (const ev of person.events) {
    for (const pid of ev.placeIds ?? []) ids.add(pid);
  }
  for (const blk of person.narrativeBlocks ?? []) {
    for (const pid of blk.mentionedPlaceIds ?? []) ids.add(pid);
  }
  for (const plate of person.personExhibitionPlates ?? []) {
    for (const pid of plate.mentionedPlaceIds ?? []) ids.add(pid);
  }
  if (person.stubContext) {
    for (const row of person.stubContext.rows) {
      for (const pid of row.placeIds ?? []) ids.add(pid);
    }
    for (const pid of person.stubContext.scanPlaceIds ?? []) ids.add(pid);
  }
  return ids;
}

function estimatePersonTextBytes(person: BookIrPersonDossier): number {
  let rawChars = person.displayName.length + person.lifespan.length;
  for (const blk of person.narrativeBlocks ?? []) {
    rawChars += blk.plainText.length;
  }
  for (const para of person.biographyParagraphs) {
    rawChars += para.length;
  }
  for (const ev of person.events) {
    rawChars +=
      (ev.titleLabel?.length ?? 0) + (ev.description?.length ?? 0) + (ev.placeName?.length ?? 0) + 64;
  }
  for (const ex of person.inlineExhibits ?? []) {
    rawChars += ex.caption.length + ex.provenanceLine.length + 80;
  }
  if (person.stubContext) {
    for (const row of person.stubContext.rows) {
      rawChars += row.label.length + row.segments.reduce((acc, s) => acc + s.text.length, 0) + 40;
    }
    for (const cs of person.stubContext.citedSources) {
      rawChars += cs.formattedText.length + 40;
    }
  }
  return Math.round(
    PER_DOSSIER_BASE_BYTES +
      rawChars * TEXT_DEFLATE_FACTOR +
      person.events.length * 140 +
      person.citationIndices.length * 130
  );
}

function estimateFixedSvgOverheadBytes(ir: BookIntermediateRepresentation): number {
  let rawSvgChars = 0;
  const tl =
    ir.overview?.timelineSvgByTrim['trade-6x9'] ??
    ir.overview?.timelineSvgByTrim['quarto-8.5x11'] ??
    ir.overview?.timelineSvgByTrim['us-letter-landscape'] ??
    '';
  rawSvgChars += tl.length;
  const peds =
    ir.pedigreePlatesByTrim?.['trade-6x9'] ??
    ir.pedigreePlatesByTrim?.['quarto-8.5x11'] ??
    ir.pedigreePlatesByTrim?.['us-letter-landscape'] ??
    [];
  for (const p of peds) rawSvgChars += p.svg.length;
  const atlas =
    ir.migrationAtlasByTrim?.['trade-6x9'] ??
    ir.migrationAtlasByTrim?.['quarto-8.5x11'] ??
    ir.migrationAtlasByTrim?.['us-letter-landscape'];
  if (atlas) rawSvgChars += atlas.svg.length;
  return Math.round(FIXED_EPUB_CHROME_BYTES + rawSvgChars * SVG_DEFLATE_FACTOR);
}

function buildSpousePairSet(records: readonly OrderedPersonRecord[]): ReadonlySet<string> {
  const pairs = new Set<string>();
  for (const rec of records) {
    const p = rec.person;
    if (p.partnerOfPersonId) {
      pairs.add(`${p.id}::${p.partnerOfPersonId}`);
      pairs.add(`${p.partnerOfPersonId}::${p.id}`);
    }
    for (const sp of p.kinship?.spouses ?? []) {
      pairs.add(`${p.id}::${sp.personId}`);
      pairs.add(`${sp.personId}::${p.id}`);
    }
  }
  return pairs;
}

function extractYearsFromRecords(records: readonly OrderedPersonRecord[]): string {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const rec of records) {
    const b = rec.person.birthYear;
    const d = rec.person.deathYear;
    if (typeof b === 'number' && Number.isFinite(b)) {
      if (b < minY) minY = b;
      if (b > maxY) maxY = b;
    }
    if (typeof d === 'number' && Number.isFinite(d)) {
      if (d < minY) minY = d;
      if (d > maxY) maxY = d;
    }
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return '';
  }
  return minY === maxY ? `${minY}` : `${minY}–${maxY}`;
}

function buildPersonRangeLabel(records: readonly OrderedPersonRecord[]): string {
  const first = records[0]?.person.displayName;
  const last = records.at(-1)?.person.displayName;
  if (!first) return 'Empty volume';
  if (!last || records.length === 1) return first;
  return `${first} – ${last}`;
}

function buildRegisterRangeLabel(records: readonly OrderedPersonRecord[]): string | undefined {
  const regs = records
    .map((r) => r.person.registerNumber?.trim())
    .filter((r): r is string => Boolean(r && r.length > 0));
  if (regs.length === 0) return undefined;
  if (regs.length === 1) return `#${regs[0]}`;
  return `#${regs[0]}–#${regs.at(-1)}`;
}

/**
 * Plans byte-budgeted Kindle-safe EPUB volumes from a compiled `BookIntermediateRepresentation`.
 *
 * - Fits into 1 single EPUB when total optimized bytes are `<= maxBytes`.
 * - Aligns 1:1 with existing PDF volumes whenever every PDF volume fits `<= maxBytes`.
 * - Subdivides any oversized volume on chapter and family-unit boundaries while keeping
 *   spouse pairs together whenever both partners fit within `maxBytes`.
 * - Deduplicates raster images per volume by SHA-256 content hash.
 */
export function planEpubVolumes(
  ir: BookIntermediateRepresentation,
  options?: PlanEpubVolumesOptions
): EpubMultiVolumePlan {
  const maxBytes = Math.max(64 * 1024, Math.round(options?.maxBytes ?? EPUB_DEFAULT_MAX_BYTES));
  const defaultTarget = Math.min(EPUB_TARGET_BYTES, Math.floor(maxBytes * 0.93));
  const targetBytes = Math.max(
    32 * 1024,
    Math.min(maxBytes, Math.round(options?.targetBytes ?? defaultTarget))
  );
  const measureMedia = createMediaMeasurer(options);
  const fixedOverheadBytes = estimateFixedSvgOverheadBytes(ir);
  const warnings: string[] = [];

  const measureOptionalMedia = (file: string | undefined): MeasuredMediaEntry | null => {
    if (!file) return null;
    const measured = measureMedia(file);
    return measured.bytes > 0 ? measured : null;
  };

  const frontispieceMedia = measureOptionalMedia(ir.frontispiece?.file);
  const frontispieceLinkedPersonId = ir.frontispiece?.linkedPersonId;

  const allRecords: OrderedPersonRecord[] = [];
  const recordsByPdfVolume = new Map<number, OrderedPersonRecord[]>();
  const allGalleryPlates: readonly BookIrExhibitionPlateCard[] = ir.volumes.flatMap(
    (v) => v.galleryPlates ?? []
  );

  // Pre-index gallery plates by mentionedPersonIds and separate unattributed plates once
  const indexedPlates: IndexedGalleryPlate[] = [];
  const plateIndicesByPersonId = new Map<string, number[]>();
  const unattributedPlateIndices: number[] = [];
  for (const card of allGalleryPlates) {
    if (!card) continue;
    const plateIdx = indexedPlates.length;
    indexedPlates.push({ media: measureOptionalMedia(card.file) });
    const mentioned = card.mentionedPersonIds ?? [];
    if (mentioned.length === 0) {
      unattributedPlateIndices.push(plateIdx);
    } else {
      const seenInPlate = new Set<string>();
      for (const pid of mentioned) {
        if (seenInPlate.has(pid)) continue;
        seenInPlate.add(pid);
        let list = plateIndicesByPersonId.get(pid);
        if (!list) {
          list = [];
          plateIndicesByPersonId.set(pid, list);
        }
        list.push(plateIdx);
      }
    }
  }

  // Pre-index gazetteer entries by place ID and linkedPersonIds once
  const indexedGazetteer: IndexedGazetteerEntry[] = [];
  const gazetteerIndicesByPlaceId = new Map<string, number[]>();
  const gazetteerIndicesByPersonId = new Map<string, number[]>();
  for (const gaz of ir.gazetteer) {
    if (!gaz) continue;
    const gazIdx = indexedGazetteer.length;
    indexedGazetteer.push({
      media: measureOptionalMedia(gaz.thumbnailFile),
      textBytes: 220 + (gaz.summary?.length ?? 0) * TEXT_DEFLATE_FACTOR,
    });
    let byPlace = gazetteerIndicesByPlaceId.get(gaz.id);
    if (!byPlace) {
      byPlace = [];
      gazetteerIndicesByPlaceId.set(gaz.id, byPlace);
    }
    byPlace.push(gazIdx);
    const seenLinkedPeople = new Set<string>();
    for (const pid of gaz.linkedPersonIds ?? []) {
      if (seenLinkedPeople.has(pid)) continue;
      seenLinkedPeople.add(pid);
      let byPerson = gazetteerIndicesByPersonId.get(pid);
      if (!byPerson) {
        byPerson = [];
        gazetteerIndicesByPersonId.set(pid, byPerson);
      }
      byPerson.push(gazIdx);
    }
  }

  const emptyNumberList: readonly number[] = [];

  let globalChapterIdx = 0;
  for (const vol of ir.volumes) {
    const volList: OrderedPersonRecord[] = [];
    for (const ch of vol.chapters) {
      globalChapterIdx += 1;
      for (const person of ch.people) {
        const measuredMedia: MeasuredMediaEntry[] = [];
        const seenMediaKeys = new Set<string>();
        for (const mf of collectPersonMediaFiles(person)) {
          const entry = measureOptionalMedia(mf);
          if (entry && !seenMediaKeys.has(entry.dedupeKey)) {
            seenMediaKeys.add(entry.dedupeKey);
            measuredMedia.push(entry);
          }
        }

        const placeIds = collectPersonPlaceIds(person);
        const gazIndicesSet = new Set<number>();
        for (const pid of placeIds) {
          const matches = gazetteerIndicesByPlaceId.get(pid);
          if (matches) {
            for (const idx of matches) gazIndicesSet.add(idx);
          }
        }
        const personGazMatches = gazetteerIndicesByPersonId.get(person.id);
        if (personGazMatches) {
          for (const idx of personGazMatches) gazIndicesSet.add(idx);
        }

        const rec: OrderedPersonRecord = {
          person,
          chapterId: ch.id,
          chapterIndex: globalChapterIdx,
          sourcePdfVolumeNumber: vol.volumeNumber,
          measuredMedia,
          linkedPlateIndices: plateIndicesByPersonId.get(person.id) ?? emptyNumberList,
          linkedGazetteerIndices: gazIndicesSet.size > 0 ? [...gazIndicesSet] : emptyNumberList,
          hasLinkedFrontispiece: frontispieceMedia !== null && frontispieceLinkedPersonId === person.id,
          textBytes: estimatePersonTextBytes(person),
        };
        allRecords.push(rec);
        volList.push(rec);
      }
    }
    recordsByPdfVolume.set(vol.volumeNumber, volList);
  }

  const spousePairs = buildSpousePairSet(allRecords);

  const createBucketAccumulator = (isFirstVolume: boolean): BucketAccumulator => {
    const mediaKeys = new Set<string>();
    const includedPlates = new Set<number>();
    const includedGazetteer = new Set<number>();
    let mediaBytes = 0;
    let textBytes = fixedOverheadBytes;

    const addMediaEntry = (entry: MeasuredMediaEntry | null): void => {
      if (!entry || mediaKeys.has(entry.dedupeKey)) return;
      mediaKeys.add(entry.dedupeKey);
      mediaBytes += entry.bytes;
    };

    if (isFirstVolume) {
      if (frontispieceMedia && !frontispieceLinkedPersonId) {
        addMediaEntry(frontispieceMedia);
      }
      for (const plateIdx of unattributedPlateIndices) {
        if (!includedPlates.has(plateIdx)) {
          includedPlates.add(plateIdx);
          const plate = indexedPlates[plateIdx];
          if (plate) {
            addMediaEntry(plate.media);
            textBytes += 260;
          }
        }
      }
    }

    const estimate = (): VolumeEstimate => {
      const roundedText = Math.round(textBytes);
      return {
        totalBytes: mediaBytes + roundedText,
        mediaBytes,
        textBytes: roundedText,
        uniqueMediaCount: mediaKeys.size,
      };
    };

    const addRecords = (records: readonly OrderedPersonRecord[]): void => {
      for (const rec of records) {
        textBytes += rec.textBytes;
        for (const m of rec.measuredMedia) {
          addMediaEntry(m);
        }
        if (rec.hasLinkedFrontispiece) {
          addMediaEntry(frontispieceMedia);
        }
        for (const plateIdx of rec.linkedPlateIndices) {
          if (includedPlates.has(plateIdx)) continue;
          includedPlates.add(plateIdx);
          const plate = indexedPlates[plateIdx];
          if (plate) {
            addMediaEntry(plate.media);
            textBytes += 260;
          }
        }
        for (const gazIdx of rec.linkedGazetteerIndices) {
          if (includedGazetteer.has(gazIdx)) continue;
          includedGazetteer.add(gazIdx);
          const gaz = indexedGazetteer[gazIdx];
          if (gaz) {
            addMediaEntry(gaz.media);
            textBytes += gaz.textBytes;
          }
        }
      }
    };

    const estimateWithAdded = (records: readonly OrderedPersonRecord[]): VolumeEstimate => {
      let nextMediaBytes = mediaBytes;
      let nextTextBytes = textBytes;
      let addedMediaCount = 0;
      let addedMediaKeys: Set<string> | undefined;
      let addedPlates: Set<number> | undefined;
      let addedGazetteer: Set<number> | undefined;

      const previewMediaEntry = (entry: MeasuredMediaEntry | null): void => {
        if (!entry || mediaKeys.has(entry.dedupeKey) || addedMediaKeys?.has(entry.dedupeKey)) {
          return;
        }
        if (!addedMediaKeys) addedMediaKeys = new Set<string>();
        addedMediaKeys.add(entry.dedupeKey);
        addedMediaCount += 1;
        nextMediaBytes += entry.bytes;
      };

      for (const rec of records) {
        nextTextBytes += rec.textBytes;
        for (const m of rec.measuredMedia) {
          previewMediaEntry(m);
        }
        if (rec.hasLinkedFrontispiece) {
          previewMediaEntry(frontispieceMedia);
        }
        for (const plateIdx of rec.linkedPlateIndices) {
          if (includedPlates.has(plateIdx) || addedPlates?.has(plateIdx)) continue;
          if (!addedPlates) addedPlates = new Set<number>();
          addedPlates.add(plateIdx);
          const plate = indexedPlates[plateIdx];
          if (plate) {
            previewMediaEntry(plate.media);
            nextTextBytes += 260;
          }
        }
        for (const gazIdx of rec.linkedGazetteerIndices) {
          if (includedGazetteer.has(gazIdx) || addedGazetteer?.has(gazIdx)) continue;
          if (!addedGazetteer) addedGazetteer = new Set<number>();
          addedGazetteer.add(gazIdx);
          const gaz = indexedGazetteer[gazIdx];
          if (gaz) {
            previewMediaEntry(gaz.media);
            nextTextBytes += gaz.textBytes;
          }
        }
      }

      const roundedText = Math.round(nextTextBytes);
      return {
        totalBytes: nextMediaBytes + roundedText,
        mediaBytes: nextMediaBytes,
        textBytes: roundedText,
        uniqueMediaCount: mediaKeys.size + addedMediaCount,
      };
    };

    return { estimate, addRecords, estimateWithAdded };
  };

  const estimateBucket = (
    records: readonly OrderedPersonRecord[],
    isFirstVolume: boolean
  ): VolumeEstimate => {
    const acc = createBucketAccumulator(isFirstVolume);
    acc.addRecords(records);
    return acc.estimate();
  };

  const buildPlanResult = (
    buckets: readonly (readonly OrderedPersonRecord[])[],
    alignedWithPdfVolumes: boolean
  ): EpubMultiVolumePlan => {
    const safeBuckets = buckets.length > 0 ? buckets : [[]];
    const totalVolumes = safeBuckets.length;
    const personVolumeMap: Record<string, number> = {};
    const volumes: EpubVolumePlanEntry[] = [];
    let totalEstimatedBytes = 0;

    safeBuckets.forEach((records, idx) => {
      const volumeNumber = idx + 1;
      const est = estimateBucket(records, volumeNumber === 1);
      totalEstimatedBytes += est.totalBytes;

      const chapterIds: string[] = [];
      const seenChapters = new Set<string>();
      const personIds: string[] = [];
      for (const rec of records) {
        personIds.push(rec.person.id);
        personVolumeMap[rec.person.id] = volumeNumber;
        if (!seenChapters.has(rec.chapterId)) {
          seenChapters.add(rec.chapterId);
          chapterIds.push(rec.chapterId);
        }
      }

      const distinctPdfVols = new Set(records.map((r) => r.sourcePdfVolumeNumber));
      const sourcePdfVolumeNumber = distinctPdfVols.size === 1 ? [...distinctPdfVols][0] : undefined;
      const matchingPdfVol =
        alignedWithPdfVolumes && sourcePdfVolumeNumber !== undefined
          ? ir.volumes.find((v) => v.volumeNumber === sourcePdfVolumeNumber)
          : undefined;
      const yearSpan = matchingPdfVol?.yearSpan || extractYearsFromRecords(records);
      const registerRangeLabel = matchingPdfVol?.registerRangeLabel ?? buildRegisterRangeLabel(records);
      const volumeTitle =
        totalVolumes === 1 ? ir.title : `${ir.title} — Volume ${volumeNumber} of ${totalVolumes}`;

      volumes.push({
        volumeNumber,
        totalVolumes,
        volumeTitle,
        yearSpan,
        personRangeLabel: buildPersonRangeLabel(records),
        ...(registerRangeLabel ? { registerRangeLabel } : {}),
        personIds,
        chapterIds,
        personCount: personIds.length,
        estimatedBytes: est.totalBytes,
        estimatedMediaBytes: est.mediaBytes,
        estimatedTextBytes: est.textBytes,
        uniqueMediaCount: est.uniqueMediaCount,
        ...(sourcePdfVolumeNumber !== undefined ? { sourcePdfVolumeNumber } : {}),
      });
    });

    return {
      volumes,
      totalVolumes,
      maxBytes,
      targetBytes,
      totalEstimatedBytes,
      alignedWithPdfVolumes,
      personVolumeMap,
      warnings,
    };
  };

  // Empty archive edge case
  if (allRecords.length === 0) {
    return buildPlanResult([[]], ir.volumes.length <= 1);
  }

  // Fast path 1: Entire archive fits comfortably in a single Kindle-safe EPUB
  const wholeEstimate = estimateBucket(allRecords, true);
  if (wholeEstimate.totalBytes <= maxBytes) {
    return buildPlanResult([allRecords], ir.volumes.length === 1);
  }

  // Path 2: If the compiled IR already has multiple PDF volumes, test 1:1 PDF-boundary alignment first
  const nonEmptyPdfBuckets = ir.volumes
    .map((v) => recordsByPdfVolume.get(v.volumeNumber) ?? [])
    .filter((recs) => recs.length > 0);
  if (nonEmptyPdfBuckets.length >= 2) {
    const allPdfVolumesFit = nonEmptyPdfBuckets.every(
      (recs, idx) => estimateBucket(recs, idx === 0).totalBytes <= maxBytes
    );
    if (allPdfVolumesFit) {
      return buildPlanResult(nonEmptyPdfBuckets, true);
    }
  }

  // Path 3: Subdivide oversized volume(s) cleanly on chapter boundaries first, then atomic family units
  const subdivideRecords = (
    records: readonly OrderedPersonRecord[],
    containsFirstVolume: boolean
  ): OrderedPersonRecord[][] => {
    // 3a. Group consecutive records by chapter and try chapter-boundary packing if every chapter fits <= maxBytes
    const byChapter: OrderedPersonRecord[][] = [];
    for (const rec of records) {
      const prev = byChapter.at(-1);
      if (prev && prev[0]?.chapterId === rec.chapterId) {
        prev.push(rec);
      } else {
        byChapter.push([rec]);
      }
    }

    const everyChapterFits =
      byChapter.length >= 2 &&
      byChapter.every(
        (chRecs, idx) => estimateBucket(chRecs, containsFirstVolume && idx === 0).totalBytes <= maxBytes
      );

    if (everyChapterFits) {
      const totalSliceBytes = estimateBucket(records, containsFirstVolume).totalBytes;
      const desiredCount = Math.max(2, Math.ceil(totalSliceBytes / targetBytes));
      const balancedTarget = Math.min(targetBytes, Math.ceil(totalSliceBytes / desiredCount));

      const packed: OrderedPersonRecord[][] = [];
      let current: OrderedPersonRecord[] = [];
      let currentAcc = createBucketAccumulator(containsFirstVolume);
      for (const chRecs of byChapter) {
        if (current.length === 0) {
          current = [...chRecs];
          currentAcc = createBucketAccumulator(containsFirstVolume && packed.length === 0);
          currentAcc.addRecords(chRecs);
          continue;
        }
        const combinedEst = currentAcc.estimateWithAdded(chRecs);
        const currentEst = currentAcc.estimate();
        if (
          combinedEst.totalBytes <= maxBytes &&
          (combinedEst.totalBytes <= balancedTarget || currentEst.totalBytes < balancedTarget * 0.55)
        ) {
          for (const rec of chRecs) current.push(rec);
          currentAcc.addRecords(chRecs);
        } else {
          packed.push(current);
          current = [...chRecs];
          currentAcc = createBucketAccumulator(false);
          currentAcc.addRecords(chRecs);
        }
      }
      if (current.length > 0) packed.push(current);
      if (
        packed.length >= 2 &&
        packed.every((b, idx) => estimateBucket(b, containsFirstVolume && idx === 0).totalBytes <= maxBytes)
      ) {
        return packed;
      }
    }

    // 3b. Group records into atomic family units (keeping adjacent spouse pairs together whenever they fit <= maxBytes)
    const units: AtomicUnit[] = [];
    let i = 0;
    while (i < records.length) {
      const curr = records[i];
      if (!curr) break;
      const next = records[i + 1];
      const areAdjacentSpouses =
        next !== undefined &&
        (next.person.isInlinePartner ||
          next.person.partnerOfPersonId === curr.person.id ||
          curr.person.partnerOfPersonId === next.person.id ||
          spousePairs.has(`${curr.person.id}::${next.person.id}`));

      if (areAdjacentSpouses && next) {
        const pairRecords = [curr, next];
        const pairEst = estimateBucket(pairRecords, containsFirstVolume && units.length === 0);
        if (pairEst.totalBytes <= maxBytes) {
          units.push({
            records: pairRecords,
            chapterIds:
              curr.chapterId === next.chapterId ? [curr.chapterId] : [curr.chapterId, next.chapterId],
            sourcePdfVolumeNumber: curr.sourcePdfVolumeNumber,
          });
          i += 2;
          continue;
        }
        warnings.push(
          `Spouse pair (${curr.person.displayName} and ${next.person.displayName}) exceeds maxBytes (${pairEst.totalBytes} > ${maxBytes}); separated across adjacent EPUB volumes.`
        );
      }

      const singleEst = estimateBucket([curr], containsFirstVolume && units.length === 0);
      if (singleEst.totalBytes > maxBytes) {
        warnings.push(
          `Single dossier ${curr.person.displayName} (${curr.person.id}) estimates ${singleEst.totalBytes} bytes, exceeding maxBytes (${maxBytes}); placed in its own dedicated EPUB volume.`
        );
      }
      units.push({
        records: [curr],
        chapterIds: [curr.chapterId],
        sourcePdfVolumeNumber: curr.sourcePdfVolumeNumber,
      });
      i += 1;
    }

    const totalSliceBytes = estimateBucket(records, containsFirstVolume).totalBytes;
    const desiredCount = Math.max(2, Math.ceil(totalSliceBytes / targetBytes));
    const balancedTarget = Math.min(targetBytes, Math.ceil(totalSliceBytes / desiredCount));

    const unitBuckets: AtomicUnit[][] = [];
    let activeUnits: AtomicUnit[] = [];
    let activeAcc = createBucketAccumulator(containsFirstVolume);

    for (const unit of units) {
      if (activeUnits.length === 0) {
        activeUnits = [unit];
        activeAcc = createBucketAccumulator(containsFirstVolume && unitBuckets.length === 0);
        activeAcc.addRecords(unit.records);
        continue;
      }
      const candidateEst = activeAcc.estimateWithAdded(unit.records);
      const currentEst = activeAcc.estimate();

      if (candidateEst.totalBytes <= maxBytes) {
        const crossesChapter = activeUnits.at(-1)?.chapterIds.at(-1) !== unit.chapterIds[0];
        const softCap = crossesChapter
          ? balancedTarget
          : Math.min(maxBytes, Math.round(balancedTarget * 1.05));
        if (candidateEst.totalBytes <= softCap || currentEst.totalBytes < balancedTarget * 0.5) {
          activeUnits.push(unit);
          activeAcc.addRecords(unit.records);
          continue;
        }
      }
      unitBuckets.push(activeUnits);
      activeUnits = [unit];
      activeAcc = createBucketAccumulator(false);
      activeAcc.addRecords(unit.records);
    }
    if (activeUnits.length > 0) {
      unitBuckets.push(activeUnits);
    }

    // Hard verification pass: bisect any multi-unit bucket still exceeding maxBytes
    const verified: OrderedPersonRecord[][] = [];
    const queue: AtomicUnit[][] = [...unitBuckets];
    while (queue.length > 0) {
      const grp = queue.shift();
      if (!grp || grp.length === 0) continue;
      const recs = grp.flatMap((u) => u.records);
      const est = estimateBucket(recs, containsFirstVolume && verified.length === 0);
      if (est.totalBytes <= maxBytes || grp.length === 1) {
        verified.push(recs);
      } else {
        const mid = Math.max(1, Math.floor(grp.length / 2));
        queue.unshift(grp.slice(0, mid), grp.slice(mid));
      }
    }
    return verified;
  };

  // Preserve any PDF volumes that already fit <= maxBytes and subdivide only oversized PDF volumes
  const rawBuckets: OrderedPersonRecord[][] = [];
  const sourceBuckets = nonEmptyPdfBuckets.length >= 2 ? nonEmptyPdfBuckets : [allRecords];
  for (const srcBucket of sourceBuckets) {
    const isFirst = rawBuckets.length === 0;
    const est = estimateBucket(srcBucket, isFirst);
    if (est.totalBytes <= maxBytes) {
      rawBuckets.push([...srcBucket]);
    } else {
      rawBuckets.push(...subdivideRecords(srcBucket, isFirst));
    }
  }

  // Gentle spouse-pair boundary nudge across all adjacent volume cuts
  for (let b = 0; b < rawBuckets.length - 1; b += 1) {
    const left = rawBuckets[b];
    const right = rawBuckets[b + 1];
    if (!left || !right || left.length === 0 || right.length === 0) continue;
    const leftLast = left.at(-1);
    const rightFirst = right[0];
    if (!leftLast || !rightFirst || !spousePairs.has(`${leftLast.person.id}::${rightFirst.person.id}`)) {
      continue;
    }
    const tryMoveLeftToRight = left.length > 1 ? estimateBucket([leftLast, ...right], false) : null;
    const tryMoveRightToLeft = right.length > 1 ? estimateBucket([...left, rightFirst], b === 0) : null;
    const canMoveL2R = tryMoveLeftToRight !== null && tryMoveLeftToRight.totalBytes <= maxBytes;
    const canMoveR2L = tryMoveRightToLeft !== null && tryMoveRightToLeft.totalBytes <= maxBytes;

    if (canMoveL2R && canMoveR2L) {
      if (tryMoveLeftToRight.totalBytes <= tryMoveRightToLeft.totalBytes) {
        const moved = left.pop();
        if (moved) right.unshift(moved);
      } else {
        const moved = right.shift();
        if (moved) left.push(moved);
      }
    } else if (canMoveL2R) {
      const moved = left.pop();
      if (moved) right.unshift(moved);
    } else if (canMoveR2L) {
      const moved = right.shift();
      if (moved) left.push(moved);
    }
  }

  return buildPlanResult(rawBuckets, false);
}

/**
 * Builds the `personId -> EpubVolumeCrossRefTarget` map for all individuals whose full dossier
 * resides in a different EPUB volume than `currentVolumeNumber`.
 */
export function buildCrossVolumeTargetMap(
  ir: BookIntermediateRepresentation,
  plan: EpubMultiVolumePlan,
  currentVolumeNumber: number
): ReadonlyMap<string, EpubVolumeCrossRefTarget> {
  const out = new Map<string, EpubVolumeCrossRefTarget>();
  if (plan.totalVolumes <= 1) return out;

  for (const vol of ir.volumes) {
    for (const ch of vol.chapters) {
      for (const p of ch.people) {
        const targetVol = plan.personVolumeMap[p.id];
        if (targetVol !== undefined && targetVol !== currentVolumeNumber) {
          out.set(p.id, {
            volumeNumber: targetVol,
            totalVolumes: plan.totalVolumes,
            registerNumber: p.registerNumber,
            dossierNumber: p.dossierNumber,
          });
        }
      }
    }
  }
  return out;
}

function collectReferencedCitationNumbers(chapters: readonly BookIrChapter[]): readonly number[] {
  const cited = new Set<number>();
  for (const ch of chapters) {
    for (const p of ch.people) {
      for (const n of p.citationIndices) cited.add(n);
      for (const blk of p.narrativeBlocks ?? []) {
        for (const run of blk.runs) {
          if (run.kind === 'cite') {
            for (const n of run.citationIndices) cited.add(n);
          }
        }
      }
      for (const ev of p.events) {
        for (const n of ev.citationIndices) cited.add(n);
      }
      for (const ex of p.inlineExhibits ?? []) {
        for (const n of ex.footnoteNums) cited.add(n);
      }
      for (const cs of p.stubContext?.citedSources ?? []) {
        if (cs.citationNum !== null) cited.add(cs.citationNum);
      }
    }
  }
  return [...cited].sort((a, b) => a - b);
}

function remapCitationIndices(
  indices: readonly number[],
  remap: ReadonlyMap<number, number>
): readonly number[] {
  const out: number[] = [];
  for (const n of indices) {
    const mapped = remap.get(n);
    if (mapped !== undefined) out.push(mapped);
  }
  return out;
}

function remapPersonCitations(
  person: BookIrPersonDossier,
  remap: ReadonlyMap<number, number>
): BookIrPersonDossier {
  const narrativeBlocks: readonly BookIrNarrativeBlock[] | undefined = person.narrativeBlocks?.map((blk) => ({
    ...blk,
    runs: blk.runs.map(
      (run): BookIrInlineRun =>
        run.kind === 'cite'
          ? { ...run, citationIndices: remapCitationIndices(run.citationIndices, remap) }
          : run
    ),
  }));
  const inlineExhibits: readonly BookIrInlineExhibit[] | undefined = person.inlineExhibits?.map((ex) => ({
    ...ex,
    footnoteNums: remapCitationIndices(ex.footnoteNums, remap),
  }));
  const stubContext: BookIrStubContext | undefined = person.stubContext
    ? {
        ...person.stubContext,
        citedSources: person.stubContext.citedSources.map((cs) => ({
          ...cs,
          citationNum: cs.citationNum !== null ? (remap.get(cs.citationNum) ?? null) : null,
        })),
      }
    : undefined;

  return {
    ...person,
    citationIndices: remapCitationIndices(person.citationIndices, remap),
    events: person.events.map((ev) => ({
      ...ev,
      citationIndices: remapCitationIndices(ev.citationIndices, remap),
    })),
    ...(narrativeBlocks ? { narrativeBlocks } : {}),
    ...(inlineExhibits ? { inlineExhibits } : {}),
    ...(stubContext ? { stubContext } : {}),
  };
}

/**
 * Slices a compiled `BookIntermediateRepresentation` into a self-contained single-volume IR
 * matching `plan.volumes[volumeNumber - 1]`.
 *
 * Scopes chapters, people, endnotes (renumbered contiguously `1..M`), gazetteer entries,
 * gallery plates, frontispiece, living ledger, and index entries strictly to this volume.
 */
export function sliceBookIrForEpubVolume(
  ir: BookIntermediateRepresentation,
  plan: EpubMultiVolumePlan,
  volumeNumber: number
): BookIntermediateRepresentation {
  if (plan.totalVolumes <= 1) {
    return ir;
  }

  const volPlan = plan.volumes.find((v) => v.volumeNumber === volumeNumber);
  if (!volPlan) {
    throw new Error(`EPUB volume ${volumeNumber} not found in plan with ${plan.totalVolumes} volume(s).`);
  }

  const volPersonSet = new Set(volPlan.personIds);
  const rawChapters: BookIrChapter[] = [];
  for (const vol of ir.volumes) {
    for (const ch of vol.chapters) {
      const keptPeople = ch.people.filter((p) => volPersonSet.has(p.id));
      if (keptPeople.length > 0) {
        rawChapters.push({
          ...ch,
          people: keptPeople,
        });
      }
    }
  }

  // Scope and contiguously renumber endnotes 1..M strictly for citations used in this volume
  const endnoteByIndex = new Map<number, BookIrCitationRef>();
  for (const note of ir.endnotes) {
    endnoteByIndex.set(note.index, note);
  }
  const citedOldNums = collectReferencedCitationNumbers(rawChapters);
  const citationRemap = new Map<number, number>();
  const scopedEndnotes: BookIrCitationRef[] = [];
  for (const oldNum of citedOldNums) {
    const note = endnoteByIndex.get(oldNum);
    if (!note) continue;
    const newIndex = scopedEndnotes.length + 1;
    citationRemap.set(oldNum, newIndex);
    scopedEndnotes.push({
      ...note,
      index: newIndex,
    });
  }

  const scopedChapters: readonly BookIrChapter[] = rawChapters.map((ch) => ({
    ...ch,
    people: ch.people.map((p) => remapPersonCitations(p, citationRemap)),
  }));

  // Collect places referenced by people/events/narratives/plates/stubs inside this volume
  const referencedPlaceIds = new Set<string>();
  let includedEvents = 0;
  const uniqueMediaFiles = new Set<string>();
  for (const ch of scopedChapters) {
    for (const p of ch.people) {
      includedEvents += p.events.length;
      for (const mf of collectPersonMediaFiles(p)) uniqueMediaFiles.add(mf);
      for (const pid of collectPersonPlaceIds(p)) referencedPlaceIds.add(pid);
    }
  }

  const scopedGazetteer: readonly BookIrGazetteerEntry[] = ir.gazetteer.filter(
    (g) => referencedPlaceIds.has(g.id) || (g.linkedPersonIds ?? []).some((pid) => volPersonSet.has(pid))
  );
  const scopedGazetteerIds = new Set(scopedGazetteer.map((g) => g.id));
  for (const g of scopedGazetteer) {
    if (g.thumbnailFile) uniqueMediaFiles.add(g.thumbnailFile);
  }

  // Scope gallery plates
  const allGalleryPlates = ir.volumes.flatMap((v) => v.galleryPlates ?? []);
  const scopedGalleryPlates = allGalleryPlates.filter((card) => {
    const mentioned = card.mentionedPersonIds ?? [];
    if (mentioned.length > 0) {
      return mentioned.some((pid) => volPersonSet.has(pid));
    }
    return volumeNumber === 1;
  });
  for (const card of scopedGalleryPlates) {
    if (card.file) uniqueMediaFiles.add(card.file);
  }

  // Scope frontispiece
  const includeFrontispiece = Boolean(
    ir.frontispiece &&
      ((ir.frontispiece.linkedPersonId && volPersonSet.has(ir.frontispiece.linkedPersonId)) ||
        (!ir.frontispiece.linkedPersonId && volumeNumber === 1))
  );
  const scopedFrontispiece = includeFrontispiece ? ir.frontispiece : undefined;
  if (scopedFrontispiece?.file) uniqueMediaFiles.add(scopedFrontispiece.file);

  // Scope living ledger (Private editions only; preserve Tier 2 privacy)
  const scopedLivingLedger =
    ir.edition === 'private' && ir.livingLedger
      ? ir.livingLedger.filter((entry) => {
          const connectedIds = [
            ...entry.parents.map((k) => k.personId),
            ...entry.spouses.map((k) => k.personId),
            ...entry.children.map((k) => k.personId),
            ...entry.siblings.map((k) => k.personId),
          ];
          const connectsToVol = connectedIds.some((pid) => volPersonSet.has(pid));
          if (connectsToVol) return true;
          const connectsAnywhere = connectedIds.some((pid) => plan.personVolumeMap[pid] !== undefined);
          return !connectsAnywhere && volumeNumber === plan.totalVolumes;
        })
      : undefined;
  const scopedLivingIds = new Set((scopedLivingLedger ?? []).map((e) => e.id));

  // Scope index entries strictly to people/places/living entries touched in this volume
  const scopedIndexEntries = ir.indexEntries?.filter((entry) => {
    if (entry.principalPersonId && volPersonSet.has(entry.principalPersonId)) return true;
    if ((entry.principalPersonIds ?? []).some((pid) => volPersonSet.has(pid))) return true;
    if (entry.mentioningPersonIds.some((pid) => volPersonSet.has(pid))) return true;
    if (entry.livingLedgerPersonId && scopedLivingIds.has(entry.livingLedgerPersonId)) return true;
    if (entry.principalPlaceId && scopedGazetteerIds.has(entry.principalPlaceId)) return true;
    return false;
  });

  const matchingPdfVol =
    volPlan.sourcePdfVolumeNumber !== undefined
      ? ir.volumes.find((v) => v.volumeNumber === volPlan.sourcePdfVolumeNumber)
      : undefined;

  const slicedVolume: BookIrVolume = {
    volumeNumber,
    totalVolumes: plan.totalVolumes,
    volumeTitle: volPlan.volumeTitle,
    yearSpan: volPlan.yearSpan,
    personRangeLabel: volPlan.personRangeLabel,
    ...(volPlan.registerRangeLabel ? { registerRangeLabel: volPlan.registerRangeLabel } : {}),
    chapters: scopedChapters,
    ...(scopedFrontispiece ? { frontispiece: scopedFrontispiece } : {}),
    photoPlates: [],
    ...(scopedGalleryPlates.length > 0 ? { galleryPlates: scopedGalleryPlates } : {}),
    ...(matchingPdfVol?.timelineSvgByTrim ? { timelineSvgByTrim: matchingPdfVol.timelineSvgByTrim } : {}),
    ...(matchingPdfVol?.pedigreePlatesByTrim
      ? { pedigreePlatesByTrim: matchingPdfVol.pedigreePlatesByTrim }
      : {}),
    ...(matchingPdfVol?.migrationAtlasByTrim
      ? { migrationAtlasByTrim: matchingPdfVol.migrationAtlasByTrim }
      : {}),
    ...(scopedLivingLedger && scopedLivingLedger.length > 0 ? { livingLedger: scopedLivingLedger } : {}),
    ...(scopedIndexEntries && scopedIndexEntries.length > 0 ? { indexEntries: scopedIndexEntries } : {}),
    estimatedPages: matchingPdfVol?.estimatedPages ?? Math.max(1, scopedChapters.length * 4),
    personCount: volPlan.personCount,
  };

  return {
    ...ir,
    frontispiece: scopedFrontispiece,
    ...(scopedLivingLedger ? { livingLedger: scopedLivingLedger } : { livingLedger: undefined }),
    ...(scopedIndexEntries ? { indexEntries: scopedIndexEntries } : {}),
    volumes: [slicedVolume],
    gazetteer: scopedGazetteer,
    endnotes: scopedEndnotes,
    stats: {
      ...ir.stats,
      includedPeople: volPlan.personCount,
      ...(ir.edition === 'private' ? { includedLivingPeople: scopedLivingLedger?.length ?? 0 } : {}),
      includedEvents,
      includedPlaces: scopedGazetteer.length,
      includedSources: scopedEndnotes.length,
      includedMedia: uniqueMediaFiles.size,
    },
  };
}

/**
 * Plans and synchronously emits a complete 1..N volume Kindle-safe EPUB set (plus a STORE-mode
 * `.zip` box set when `totalVolumes >= 2` and `includeBundleZip !== false`).
 */
export function emitMultiVolumeEpubSet(
  ir: BookIntermediateRepresentation,
  options?: EmitMultiVolumeEpubSetOptions
): CompiledMultiVolumeEpubSet {
  const plan = planEpubVolumes(ir, options);
  const volumes: CompiledIrEpub[] = [];
  const warnings = [...plan.warnings];

  for (const volEntry of plan.volumes) {
    const volIr = sliceBookIrForEpubVolume(ir, plan, volEntry.volumeNumber);
    const crossVolumeTargetByPersonId = buildCrossVolumeTargetMap(ir, plan, volEntry.volumeNumber);
    const coverImage = options?.coverImageForVolume
      ? options.coverImageForVolume(volEntry.volumeNumber, plan.totalVolumes, volIr, volEntry)
      : options?.coverImage;

    const compiled = emitEpubFromBookIr(volIr, {
      ...options,
      coverImage,
      volumeContext:
        plan.totalVolumes > 1
          ? {
              volumeNumber: volEntry.volumeNumber,
              totalVolumes: plan.totalVolumes,
              collectionTitle: ir.title,
              yearSpanLabel: volEntry.yearSpan,
              crossVolumeTargetByPersonId,
            }
          : options?.volumeContext,
    });
    if (compiled.warnings) warnings.push(...compiled.warnings);
    volumes.push(compiled);
  }

  const shouldBuildZip = plan.totalVolumes >= 2 && (options?.includeBundleZip ?? true);
  const bundleZip = shouldBuildZip
    ? buildEpubBundleZip(
        volumes.map((v, idx) => ({
          volumeNumber: idx + 1,
          totalVolumes: plan.totalVolumes,
          bytes: v.bytes,
          filename: v.filename,
          volumeTitle: plan.volumes[idx]?.volumeTitle,
          yearSpan: plan.volumes[idx]?.yearSpan,
        })),
        {
          title: ir.title,
          familyName: ir.familyName,
          editionLabel: ir.editionLabel,
        }
      )
    : undefined;

  return {
    plan,
    volumes,
    ...(bundleZip ? { bundleZip } : {}),
    warnings,
  };
}

const DEFAULT_MULTI_VOLUME_EMIT_CONCURRENCY = 2;

/**
 * Async variant of `emitMultiVolumeEpubSet` supporting Web `CompressionStream('deflate-raw')`
 * and async `rasterizeSvgPlate` hooks.
 */
export async function emitMultiVolumeEpubSetAsync(
  ir: BookIntermediateRepresentation,
  options?: EmitMultiVolumeEpubSetAsyncOptions
): Promise<CompiledMultiVolumeEpubSet> {
  const plan = planEpubVolumes(ir, options);
  const warnings = [...plan.warnings];
  const volumeConcurrency = plan.volumes.length > 1 ? DEFAULT_MULTI_VOLUME_EMIT_CONCURRENCY : 1;
  const innerConcurrency = {
    zipDeflateConcurrency: Math.max(1, Math.floor(DEFAULT_ZIP_DEFLATE_CONCURRENCY / volumeConcurrency)),
    svgRasterizeConcurrency: Math.max(1, Math.floor(DEFAULT_SVG_RASTERIZE_CONCURRENCY / volumeConcurrency)),
  };

  const volumes = await mapWithConcurrency(plan.volumes, volumeConcurrency, async (volEntry) => {
    const volIr = sliceBookIrForEpubVolume(ir, plan, volEntry.volumeNumber);
    const crossVolumeTargetByPersonId = buildCrossVolumeTargetMap(ir, plan, volEntry.volumeNumber);
    const coverImage = options?.coverImageForVolume
      ? await options.coverImageForVolume(volEntry.volumeNumber, plan.totalVolumes, volIr, volEntry)
      : options?.coverImage;

    return emitEpubFromBookIrAsyncWithConcurrency(
      volIr,
      {
        ...options,
        coverImage,
        volumeContext:
          plan.totalVolumes > 1
            ? {
                volumeNumber: volEntry.volumeNumber,
                totalVolumes: plan.totalVolumes,
                collectionTitle: ir.title,
                yearSpanLabel: volEntry.yearSpan,
                crossVolumeTargetByPersonId,
              }
            : options?.volumeContext,
      },
      innerConcurrency
    );
  });

  for (const compiled of volumes) {
    if (compiled.warnings) warnings.push(...compiled.warnings);
  }

  const shouldBuildZip = plan.totalVolumes >= 2 && (options?.includeBundleZip ?? true);
  const bundleZip = shouldBuildZip
    ? buildEpubBundleZip(
        volumes.map((v, idx) => ({
          volumeNumber: idx + 1,
          totalVolumes: plan.totalVolumes,
          bytes: v.bytes,
          filename: v.filename,
          volumeTitle: plan.volumes[idx]?.volumeTitle,
          yearSpan: plan.volumes[idx]?.yearSpan,
        })),
        {
          title: ir.title,
          familyName: ir.familyName,
          editionLabel: ir.editionLabel,
        }
      )
    : undefined;

  return {
    plan,
    volumes,
    ...(bundleZip ? { bundleZip } : {}),
    warnings,
  };
}
