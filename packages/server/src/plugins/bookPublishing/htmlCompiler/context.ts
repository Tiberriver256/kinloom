import {
  type ArchiveBundle,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Person,
  type Place,
  resolveBrandSpec,
  type SourceRecord,
} from '@kinloom/core';
import { cleanPersonDisplayName, restoreNordicPlaceDiacritics } from '../bookArchivalText.js';
import {
  createBookCitationRegistry,
  formatEvidenceExplainedHtmlFromText,
  formatEvidenceExplainedSource,
  isDraftPlaceholderSource,
} from '../bookCitations.js';
import {
  buildAhnentafelPedigreeCharts,
  buildSafeAncestralKinshipMaps,
  buildScopedKinshipIndex,
  computeGenerationalModel,
  groupScopedPeopleIntoChapters,
  indexScopedBookEntities,
  prepareBookArchive,
} from '../bookDataModel.js';
import { createMentionMatcher } from '../bookMentionMatcher.js';
import { packPedigreeChartsIntoPlates } from '../bookPedigreeLayout.js';
import { buildPersonIndexName, isRenderableImageUri } from '../bookPersonFormatting.js';
import { renderBookMigrationAtlasSvg, renderBookTimelineSvg } from '../bookPlates.js';
import { formatLongProseDate, pluralize, toRomanLower, typographize } from '../bookTypography.js';
import { BOOK_TRIM_PRESETS, computeInteriorGeometry, evaluateImageDpi } from '../geometry.js';
import type {
  BookBindingStyle,
  BookBuildWarning,
  BookChapterSummary,
  BookCompiledPage,
  BookCompileOptions,
  BookEdition,
  BookImageDpiAudit,
  BookPageKind,
  BookPaperStock,
  BookTrimPresetId,
} from '../types.js';
import { buildChronologicalChapters } from '../volumePlanner.js';

const DEFAULT_TRIM_PRESET: BookTrimPresetId = 'us-letter-landscape';
const DEFAULT_BINDING: BookBindingStyle = 'hardcover-casewrap-glossy';
const DEFAULT_PAPER_STOCK: BookPaperStock = '80lb-coated-white-color';
const DEFAULT_PHOTO_BOX_WIDTH_IN = 4.5;
const DEFAULT_PHOTO_BOX_HEIGHT_IN = 3.25;

type BundleKinshipEdge = ArchiveBundle['kinship'][number];

function isPersonArray(value: unknown): value is readonly Person[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'object' && item !== null && 'id' in item && 'full_name' in item)
  );
}

function isKinshipEdgeArray(value: unknown): value is readonly BundleKinshipEdge[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === 'object' && item !== null && 'from' in item && 'to' in item && 'relation' in item
    )
  );
}

export function extractFullArchiveAncestralContext(
  bundle: ArchiveBundle,
  opts: BookCompileOptions
): {
  readonly rawFullPeople: readonly Person[];
  readonly rawFullKinship: readonly BundleKinshipEdge[];
} {
  let rawFullPeople: readonly Person[] | undefined;
  let rawFullKinship: readonly BundleKinshipEdge[] | undefined;

  if (
    'ancestralContext' in bundle &&
    typeof bundle.ancestralContext === 'object' &&
    bundle.ancestralContext !== null
  ) {
    const ctx = bundle.ancestralContext;
    if ('people' in ctx && isPersonArray(ctx.people)) {
      rawFullPeople = ctx.people;
    } else if ('fullPeople' in ctx && isPersonArray(ctx.fullPeople)) {
      rawFullPeople = ctx.fullPeople;
    }
    if ('kinship' in ctx && isKinshipEdgeArray(ctx.kinship)) {
      rawFullKinship = ctx.kinship;
    } else if ('fullKinship' in ctx && isKinshipEdgeArray(ctx.fullKinship)) {
      rawFullKinship = ctx.fullKinship;
    }
  }

  if (
    (!rawFullPeople || !rawFullKinship) &&
    'ancestralContext' in opts &&
    typeof opts.ancestralContext === 'object' &&
    opts.ancestralContext !== null
  ) {
    const ctx = opts.ancestralContext;
    if (!rawFullPeople && 'people' in ctx && isPersonArray(ctx.people)) {
      rawFullPeople = ctx.people;
    } else if (!rawFullPeople && 'fullPeople' in ctx && isPersonArray(ctx.fullPeople)) {
      rawFullPeople = ctx.fullPeople;
    }
    if (!rawFullKinship && 'kinship' in ctx && isKinshipEdgeArray(ctx.kinship)) {
      rawFullKinship = ctx.kinship;
    } else if (!rawFullKinship && 'fullKinship' in ctx && isKinshipEdgeArray(ctx.fullKinship)) {
      rawFullKinship = ctx.fullKinship;
    }
  }

  if (!rawFullPeople && 'fullArchivePeople' in opts && isPersonArray(opts.fullArchivePeople)) {
    rawFullPeople = opts.fullArchivePeople;
  }
  if (!rawFullKinship && 'fullArchiveKinship' in opts && isKinshipEdgeArray(opts.fullArchiveKinship)) {
    rawFullKinship = opts.fullArchiveKinship;
  }

  return {
    rawFullPeople: rawFullPeople ?? bundle.people,
    rawFullKinship: rawFullKinship ?? bundle.kinship,
  };
}

const RE_SINGLE_WS = /\s/;

function isJsWhitespaceCode(code: number): boolean {
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return true;
  if (code < 0xa0) return false;
  if (code === 0xa0) return true;
  return RE_SINGLE_WS.test(String.fromCharCode(code));
}

/**
 * Simulates CSS word-boundary and `overflow-wrap: break-word` wrapping so narrow
 * rail cells, kinship entries, captions, and event rows never underestimate line wraps.
 */
export function countWrappedTextLines(text: string, charsPerLine: number): number {
  const cap = Math.max(6, Math.floor(charsPerLine));
  const len = text.length;
  if (len <= cap) {
    return 1;
  }
  let i = 0;
  let lines = 1;
  let curLen = 0;

  while (i < len) {
    // Skip whitespace run (inline ASCII fast path)
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c > 0x20 && c < 0xa0) break;
      if (c !== 0x20 && (c < 0x09 || c > 0x0d) && c !== 0xa0 && !isJsWhitespaceCode(c)) break;
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const wordStart = i;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c > 0x20 && c < 0xa0) {
        i += 1;
        continue;
      }
      if (c === 0x20 || (c >= 0x09 && c <= 0x0d) || c === 0xa0 || isJsWhitespaceCode(c)) break;
      i += 1;
    }
    const wLen = i - wordStart;
    if (curLen === 0) {
      if (wLen <= cap) {
        curLen = wLen;
      } else {
        const fullChunks = Math.floor(wLen / cap);
        const rem = wLen % cap;
        lines += rem === 0 ? fullChunks - 1 : fullChunks;
        curLen = rem === 0 ? cap : rem;
      }
      continue;
    }
    if (curLen + 1 + wLen <= cap) {
      curLen += 1 + wLen;
    } else {
      lines += 1;
      if (wLen <= cap) {
        curLen = wLen;
      } else {
        const fullChunks = Math.floor(wLen / cap);
        const rem = wLen % cap;
        lines += rem === 0 ? fullChunks - 1 : fullChunks;
        curLen = rem === 0 ? cap : rem;
      }
    }
  }

  return lines;
}

export interface PushPageInput {
  readonly kind: BookPageKind;
  readonly sectionTitle: string;
  readonly heading: string;
  readonly subtitle?: string | undefined;
  readonly lines: readonly string[];
  readonly footnotes: readonly string[];
  readonly suppressRunningHead?: boolean;
  readonly suppressFolio?: boolean;
  readonly isDropFolio?: boolean;
  readonly htmlContent?: string | undefined;
  readonly imageDataUri?: string | undefined;
  readonly imageCaption?: string | undefined;
}

export interface PushedPageRef {
  readonly physicalPage: number;
  readonly displayFolio: string;
  readonly bodyNum: number;
}

export interface HtmlBookTrimGeometry {
  readonly isNarrowPortraitTrim: boolean;
  readonly isMediumWidthTrim: boolean;
  readonly isCompactLandscapeTrim: boolean;
  readonly isTallPortraitTrim: boolean;
  readonly previewGeom: ReturnType<typeof computeInteriorGeometry>;
  readonly liveContentHeightPt: number;
  readonly liveContentWidthPt: number;
  readonly railInnerWidthPt: number;
  readonly mainWidthPt: number;
  readonly railGapPt: number;
  readonly railLabelPt: number;
  readonly railMaxBudgetPt: number;
  readonly mainMaxBudgetPt: number;
  readonly contColCount: 1 | 2;
  readonly contColWidthPt: number;
  readonly continuationCharsPerLine: number;
  readonly contEventDescCharsPerLine: number;
  readonly maxChapterRosterRows: number;
}

export interface HtmlBookIndexAccumulator {
  term: string;
  category: 'person' | 'place';
  pages: Set<number>;
  principalPages: Set<number>;
}

export interface HtmlBookCompileContext {
  readonly opts: BookCompileOptions;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition: BookEdition;
  readonly trimPreset: BookTrimPresetId;
  readonly binding: BookBindingStyle;
  readonly paperStock: BookPaperStock;
  readonly proofMarks: boolean;
  readonly generatedAt: string;
  readonly editionYear: string;
  readonly humanCompiledDate: string;
  readonly referenceYear: number;
  readonly brand: ReturnType<typeof resolveBrandSpec>;
  readonly archive: ReturnType<typeof prepareBookArchive>;
  readonly entities: ReturnType<typeof indexScopedBookEntities>;
  readonly isAllowedImageUri: (uri?: string | null) => boolean;
  readonly imageAudits: BookImageDpiAudit[];
  readonly warnings: BookBuildWarning[];
  readonly getFormattedSource: (
    src: SourceRecord,
    asHtml?: boolean
  ) => { readonly text: string; readonly html: string };
  readonly registerSource: (sourceId: string) => number | null;
  readonly citedSourcesOrdered: readonly SourceRecord[];
  readonly hasHomonym: (person: Person) => boolean;
  readonly getCleanDisplayName: (person: Person) => string;
  readonly getLifespan: (person: Person) => string;
  readonly getTypographizedPlaceFullName: (placeId: string | null | undefined) => string;
  readonly getStubFormattedPlaceName: (placeId: string) => string;
  readonly getPersonIndexName: (person: Person, lifespan: string) => string;
  readonly collectPlaceHierarchyIds: (startPlaceId: string | null | undefined) => readonly string[];
  readonly getEventPlaceDisplay: (placeId: string | null | undefined) => {
    readonly placeName: string;
    readonly placeNameLow: string;
    readonly typographizedPlaceName: string;
    readonly cleanPlName: string;
    readonly cleanPlNameLow: string;
    readonly baseCounty: string;
    readonly baseCountyLow: string;
  };
  readonly kinship: ReturnType<typeof buildScopedKinshipIndex>;
  readonly chapters: ReturnType<typeof groupScopedPeopleIntoChapters>;
  readonly safeFullPersonById: ReadonlyMap<string, Person>;
  readonly safeFullParentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly safeFullChildrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly generationalModel: ReturnType<typeof computeGenerationalModel>;
  readonly timelineSvg: string;
  readonly pedigreeChartsSet: ReturnType<typeof buildAhnentafelPedigreeCharts>;
  readonly pedigreePlates: ReturnType<typeof packPedigreeChartsIntoPlates>;
  readonly totalGenerations: number;
  readonly migrationPlate: ReturnType<typeof renderBookMigrationAtlasSvg>;
  readonly gazetteerPlaces: readonly Place[];
  readonly validSourceCount: number;
  readonly indexPageMap: Map<string, HtmlBookIndexAccumulator>;
  readonly recordIndexTerm: (
    category: 'person' | 'place',
    term: string,
    bodyPageNumber: number,
    isPrincipal?: boolean
  ) => void;
  readonly pages: BookCompiledPage[];
  readonly pushPage: (input: PushPageInput) => PushedPageRef;
  readonly ensureNextIsRecto: () => void;
  readonly beginMainBody: () => void;
  readonly trimGeom: HtmlBookTrimGeometry;
  readonly searchablePlaceIdsByLowerName: ReadonlyMap<string, string[]>;
  readonly placeMentionMatcher: ReturnType<typeof createMentionMatcher>;
  readonly placeMediaByPlaceId: ReadonlyMap<string, MediaItem>;
  readonly dossierBodyPageByPersonId: Map<string, number>;
  readonly dossierPageIndicesByPersonId: Map<string, number>;
  readonly placeBodyPagesMap: Map<string, Set<number>>;
  readonly chapterSummaries: BookChapterSummary[];
  readonly allDossierDisplayedMediaIds: Set<string>;
  globalDossierNum: number;
  globalPlateNum: number;
}

export function createHtmlBookCompileContext(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: BookCompileOptions | undefined;
}): HtmlBookCompileContext {
  const opts = params.options ?? {};
  const edition: BookEdition = opts.edition ?? 'public';
  const trimPreset = opts.trimPreset ?? DEFAULT_TRIM_PRESET;
  const binding = opts.binding ?? DEFAULT_BINDING;
  const paperStock = opts.paperStock ?? DEFAULT_PAPER_STOCK;
  const proofMarks = Boolean(opts.proofMarks);
  const generatedAt = opts.generatedAtIso ?? new Date().toISOString();
  const editionYear = generatedAt.slice(0, 4) || '2026';
  const humanCompiledDate = formatLongProseDate(generatedAt);
  const referenceYear = opts.referenceYear ?? 2026;

  const brand = resolveBrandSpec(params.siteConfig);
  const archive = prepareBookArchive({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition,
    referenceYear,
    title: opts.title,
    subtitle: opts.subtitle,
    dedication: opts.dedication,
    includeLiving: opts.includeLiving,
    allowLivingPortraits: opts.allowLivingPortraits,
    acknowledgeReviewFlags: opts.acknowledgeReviewFlags,
    branchId: opts.branchId,
    rootPersonId: opts.rootPersonId,
    useSiteTitleForFamilyNameFallback: false,
    formatDefaultTitle: (fam) => `${fam} Family Archive`,
    formatDefaultSubtitle: (fam) => `An Archival Monograph of the ${fam} Lineage`,
    useRedactedPeopleForSubtitleSpan: false,
    rewriteExplorerSubtitle: false,
    excludeLivingFromScopedPeople: false,
    resolveMediaPersonIds: (m) => (m.person_id ? [m.person_id] : []),
  });

  const { redacted, includeLiving, scopedPeople, sourceById, scopedEvents, scopedMedia, scopedNarratives } =
    archive;

  // Pre-index events, media, and narratives by person ID in O(E + M + N) to eliminate O(P * (E + M + N)) scans
  const entities = indexScopedBookEntities({
    scopedEvents,
    scopedMedia,
    scopedNarratives,
    treatSinglePersonNarrativeAsDedicated: false,
  });

  // Build image DPI audits & warnings
  const isAllowedImageUri = (uri?: string | null): boolean => isRenderableImageUri(uri, opts.mediaBaseUrl);
  const imageAudits: BookImageDpiAudit[] = [];
  const warnings: BookBuildWarning[] = [];
  if (redacted.reviewFlagsAcknowledged && redacted.reviewFlags.length > 0) {
    warnings.push({
      code: 'privacy_review_acknowledged',
      message: `${pluralize(redacted.reviewFlags.length, 'living-privacy review flag')} acknowledged for private edition compilation.`,
    });
  }

  for (const media of scopedMedia) {
    const dim = opts.imageDimensionsByFile?.[media.file];
    if (dim) {
      const audit = evaluateImageDpi({
        mediaId: media.id,
        file: media.file,
        widthPx: dim.widthPx,
        heightPx: dim.heightPx,
        placedWidthIn: DEFAULT_PHOTO_BOX_WIDTH_IN,
        placedHeightIn: DEFAULT_PHOTO_BOX_HEIGHT_IN,
      });
      imageAudits.push(audit);
      if (audit.status === 'low') {
        warnings.push({
          code: 'low_resolution_image',
          entityId: media.id,
          message: `Media "${media.caption}" resolves to ${audit.effectiveDpi} DPI at ${audit.placedWidthIn}×${audit.placedHeightIn} in; recommended max ${audit.recommendedWidthIn}×${audit.recommendedHeightIn} in.`,
        });
      } else if (audit.status === 'warn') {
        warnings.push({
          code: 'medium_resolution_image',
          entityId: media.id,
          message: `Media "${media.caption}" resolves to ${audit.effectiveDpi} DPI (below 300 DPI ideal print sharpness).`,
        });
      }
    }
  }

  // Memoize Evidence Explained citation formatting per source ID (eliminating 4-6x redundant regex passes per source)
  const formattedSourcePlainCache = new Map<string, { readonly text: string; readonly html: string }>();
  const formattedSourceHtmlCache = new Map<string, { readonly text: string; readonly html: string }>();
  const getFormattedSource = (
    src: SourceRecord,
    asHtml = false
  ): { readonly text: string; readonly html: string } => {
    if (asHtml) {
      const cachedHtml = formattedSourceHtmlCache.get(src.id);
      if (cachedHtml) return cachedHtml;
      const cachedPlain = formattedSourcePlainCache.get(src.id);
      if (cachedPlain) {
        const upgraded = {
          text: cachedPlain.text,
          html: formatEvidenceExplainedHtmlFromText(cachedPlain.text),
        };
        formattedSourceHtmlCache.set(src.id, upgraded);
        return upgraded;
      }
      const computed = formatEvidenceExplainedSource(src, true);
      formattedSourceHtmlCache.set(src.id, computed);
      formattedSourcePlainCache.set(src.id, { text: computed.text, html: computed.text });
      return computed;
    }
    const cachedPlain = formattedSourcePlainCache.get(src.id);
    if (cachedPlain) return cachedPlain;
    const computed = formatEvidenceExplainedSource(src, false);
    formattedSourcePlainCache.set(src.id, computed);
    return computed;
  };

  // Citations registry (filters out draft demo placeholders & deduplicates identical canonical records)
  const { registerSource, citedSourcesOrdered } = createBookCitationRegistry({
    sourceById,
    getFormattedSource,
  });

  // Memoize clean person display names, lifespans, formatted place names, homonym flags, and index names
  const cleanDisplayNameCache = new Map<string, string>();
  const getCleanDisplayName = (person: Person): string => {
    const cached = cleanDisplayNameCache.get(person.id);
    if (cached !== undefined) return cached;
    const computed = cleanPersonDisplayName(person.full_name);
    cleanDisplayNameCache.set(person.id, computed);
    return computed;
  };

  const lifespanCache = new Map<string, string>();
  const getLifespan = (person: Person): string => {
    const cached = lifespanCache.get(person.id);
    if (cached !== undefined) return cached;
    const computed = formatDeceasedLifespan(person);
    lifespanCache.set(person.id, computed);
    return computed;
  };

  const typographizedPlaceFullNameCache = new Map<string, string>();
  const getTypographizedPlaceFullName = (placeId: string | null | undefined): string => {
    if (!placeId) return '';
    const cached = typographizedPlaceFullNameCache.get(placeId);
    if (cached !== undefined) return cached;
    const fullName = archive.placeById.get(placeId)?.full_name ?? '';
    const computed = fullName ? typographize(fullName) : '';
    typographizedPlaceFullNameCache.set(placeId, computed);
    return computed;
  };

  const RE_STRIP_USA_PLACE = /,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i;
  const stubFormattedPlaceNameCache = new Map<string, string>();
  const getStubFormattedPlaceName = (placeId: string): string => {
    const cached = stubFormattedPlaceNameCache.get(placeId);
    if (cached !== undefined) return cached;
    const fullName = archive.placeById.get(placeId)?.full_name ?? '';
    const computed = fullName
      ? restoreNordicPlaceDiacritics(typographize(fullName.replace(RE_STRIP_USA_PLACE, '').trim()))
      : '';
    stubFormattedPlaceNameCache.set(placeId, computed);
    return computed;
  };

  // Detect homonymous people so the index disambiguates them by lifespan (NGSQ standard)
  const baseNameCounts = new Map<string, number>();
  for (const person of scopedPeople) {
    const key = person.surname
      ? `${person.surname.toLowerCase()}::${cleanPersonDisplayName(person.given_name).toLowerCase()}`
      : getCleanDisplayName(person).toLowerCase();
    baseNameCounts.set(key, (baseNameCounts.get(key) ?? 0) + 1);
  }
  const homonymCache = new Map<string, boolean>();
  const hasHomonym = (person: Person): boolean => {
    const cached = homonymCache.get(person.id);
    if (cached !== undefined) return cached;
    const key = person.surname
      ? `${person.surname.toLowerCase()}::${cleanPersonDisplayName(person.given_name).toLowerCase()}`
      : getCleanDisplayName(person).toLowerCase();
    const res = (baseNameCounts.get(key) ?? 0) > 1;
    homonymCache.set(person.id, res);
    return res;
  };

  const personIndexNameCache = new Map<string, string>();
  const getPersonIndexName = (person: Person, lifespan: string): string => {
    const cacheKey = `${person.id}\u0000${lifespan}`;
    const cached = personIndexNameCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const computed = buildPersonIndexName(person, lifespan, hasHomonym(person));
    personIndexNameCache.set(cacheKey, computed);
    return computed;
  };

  const EMPTY_PLACE_IDS: readonly string[] = [];
  const placeHierarchyCache = new Map<string, readonly string[]>();
  const collectPlaceHierarchyIds = (startPlaceId: string | null | undefined): readonly string[] => {
    if (!startPlaceId) return EMPTY_PLACE_IDS;
    const cached = placeHierarchyCache.get(startPlaceId);
    if (cached !== undefined) return cached;
    const ids: string[] = [];
    let curPlaceId: string | null | undefined = startPlaceId;
    const visited = new Set<string>();
    while (curPlaceId && !visited.has(curPlaceId)) {
      visited.add(curPlaceId);
      ids.push(curPlaceId);
      curPlaceId = archive.placeById.get(curPlaceId)?.parent_id;
    }
    placeHierarchyCache.set(startPlaceId, ids);
    return ids;
  };

  const EMPTY_HTML_EVENT_PLACE_DISPLAY = {
    placeName: '',
    placeNameLow: '',
    typographizedPlaceName: '',
    cleanPlName: '',
    cleanPlNameLow: '',
    baseCounty: '',
    baseCountyLow: '',
  } as const;
  const htmlEventPlaceDisplayCache = new Map<
    string,
    {
      readonly placeName: string;
      readonly placeNameLow: string;
      readonly typographizedPlaceName: string;
      readonly cleanPlName: string;
      readonly cleanPlNameLow: string;
      readonly baseCounty: string;
      readonly baseCountyLow: string;
    }
  >();
  const getEventPlaceDisplay = (placeId: string | null | undefined) => {
    if (!placeId) return EMPTY_HTML_EVENT_PLACE_DISPLAY;
    const cached = htmlEventPlaceDisplayCache.get(placeId);
    if (cached !== undefined) return cached;
    const placeObj = archive.placeById.get(placeId);
    const placeName = placeObj?.name ?? '';
    if (!placeName) {
      htmlEventPlaceDisplayCache.set(placeId, EMPTY_HTML_EVENT_PLACE_DISPLAY);
      return EMPTY_HTML_EVENT_PLACE_DISPLAY;
    }
    const cleanPlName = typographize(placeName.replace(/\s*\([^)]*\)/g, '').trim());
    const baseCounty = cleanPlName.replace(/\s+County$/i, '').trim();
    const computed = {
      placeName,
      placeNameLow: placeName.toLowerCase(),
      typographizedPlaceName: typographize(placeName),
      cleanPlName,
      cleanPlNameLow: cleanPlName.toLowerCase(),
      baseCounty,
      baseCountyLow: baseCounty.toLowerCase(),
    };
    htmlEventPlaceDisplayCache.set(placeId, computed);
    return computed;
  };

  const kinship = buildScopedKinshipIndex({
    kinship: redacted.kinship,
    people: scopedPeople,
    includeChildEdges: false,
    symmetricSpouses: false,
    computeGenerations: true,
  });
  const chapters =
    opts.chapterGrouping === 'chronological'
      ? buildChronologicalChapters(scopedPeople, redacted.kinship, redacted.events)
      : groupScopedPeopleIntoChapters(scopedPeople, params.siteConfig);

  // Full-archive ancestral context for sliced multi-volume generation depth & pedigree plates
  // while strictly enforcing public-edition living-person privacy redaction!
  const { rawFullPeople, rawFullKinship } = extractFullArchiveAncestralContext(params.bundle, opts);
  const { redactedFullLivingIds, safeFullPersonById, safeFullParentsOf, safeFullChildrenOf } =
    buildSafeAncestralKinshipMaps({
      rawFullPeople,
      rawFullKinship,
      includeLiving,
      preferRedactedPeopleWhenIncludingLiving: false,
      privacyConfig: params.siteConfig.privacy,
      referenceYear,
    });

  // Precompute visual plates
  const generationalModel = computeGenerationalModel({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople,
    scopedKinship: redacted.kinship,
  });
  const timelineSvg = renderBookTimelineSvg(scopedPeople, params.siteConfig, { trimPreset });
  const pedigreeChartsSet = buildAhnentafelPedigreeCharts({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople,
    scopedKinship: redacted.kinship,
    redactedLivingIds: redactedFullLivingIds,
    places: redacted.places,
    events: redacted.events,
    siteConfig: params.siteConfig,
    rootPersonId: opts.rootPersonId,
    maxCharts: 10,
  });
  const pedigreePlates = packPedigreeChartsIntoPlates(pedigreeChartsSet.charts, { trimPreset });
  const totalGenerations = Math.max(1, generationalModel.generationCount);
  const migrationPlate = renderBookMigrationAtlasSvg(redacted, scopedPeople, params.siteConfig, {
    trimPreset,
  });

  // Compute reconciled Gazetteer & Citation counts up front so Preface matches 100%
  const gazetteerPlaces = redacted.places
    .filter((p) => p.place_type !== 'country')
    .toSorted((a, b) => a.full_name.localeCompare(b.full_name));
  const validSourceCount = redacted.sources.filter((s) => !isDraftPlaceholderSource(s)).length;

  // Index tracking (using display Arabic page numbers for body/back matter)
  const indexPageMap = new Map<string, HtmlBookIndexAccumulator>();
  const indexTermAccumCache = new Map<string, HtmlBookIndexAccumulator | null>();
  const recordIndexTerm = (
    category: 'person' | 'place',
    term: string,
    bodyPageNumber: number,
    isPrincipal = false
  ): void => {
    const rawKey = `${category}\u0000${term}`;
    let existing = indexTermAccumCache.get(rawKey);
    if (existing === undefined) {
      const cleaned = typographize(term.trim());
      if (!cleaned) {
        indexTermAccumCache.set(rawKey, null);
        return;
      }
      const key = `${category}::${cleaned.toLowerCase()}`;
      const found = indexPageMap.get(key);
      if (found) {
        existing = found;
        indexTermAccumCache.set(rawKey, found);
      } else {
        const created: HtmlBookIndexAccumulator = {
          term: cleaned,
          category,
          pages: new Set([bodyPageNumber]),
          principalPages: isPrincipal ? new Set([bodyPageNumber]) : new Set(),
        };
        indexPageMap.set(key, created);
        indexTermAccumCache.set(rawKey, created);
        return;
      }
    }
    if (existing === null) {
      return;
    }
    existing.pages.add(bodyPageNumber);
    if (isPrincipal) {
      existing.principalPages.add(bodyPageNumber);
    }
  };

  // Page builder with automatic CMOS Recto/Verso parity & Roman -> Arabic folio transition
  const pages: BookCompiledPage[] = [];
  let inFrontMatter = true;
  let bodyPageCounter = 0;
  let lastRawSectionTitle = '';
  let lastTypoSectionTitle = '';

  const pushPage = (input: PushPageInput): PushedPageRef => {
    const physicalPage = pages.length + 1;
    let displayFolio: string;
    let bodyNum = physicalPage;
    if (inFrontMatter) {
      displayFolio = toRomanLower(physicalPage);
    } else {
      bodyPageCounter += 1;
      bodyNum = bodyPageCounter;
      displayFolio = String(bodyPageCounter);
    }
    let sectionTitle: string;
    if (input.sectionTitle === lastRawSectionTitle) {
      sectionTitle = lastTypoSectionTitle;
    } else {
      lastRawSectionTitle = input.sectionTitle;
      sectionTitle = typographize(input.sectionTitle);
      lastTypoSectionTitle = sectionTitle;
    }
    pages.push({
      pageNumber: physicalPage,
      kind: input.kind,
      sectionTitle,
      heading: typographize(input.heading),
      subtitle: input.subtitle ? typographize(input.subtitle) : undefined,
      lines: input.lines,
      footnotes: input.footnotes,
      displayFolio,
      suppressRunningHead: input.suppressRunningHead,
      suppressFolio: input.suppressFolio,
      isDropFolio: input.isDropFolio,
      htmlContent: input.htmlContent,
      imageDataUri: input.imageDataUri,
      imageCaption: input.imageCaption,
    });
    return { physicalPage, displayFolio, bodyNum };
  };

  const ensureNextIsRecto = (): void => {
    if (pages.length % 2 === 1) {
      pushPage({
        kind: 'blank-verso',
        sectionTitle: '',
        heading: '',
        lines: [],
        footnotes: [],
        suppressRunningHead: true,
        suppressFolio: true,
      });
    }
  };

  const beginMainBody = (): void => {
    inFrontMatter = false;
  };

  // Compute exact trim-aware live box geometry (matching bookStyles.ts gutter & rail predicates 1:1!)
  const presetDims = BOOK_TRIM_PRESETS[trimPreset];
  const isNarrowPortraitTrim = presetDims.trimWidthIn <= 6.8;
  const isMediumWidthTrim = presetDims.trimWidthIn <= 8.8;
  const isCompactLandscapeTrim = presetDims.trimHeightIn <= 7.5;
  const isTallPortraitTrim = presetDims.trimHeightIn >= 10.5;

  const conservativePageEstimate = Math.max(
    24,
    scopedPeople.length * (isNarrowPortraitTrim ? 15 : isCompactLandscapeTrim ? 14 : 9) + 48
  );
  const previewGeom = computeInteriorGeometry({
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: conservativePageEstimate,
  });

  const innerMarginIn = Math.max(previewGeom.insideGutterIn, isNarrowPortraitTrim ? 0.65 : 0.875);
  const outerMarginIn = isNarrowPortraitTrim ? 0.55 : isMediumWidthTrim ? 0.68 : 0.825;
  const topMarginIn = isCompactLandscapeTrim ? 0.66 : isNarrowPortraitTrim ? 0.68 : 0.78;
  const bottomMarginIn = isCompactLandscapeTrim ? 0.82 : isNarrowPortraitTrim ? 0.84 : 0.96;

  const liveContentHeightPt = (previewGeom.trimHeightIn - topMarginIn - bottomMarginIn) * 72;
  const liveContentWidthPt = (previewGeom.trimWidthIn - innerMarginIn - outerMarginIn) * 72;

  const railOuterWidthIn = isNarrowPortraitTrim ? 1.58 : isMediumWidthTrim ? 2.36 : 3.04;
  const railPadRightIn = isNarrowPortraitTrim ? 0.14 : 0.24;
  const dossierGapIn = isNarrowPortraitTrim ? 0.18 : isMediumWidthTrim ? 0.28 : 0.36;

  const railInnerWidthPt = (railOuterWidthIn - railPadRightIn) * 72 - 0.6;
  const mainWidthPt = liveContentWidthPt - (railOuterWidthIn + dossierGapIn) * 72;
  const railGapPt = isNarrowPortraitTrim ? 6.0 : 9.0;
  const railLabelPt = isNarrowPortraitTrim ? 16.0 : 17.5;

  const railMaxBudgetPt = liveContentHeightPt - (isTallPortraitTrim ? 18.0 : 20.0);
  const mainMaxBudgetPt = liveContentHeightPt - (isTallPortraitTrim ? 20.0 : 22.0);

  const contColCount: 1 | 2 = isNarrowPortraitTrim ? 1 : 2;
  const contColGapPt = 0.36 * 72;
  const contColWidthPt = contColCount === 1 ? liveContentWidthPt : (liveContentWidthPt - contColGapPt) / 2;
  const continuationCharsPerLine = Math.max(24, Math.floor(contColWidthPt / 4.85));
  const contEventDescCharsPerLine = Math.max(
    18,
    Math.floor((liveContentWidthPt - (isNarrowPortraitTrim ? 112 : 148)) / 4.55)
  );
  const maxChapterRosterRows = isNarrowPortraitTrim
    ? 36
    : isCompactLandscapeTrim
      ? 36
      : isTallPortraitTrim
        ? 66
        : 48;

  const trimGeom: HtmlBookTrimGeometry = {
    isNarrowPortraitTrim,
    isMediumWidthTrim,
    isCompactLandscapeTrim,
    isTallPortraitTrim,
    previewGeom,
    liveContentHeightPt,
    liveContentWidthPt,
    railInnerWidthPt,
    mainWidthPt,
    railGapPt,
    railLabelPt,
    railMaxBudgetPt,
    mainMaxBudgetPt,
    contColCount,
    contColWidthPt,
    continuationCharsPerLine,
    contEventDescCharsPerLine,
    maxChapterRosterRows,
  };

  // Precompile O(1) given-name token lookup + linear-time Aho-Corasick matcher for narrative place cross-references
  const givenNameTokenSet = new Set<string>();
  for (const sp of scopedPeople) {
    for (const tok of sp.given_name.toLowerCase().split(/\s+/)) {
      if (tok) givenNameTokenSet.add(tok);
    }
  }
  const searchablePlaceIdsByLowerName = new Map<string, string[]>();
  const placeSurfaces: string[] = [];
  for (const pl of gazetteerPlaces) {
    if (pl.name.length < 5) continue;
    const low = pl.name.toLowerCase();
    if (givenNameTokenSet.has(low)) continue;
    const existingIds = searchablePlaceIdsByLowerName.get(low);
    if (existingIds) {
      existingIds.push(pl.id);
    } else {
      searchablePlaceIdsByLowerName.set(low, [pl.id]);
      placeSurfaces.push(pl.name);
    }
  }
  const placeMentionMatcher = createMentionMatcher(placeSurfaces, { rejectQuotedNicknames: false });

  // Map place photos for Gazetteer thumbnails via linked event places
  const eventById = new Map(scopedEvents.map((ev) => [ev.id, ev]));
  const placeMediaByPlaceId = new Map<string, MediaItem>();
  for (const m of scopedMedia) {
    const linkedPlaceId = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    if (
      linkedPlaceId &&
      m.kind === 'milestone' &&
      isAllowedImageUri(m.file) &&
      !/portrait|tomb|burial/i.test(m.caption) &&
      !placeMediaByPlaceId.has(linkedPlaceId)
    ) {
      placeMediaByPlaceId.set(linkedPlaceId, m);
    }
  }

  return {
    opts,
    siteConfig: params.siteConfig,
    edition,
    trimPreset,
    binding,
    paperStock,
    proofMarks,
    generatedAt,
    editionYear,
    humanCompiledDate,
    referenceYear,
    brand,
    archive,
    entities,
    isAllowedImageUri,
    imageAudits,
    warnings,
    getFormattedSource,
    registerSource,
    citedSourcesOrdered,
    hasHomonym,
    getCleanDisplayName,
    getLifespan,
    getTypographizedPlaceFullName,
    getStubFormattedPlaceName,
    getPersonIndexName,
    collectPlaceHierarchyIds,
    getEventPlaceDisplay,
    kinship,
    chapters,
    safeFullPersonById,
    safeFullParentsOf,
    safeFullChildrenOf,
    generationalModel,
    timelineSvg,
    pedigreeChartsSet,
    pedigreePlates,
    totalGenerations,
    migrationPlate,
    gazetteerPlaces,
    validSourceCount,
    indexPageMap,
    recordIndexTerm,
    pages,
    pushPage,
    ensureNextIsRecto,
    beginMainBody,
    trimGeom,
    searchablePlaceIdsByLowerName,
    placeMentionMatcher,
    placeMediaByPlaceId,
    dossierBodyPageByPersonId: new Map<string, number>(),
    dossierPageIndicesByPersonId: new Map<string, number>(),
    placeBodyPagesMap: new Map<string, Set<number>>(),
    chapterSummaries: [],
    allDossierDisplayedMediaIds: new Set<string>(),
    globalDossierNum: 0,
    globalPlateNum: 0,
  };
}
