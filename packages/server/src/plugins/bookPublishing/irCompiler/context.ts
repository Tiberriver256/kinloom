import {
  type ArchiveBundle,
  type ArchiveEvent,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIrDigitalArchive,
  type BookIrFrontispiece,
  type BookIrKinLink,
  type BookIrMediaItem,
  type BookLedgerV2,
  type BookNumberingMode,
  type BookSequencingStrategy,
  computeBookContentHash,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  type SourceRecord,
} from '@kinloom/core';
import {
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  cleanPersonDisplayName,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import { createBookCitationRegistry, formatEvidenceExplainedSource } from '../bookCitations.js';
import {
  type BookRecipeChapterItemInput,
  buildSafeAncestralKinshipMaps,
  buildScopedKinshipIndex,
  computeGenerationalModel,
  extractEdtfYear,
  type GenerationalModel,
  indexScopedBookEntities,
  type PreparedBookArchive,
  prepareBookArchive,
  resolveMediaPersonIds,
} from '../bookDataModel.js';
import {
  type AnchorShortestPathIndex,
  createAnchorShortestPathIndex,
  type FocalAnchorCouple,
  resolveFocalAnchorCouple,
} from '../bookLineageContext.js';
import { createMentionMatcher, type MentionMatcher } from '../bookMentionMatcher.js';
import { buildPersonIndexName } from '../bookPersonFormatting.js';
import { formatArchivalDate, formatLongProseDate, typographize } from '../bookTypography.js';
import { type NgsqSequencingResult, sequenceNgsqBook } from '../ngsqSequencer.js';
import type { BookEdition } from '../types.js';
import { resolveBookDigitalArchive, selectFrontispieceFromMediaPool } from './irHelpers.js';

export interface CompileBookIrOptions {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly dedication?: string | undefined;
  readonly edition?: BookEdition | undefined;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly acknowledgeReviewFlags?: boolean | undefined;
  readonly branchId?: string | undefined;
  readonly rootPersonId?: string | undefined;
  readonly referenceYear?: number | undefined;
  readonly generatedAtIso?: string | undefined;
  readonly imageDimensionsByFile?:
    | Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
    | undefined;
  /** Target interior page budget per print volume before auto-splitting. Default: 320. */
  readonly targetPagesPerVolume?: number | undefined;
  /** Hard ceiling before starting a new volume (single giant biographies are never truncated). Default: 400. */
  readonly maxPagesPerVolume?: number | undefined;
  /** Sequencing strategy override (`legacy-sections`, `progenitor`, or `hourglass`). */
  readonly strategy?: BookSequencingStrategy | undefined;
  /** Numbering mode override (`sequential` or `ngsq-modified-register`). */
  readonly numbering?: BookNumberingMode | undefined;
  /** Prior frozen v2 book-ledger.json for 60-year continuation builds or zero-renumber reprints. */
  readonly priorLedger?: BookLedgerV2 | undefined;
  /** When true (default when priorLedger has frozen volumes), emit a Continuation Volume instead of full reprint. */
  readonly continuationMode?: boolean | undefined;
  /** Optional old-ID -> canonical-ID alias table merged into the ledger. */
  readonly aliases?: Readonly<Record<string, string>> | undefined;
  /** Optional focal person ID override for the Volume I 2-Page Modern Family Quick Finder. */
  readonly modernQuickFinderPersonId?: string | undefined;
  /** Minimum tail pages before greedy volume packer rebalances split boundaries. */
  readonly minContinuationPages?: number | undefined;
  /** Optional fallback archive URL used when `siteConfig.site.canonicalUrl` is unset. */
  readonly archiveUrl?: string | undefined;
  /** Optional heirloom recipes to include as a "Family Kitchen" chapter in the Family Book. */
  readonly recipes?: readonly BookRecipeChapterItemInput[] | undefined;
  /** Controls whether provided heirloom recipes are compiled into the Family Kitchen chapter (default true when recipes are supplied). */
  readonly includeRecipesChapter?: boolean | undefined;
  /** Grouping mode for the Family Kitchen chapter ('course' or 'ancestor'). Default: 'course'. */
  readonly recipeGrouping?: 'course' | 'ancestor' | undefined;
  /** Optional full unredacted people list for living-person scrubbing in the Family Kitchen chapter when compiling a volume-filtered bundle. */
  readonly recipePrivacyPeople?: readonly Person[] | undefined;
}

export interface MutableIndexAccum {
  term: string;
  category: 'person' | 'place';
  principalPersonId?: string | undefined;
  livingLedgerPersonId?: string | undefined;
  principalPlaceId?: string | undefined;
  mentioningPersonIds: Set<string>;
}

export interface MarriedAliasSyncPair {
  readonly marriedTerm: string;
  readonly canonicalTerm: string;
  readonly personId: string;
}

export interface BookIrCompileContext {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly opts: CompileBookIrOptions;
  readonly edition: BookEdition;
  readonly digitalArchive: BookIrDigitalArchive | undefined;
  readonly generatedAt: string;
  readonly editionYear: string;
  readonly compiledDateLabel: string;
  readonly referenceYear: number;
  readonly prepared: PreparedBookArchive;
  readonly contentHash: string;
  readonly rawFullPeople: readonly Person[];
  readonly rawFullKinship: readonly KinshipEdge[];
  readonly redactedFullLivingIds: ReadonlySet<string>;
  readonly safeFullPersonById: ReadonlyMap<string, Person>;
  readonly safeFullParentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly safeFullChildrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly generationalModel: GenerationalModel;
  readonly totalGenerations: number;
  readonly getFormattedSource: (src: SourceRecord) => { readonly text: string; readonly html: string };
  readonly registerSource: (sourceId: string) => number | null;
  readonly citedSourcesOrdered: readonly SourceRecord[];
  readonly eventsByPersonId: ReadonlyMap<string, readonly ArchiveEvent[]>;
  readonly eventById: ReadonlyMap<string, ArchiveEvent>;
  readonly primaryMediaByPersonId: ReadonlyMap<string, readonly MediaItem[]>;
  readonly allLinkedMediaByPersonId: ReadonlyMap<string, readonly MediaItem[]>;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly mediaBySourceId: ReadonlyMap<string, readonly MediaItem[]>;
  readonly mediaIdsByFile: ReadonlyMap<string, readonly string[]>;
  readonly dedicatedNarrativesByPersonId: ReadonlyMap<string, readonly Narrative[]>;
  readonly sharedNarrativesByPersonId: ReadonlyMap<string, readonly Narrative[]>;
  readonly mentioningSubjectNarrativesByPersonId: ReadonlyMap<string, readonly Narrative[]>;
  readonly parentsOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousesOf: ReadonlyMap<string, readonly Person[]>;
  readonly spousePairs: ReadonlySet<string>;
  readonly childrenOf: ReadonlyMap<string, readonly Person[]>;
  readonly hasHomonym: (person: Person) => boolean;
  readonly getCleanDisplayName: (person: Person) => string;
  readonly getLifespan: (person: Person) => string;
  readonly getStubFormattedPlaceName: (placeId: string) => string;
  readonly getPersonIndexName: (person: Person, lifespan: string) => string;
  readonly formatMinimalRelativeLifespan: (rel: Person) => string;
  readonly getEventPlaceDisplay: (placeId: string | null | undefined) => {
    readonly rawPlaceName: string;
    readonly cleanPlName: string;
    readonly cleanPlNameLow: string;
    readonly baseCounty: string;
    readonly baseCountyLow: string;
    readonly baseCity: string;
    readonly baseCityLow: string;
  };
  readonly getGivenSurnameRowRegex: (givenFirst: string, surLow: string) => RegExp;
  readonly sequencingStrategy: BookSequencingStrategy;
  readonly numberingSystem: BookNumberingMode;
  readonly ngsqResult: NgsqSequencingResult | undefined;
  readonly buildMinimalKinLink: (
    rel: Person,
    extra?: {
      marriageDateLabel?: string | undefined;
      numeral?: string | undefined;
      isAdoptive?: boolean | undefined;
      coParentLabel?: string | undefined;
    }
  ) => BookIrKinLink;
  readonly focalAnchorCouple: FocalAnchorCouple | null;
  readonly anchorPathIndex: AnchorShortestPathIndex | undefined;
  readonly gazetteerPlaces: readonly Place[];
  readonly searchablePlaceIdsByLowerName: ReadonlyMap<string, readonly string[]>;
  readonly placeMentionMatcher: MentionMatcher | null;
  readonly searchablePersonIdsByLowerName: ReadonlyMap<string, readonly string[]>;
  readonly personMentionMatcher: MentionMatcher | null;
  readonly frontispiece: BookIrFrontispiece | undefined;
  readonly frontispieceMedia: MediaItem | undefined;
  readonly selectVolumeFrontispiece: (volumePeopleIds: ReadonlySet<string>) => BookIrFrontispiece | undefined;
  readonly allDossierDisplayedMediaIds: Set<string>;
  readonly usedSharedInlineMediaIds: Set<string>;
  readonly marriedAliasSyncPairs: MarriedAliasSyncPair[];
  readonly placeLinkedPersonIdsMap: Map<string, Set<string>>;
  readonly allPhotoPlatesBackwardCompat: BookIrMediaItem[];
  readonly rawIndexAccum: Map<string, MutableIndexAccum>;
  readonly counters: {
    globalDossierNum: number;
    globalPlateNum: number;
  };
  readonly registerBackwardCompatPhotoPlate: (med: MediaItem, fallbackTitle: string) => void;
  readonly collectPlaceHierarchyIds: (startPlaceId: string | null | undefined) => readonly string[];
  readonly recordPlacePersonLink: (startPlaceId: string | null | undefined, personId: string) => void;
  readonly recordPersonIndexMention: (
    term: string,
    mentioningPersonId: string | null,
    isPrincipal?: boolean,
    livingLedgerPersonId?: string
  ) => void;
}

export async function createBookIrCompileContext(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: CompileBookIrOptions | undefined;
}): Promise<BookIrCompileContext> {
  const opts = params.options ?? {};
  const edition: BookEdition = opts.edition ?? 'public';
  const digitalArchive = resolveBookDigitalArchive({
    canonicalUrl: params.siteConfig.site.canonicalUrl,
    archiveUrl: opts.archiveUrl,
    edition,
  });
  const generatedAt = opts.generatedAtIso ?? new Date().toISOString();
  const editionYear = generatedAt.slice(0, 4) || '2026';
  const compiledDateLabel = formatArchivalDate(generatedAt) || formatLongProseDate(generatedAt);
  const referenceYear = opts.referenceYear ?? (Number.parseInt(editionYear, 10) || 2026);

  const prepared = prepareBookArchive({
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
    useSiteTitleForFamilyNameFallback: true,
    formatDefaultTitle: (fam) => `${fam} — Archival Family History`,
    formatDefaultSubtitle: () => 'A Documented Genealogy & Biographical Chronicle',
    useRedactedPeopleForSubtitleSpan: true,
    rewriteExplorerSubtitle: true,
    excludeLivingFromScopedPeople: true,
    resolveMediaPersonIds,
  });

  const {
    redacted,
    title,
    subtitle,
    includeLiving,
    scopedAllPeople,
    scopedSortYears,
    scopedPeople,
    scopedPersonIds,
    placeById,
    sourceById,
    scopedEvents,
    scopedMedia,
    scopedNarratives,
  } = prepared;

  const rawBundlePeople = Array.isArray(params.bundle.people) ? params.bundle.people : [];

  const contentHash = await computeBookContentHash(params.bundle, {
    edition,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
    title,
    subtitle,
    dedication: opts.dedication,
  });

  // Ancestral full-archive context for generation depth & pedigree roots (strictly respecting living redaction!)
  const rawFullPeople = rawBundlePeople.length > 0 ? rawBundlePeople : redacted.people;
  const rawFullKinship = Array.isArray(params.bundle.kinship) ? params.bundle.kinship : redacted.kinship;
  const { redactedFullLivingIds, safeFullPersonById, safeFullParentsOf, safeFullChildrenOf } =
    buildSafeAncestralKinshipMaps({
      rawFullPeople,
      rawFullKinship,
      redactedPeople: redacted.people,
      includeLiving,
      preferRedactedPeopleWhenIncludingLiving: true,
      privacyConfig: params.siteConfig.privacy,
      referenceYear,
    });

  const generationalModel = computeGenerationalModel({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople: scopedAllPeople,
    scopedKinship: redacted.kinship,
  });
  const totalGenerations = Math.max(1, generationalModel.generationCount);

  // Evidence-Explained citations registry (filters out draft demo placeholders & deduplicates canonical records)
  const formattedSourceCache = new Map<string, { readonly text: string; readonly html: string }>();
  const getFormattedSource = (src: SourceRecord): { readonly text: string; readonly html: string } => {
    const cached = formattedSourceCache.get(src.id);
    if (cached) return cached;
    const computed = formatEvidenceExplainedSource(src, true);
    formattedSourceCache.set(src.id, computed);
    return computed;
  };
  const { registerSource, citedSourcesOrdered } = createBookCitationRegistry({
    sourceById,
    getFormattedSource,
  });

  // Pre-index events, media, narratives, and kinship
  const {
    eventsByPersonId,
    primaryMediaByPersonId,
    allLinkedMediaByPersonId,
    mediaById,
    mediaBySourceId,
    mediaIdsByFile,
    dedicatedNarrativesByPersonId,
    sharedNarrativesByPersonId,
    mentioningSubjectNarrativesByPersonId,
  } = indexScopedBookEntities({
    scopedEvents,
    scopedMedia,
    scopedNarratives,
    treatSinglePersonNarrativeAsDedicated: true,
    resolveMediaPersonIds,
  });

  const eventById = new Map(scopedEvents.map((ev) => [ev.id, ev]));

  // Kinship graph across scoped people
  const { parentsOf, spousesOf, spousePairs, childrenOf } = buildScopedKinshipIndex({
    kinship: redacted.kinship,
    people: scopedAllPeople,
    includeChildEdges: true,
    symmetricSpouses: true,
  });

  // Memoize per-person clean display names, lifespans, formatted place names, homonym flags, and index names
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

  const RE_STRIP_USA_PLACE = /,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i;
  const stubFormattedPlaceNameCache = new Map<string, string>();
  const getStubFormattedPlaceName = (placeId: string): string => {
    const cached = stubFormattedPlaceNameCache.get(placeId);
    if (cached !== undefined) return cached;
    const pl = placeById.get(placeId);
    const rawPl = pl?.full_name ?? pl?.name ?? '';
    const computed = rawPl
      ? restoreNordicPlaceDiacritics(typographize(rawPl.replace(RE_STRIP_USA_PLACE, '').trim()))
      : '';
    stubFormattedPlaceNameCache.set(placeId, computed);
    return computed;
  };

  // Homonym & near-homonym detection for NGSQ disambiguated personal-name indexing
  // (shared surname + primary given token, e.g. Mary/Mary Ann/Mary “Mamie”, Robert/Robert Smith/Robert Todd, “Virginia” John)
  const extractPrimaryGivenKey = (person: Person): string => {
    const cleaned = cleanPersonDisplayName(person.given_name || person.full_name)
      .replace(/“[^”]*”/g, '')
      .replace(/"[^"]*"/g, '')
      .trim();
    const firstWord = cleaned.split(/\s+/)[0] ?? cleaned;
    return person.surname
      ? `${person.surname.toLowerCase()}::${firstWord.toLowerCase()}`
      : getCleanDisplayName(person).toLowerCase();
  };
  const baseNameCounts = new Map<string, number>();
  for (const person of scopedAllPeople) {
    const key = extractPrimaryGivenKey(person);
    baseNameCounts.set(key, (baseNameCounts.get(key) ?? 0) + 1);
    if (person.sex === 'F') {
      const cleanedGiv = cleanPersonDisplayName(person.given_name || person.full_name)
        .replace(/“[^”]*”/g, '')
        .replace(/"[^"]*"/g, '')
        .trim();
      const firstWord = (cleanedGiv.split(/\s+/)[0] ?? cleanedGiv).toLowerCase();
      const seenHusSurs = new Set<string>();
      for (const sp of spousesOf.get(person.id) ?? []) {
        const hSur = (sp.surname ?? '').trim().toLowerCase();
        if (hSur && hSur !== (person.surname ?? '').trim().toLowerCase() && !seenHusSurs.has(hSur)) {
          seenHusSurs.add(hSur);
          const mKey = `${hSur}::${firstWord}`;
          baseNameCounts.set(mKey, (baseNameCounts.get(mKey) ?? 0) + 1);
        }
      }
    }
  }
  const homonymCache = new Map<string, boolean>();
  const hasHomonym = (person: Person): boolean => {
    const cached = homonymCache.get(person.id);
    if (cached !== undefined) return cached;
    const cleanFull = getCleanDisplayName(person);
    const result = /^[“"]/.test(cleanFull) || (baseNameCounts.get(extractPrimaryGivenKey(person)) ?? 0) > 1;
    homonymCache.set(person.id, result);
    return result;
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

  const EMPTY_EVENT_PLACE_DISPLAY = {
    rawPlaceName: '',
    cleanPlName: '',
    cleanPlNameLow: '',
    baseCounty: '',
    baseCountyLow: '',
    baseCity: '',
    baseCityLow: '',
  } as const;
  const eventPlaceDisplayCache = new Map<
    string,
    {
      readonly rawPlaceName: string;
      readonly cleanPlName: string;
      readonly cleanPlNameLow: string;
      readonly baseCounty: string;
      readonly baseCountyLow: string;
      readonly baseCity: string;
      readonly baseCityLow: string;
    }
  >();
  const getEventPlaceDisplay = (placeId: string | null | undefined) => {
    if (!placeId) return EMPTY_EVENT_PLACE_DISPLAY;
    const cached = eventPlaceDisplayCache.get(placeId);
    if (cached !== undefined) return cached;
    const placeObj = placeById.get(placeId);
    const rawPlaceName = placeObj?.name ?? '';
    if (!rawPlaceName) {
      eventPlaceDisplayCache.set(placeId, EMPTY_EVENT_PLACE_DISPLAY);
      return EMPTY_EVENT_PLACE_DISPLAY;
    }
    const cleanPlName = restoreNordicPlaceDiacritics(
      typographize(rawPlaceName.replace(/\s*\([^)]*\)/g, '').trim())
    );
    const baseCounty = cleanPlName.replace(/\s+County$/i, '').trim();
    const baseCity = cleanPlName.replace(/,\s*D\.C\.$/i, '').trim();
    const computed = {
      rawPlaceName,
      cleanPlName,
      cleanPlNameLow: cleanPlName.toLowerCase(),
      baseCounty,
      baseCountyLow: baseCounty.toLowerCase(),
      baseCity,
      baseCityLow: baseCity.toLowerCase(),
    };
    eventPlaceDisplayCache.set(placeId, computed);
    return computed;
  };

  const givenSurnameRowRegexCache = new Map<string, RegExp>();
  const getGivenSurnameRowRegex = (givenFirst: string, surLow: string): RegExp => {
    const key = `${givenFirst}\u0000${surLow}`;
    const cached = givenSurnameRowRegexCache.get(key);
    if (cached !== undefined) return cached;
    const escGiv = givenFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escSur = surLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escGiv}\\b(?:\\s+(?:[a-z.]+|“[^”]+”)){0,2}\\s+\\b${escSur}\\b`, 'i');
    givenSurnameRowRegexCache.set(key, re);
    return re;
  };

  const minimalRelativeLifespanCache = new Map<string, string>();
  const formatMinimalRelativeLifespan = (rel: Person): string => {
    const cached = minimalRelativeLifespanCache.get(rel.id);
    if (cached !== undefined) return cached;
    let computed: string;
    if (rel.is_living) {
      const yr =
        typeof rel.birth_year === 'number' && Number.isFinite(rel.birth_year)
          ? rel.birth_year
          : extractEdtfYear(rel.birth_edtf);
      computed = yr !== null ? `b. ${yr}` : '';
    } else {
      const raw = getLifespan(rel);
      computed = raw === 'Dates unknown' ? '' : raw.replace('Dates unknown', '');
    }
    minimalRelativeLifespanCache.set(rel.id, computed);
    return computed;
  };

  const sequencingStrategy: BookSequencingStrategy =
    opts.strategy ?? params.siteConfig.book?.strategy ?? 'legacy-sections';
  const numberingSystem: BookNumberingMode =
    opts.numbering ??
    params.siteConfig.book?.numbering ??
    (sequencingStrategy === 'legacy-sections' ? 'sequential' : 'ngsq-modified-register');
  const ngsqResult: NgsqSequencingResult | undefined =
    sequencingStrategy === 'progenitor' || sequencingStrategy === 'hourglass'
      ? sequenceNgsqBook({
          people: scopedAllPeople,
          kinship: redacted.kinship,
          events: redacted.events,
          siteConfig: params.siteConfig,
          edition,
          editionYear: referenceYear,
          strategy: sequencingStrategy,
          rootPersonId: opts.rootPersonId,
          priorLedger: opts.priorLedger,
          continuationMode: opts.continuationMode,
          aliases: opts.aliases,
          sortYears: scopedSortYears,
        })
      : undefined;

  const buildMinimalKinLink = (
    rel: Person,
    extra?: {
      marriageDateLabel?: string | undefined;
      numeral?: string | undefined;
      isAdoptive?: boolean | undefined;
      coParentLabel?: string | undefined;
    }
  ): BookIrKinLink => {
    const rLife = formatMinimalRelativeLifespan(rel);
    const regNum = ngsqResult?.registerByPersonId.get(rel.id);
    if (rel.is_living) {
      const hasInlineLivingUnit = ngsqResult?.statusByPersonId.get(rel.id) === 'living_minimal';
      return {
        personId: rel.id,
        displayName: getCleanDisplayName(rel),
        lifespan: rLife || undefined,
        marriageDateLabel: undefined,
        numeral: extra?.numeral,
        isAdoptive: extra?.isAdoptive,
        isLiving: true,
        ...(extra?.coParentLabel ? { coParentLabel: extra.coParentLabel } : {}),
        ...(regNum ? { registerNumber: regNum } : {}),
        inScope: hasInlineLivingUnit,
      };
    }
    return {
      personId: rel.id,
      displayName: getCleanDisplayName(rel),
      lifespan: rLife || undefined,
      marriageDateLabel: extra?.marriageDateLabel,
      numeral: extra?.numeral,
      isAdoptive: extra?.isAdoptive,
      ...(extra?.coParentLabel ? { coParentLabel: extra.coParentLabel } : {}),
      ...(regNum ? { registerNumber: regNum } : {}),
      inScope: scopedPersonIds.has(rel.id),
    };
  };

  const focalAnchorCouple = resolveFocalAnchorCouple({
    deceasedPeople: scopedPeople,
    parentsOf,
    childrenOf,
    spousesOf,
    siteConfig: params.siteConfig,
    rootPersonId: opts.rootPersonId,
  });
  const anchorPathIndex = createAnchorShortestPathIndex(focalAnchorCouple, parentsOf, childrenOf);

  // Gazetteer places (excluding macro 'country' records when place_type is specified)
  const gazetteerPlaces = redacted.places
    .filter((p) => (p.place_type ?? 'locality') !== 'country')
    .toSorted((a, b) => (a.full_name ?? a.name).localeCompare(b.full_name ?? b.name));

  // Precompile linear-time Aho-Corasick matcher for narrative place mentions
  const givenNameTokenSet = new Set<string>();
  for (const sp of scopedPeople) {
    for (const tok of (sp.given_name ?? '').toLowerCase().split(/\s+/)) {
      if (tok) givenNameTokenSet.add(tok);
    }
  }
  const searchablePlaceIdsByLowerName = new Map<string, string[]>();
  const placeSurfaces: string[] = [];
  const registerSearchablePlaceSurface = (surface: string, placeId: string): void => {
    const trimmed = surface.trim();
    if (trimmed.length < 4) return;
    const low = trimmed.toLowerCase();
    if (givenNameTokenSet.has(low)) return;
    const existingIds = searchablePlaceIdsByLowerName.get(low);
    if (existingIds) {
      if (!existingIds.includes(placeId)) existingIds.push(placeId);
    } else {
      searchablePlaceIdsByLowerName.set(low, [placeId]);
      placeSurfaces.push(trimmed);
    }
  };
  for (const pl of gazetteerPlaces) {
    if (!pl.name) continue;
    registerSearchablePlaceSurface(pl.name, pl.id);
    // Register natural comma-separated prose alias for parenthetical place names (e.g. "Hingham (Norfolk)" -> "Hingham, Norfolk")
    const parenMatch = /^(.+?)\s*\(([^)]+)\)$/.exec(pl.name.trim());
    if (parenMatch?.[1] && parenMatch[2]) {
      registerSearchablePlaceSurface(`${parenMatch[1].trim()}, ${parenMatch[2].trim()}`, pl.id);
    }
  }
  const placeMentionMatcher = createMentionMatcher(placeSurfaces, { rejectQuotedNicknames: true });

  // Precompile linear-time Aho-Corasick person-name matcher for page-exact narrative paragraph mentions
  const searchablePersonIdsByLowerName = new Map<string, string[]>();
  const personSurfaces: string[] = [];
  const registerSearchablePersonSurface = (surface: string, personId: string): void => {
    const norm = typographize(surface.trim());
    if (norm.length < 7 || !norm.includes(' ')) return;
    const low = norm.toLowerCase();
    const arr = searchablePersonIdsByLowerName.get(low);
    if (arr) {
      if (!arr.includes(personId)) arr.push(personId);
    } else {
      searchablePersonIdsByLowerName.set(low, [personId]);
      personSurfaces.push(norm);
    }
  };
  for (const sp of scopedPeople) {
    const cName = cleanPersonDisplayName(sp.full_name);
    registerSearchablePersonSurface(cName, sp.id);
    const strippedNick = cName.replace(/\s+“[^”]+”/g, '').trim();
    if (strippedNick !== cName) {
      registerSearchablePersonSurface(strippedNick, sp.id);
    }
  }
  const personMentionMatcher = createMentionMatcher(personSurfaces);

  const frontispiece = selectFrontispieceFromMediaPool({
    pool: scopedMedia,
    title,
    scopedPersonIds,
    imageDimensionsByFile: opts.imageDimensionsByFile,
  });
  const frontispieceMedia = frontispiece ? scopedMedia.find((m) => m.id === frontispiece.mediaId) : undefined;

  const selectVolumeFrontispiece = (volumePeopleIds: ReadonlySet<string>): BookIrFrontispiece | undefined => {
    const volMedia = scopedMedia.filter((m) => {
      const pIds = resolveMediaPersonIds(m);
      if (pIds.some((pid) => volumePeopleIds.has(pid))) return true;
      if (m.event_id) {
        const ev = eventById.get(m.event_id);
        if (ev?.participants?.some((part) => volumePeopleIds.has(part.person_id))) {
          return true;
        }
      }
      return false;
    });
    return (
      selectFrontispieceFromMediaPool({
        pool: volMedia,
        title,
        scopedPersonIds,
        imageDimensionsByFile: opts.imageDimensionsByFile,
      }) ?? frontispiece
    );
  };

  // Track displayed media, place->person links, and index mentions
  const allDossierDisplayedMediaIds = new Set<string>();
  const usedSharedInlineMediaIds = new Set<string>();
  const marriedAliasSyncPairs: MarriedAliasSyncPair[] = [];
  const placeLinkedPersonIdsMap = new Map<string, Set<string>>();
  const seenBackwardCompatPlateIds = new Set<string>();
  const allPhotoPlatesBackwardCompat: BookIrMediaItem[] = [];
  const counters = { globalDossierNum: 0, globalPlateNum: 0 };

  const registerBackwardCompatPhotoPlate = (med: MediaItem, fallbackTitle: string): void => {
    if (
      med.kind === 'portrait' ||
      med.kind === 'audio_oral_history' ||
      med.kind === 'video_story' ||
      seenBackwardCompatPlateIds.has(med.id)
    ) {
      return;
    }
    seenBackwardCompatPlateIds.add(med.id);
    const cleanedPlateCap = med.caption ? cleanArchivalCaptionText(med.caption) : undefined;
    const cleanedPlateProv = med.provenance ? cleanArchivalProvenance(med.provenance) : undefined;
    allPhotoPlatesBackwardCompat.push({
      id: med.id,
      file: med.file,
      title: cleanedPlateCap || fallbackTitle,
      caption: cleanedPlateCap,
      dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
      placeName: undefined,
      provenance: cleanedPlateProv || undefined,
      kind: med.kind,
      personIds: resolveMediaPersonIds(med),
    });
  };

  const EMPTY_STRINGS: readonly string[] = [];
  const placeHierarchyCache = new Map<string, readonly string[]>();
  const collectPlaceHierarchyIds = (startPlaceId: string | null | undefined): readonly string[] => {
    if (!startPlaceId) return EMPTY_STRINGS;
    const cached = placeHierarchyCache.get(startPlaceId);
    if (cached !== undefined) return cached;
    const ids: string[] = [];
    let curPlaceId: string | null | undefined = startPlaceId;
    const visited = new Set<string>();
    while (curPlaceId && !visited.has(curPlaceId)) {
      visited.add(curPlaceId);
      ids.push(curPlaceId);
      curPlaceId = placeById.get(curPlaceId)?.parent_id;
    }
    placeHierarchyCache.set(startPlaceId, ids);
    return ids;
  };

  const recordPlacePersonLink = (startPlaceId: string | null | undefined, personId: string): void => {
    for (const pid of collectPlaceHierarchyIds(startPlaceId)) {
      let set = placeLinkedPersonIdsMap.get(pid);
      if (!set) {
        set = new Set<string>();
        placeLinkedPersonIdsMap.set(pid, set);
      }
      set.add(personId);
    }
  };

  // Index tracking by person references (resolved dynamically to exact page numbers in Typst & EPUB)
  const rawIndexAccum = new Map<string, MutableIndexAccum>();
  const rawTermIndexAccumCache = new Map<string, MutableIndexAccum | null>();
  const recordPersonIndexMention = (
    term: string,
    mentioningPersonId: string | null,
    isPrincipal = false,
    livingLedgerPersonId?: string
  ): void => {
    let existing = rawTermIndexAccumCache.get(term);
    if (existing === undefined) {
      const cleaned = typographize(term.trim());
      if (!cleaned) {
        rawTermIndexAccumCache.set(term, null);
        return;
      }
      const key = `person::${cleaned.toLowerCase()}`;
      const found = rawIndexAccum.get(key);
      if (found) {
        existing = found;
        rawTermIndexAccumCache.set(term, found);
      } else {
        const created: MutableIndexAccum = {
          term: cleaned,
          category: 'person',
          principalPersonId: isPrincipal && mentioningPersonId ? mentioningPersonId : undefined,
          ...(livingLedgerPersonId ? { livingLedgerPersonId } : {}),
          mentioningPersonIds: new Set(mentioningPersonId ? [mentioningPersonId] : []),
        };
        rawIndexAccum.set(key, created);
        rawTermIndexAccumCache.set(term, created);
        return;
      }
    }
    if (existing === null) return;
    if (mentioningPersonId) {
      existing.mentioningPersonIds.add(mentioningPersonId);
      if (isPrincipal) {
        existing.principalPersonId = mentioningPersonId;
      }
    }
    if (livingLedgerPersonId) {
      existing.livingLedgerPersonId = livingLedgerPersonId;
    }
  };

  return {
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    opts,
    edition,
    digitalArchive,
    generatedAt,
    editionYear,
    compiledDateLabel,
    referenceYear,
    prepared,
    contentHash,
    rawFullPeople,
    rawFullKinship,
    redactedFullLivingIds,
    safeFullPersonById,
    safeFullParentsOf,
    safeFullChildrenOf,
    generationalModel,
    totalGenerations,
    getFormattedSource,
    registerSource,
    citedSourcesOrdered,
    eventsByPersonId,
    eventById,
    primaryMediaByPersonId,
    allLinkedMediaByPersonId,
    mediaById,
    mediaBySourceId,
    mediaIdsByFile,
    dedicatedNarrativesByPersonId,
    sharedNarrativesByPersonId,
    mentioningSubjectNarrativesByPersonId,
    parentsOf,
    spousesOf,
    spousePairs,
    childrenOf,
    hasHomonym,
    getCleanDisplayName,
    getLifespan,
    getStubFormattedPlaceName,
    getPersonIndexName,
    formatMinimalRelativeLifespan,
    getEventPlaceDisplay,
    getGivenSurnameRowRegex,
    sequencingStrategy,
    numberingSystem,
    ngsqResult,
    buildMinimalKinLink,
    focalAnchorCouple,
    anchorPathIndex,
    gazetteerPlaces,
    searchablePlaceIdsByLowerName,
    placeMentionMatcher,
    searchablePersonIdsByLowerName,
    personMentionMatcher,
    frontispiece,
    frontispieceMedia,
    selectVolumeFrontispiece,
    allDossierDisplayedMediaIds,
    usedSharedInlineMediaIds,
    marriedAliasSyncPairs,
    placeLinkedPersonIdsMap,
    allPhotoPlatesBackwardCompat,
    rawIndexAccum,
    counters,
    registerBackwardCompatPhotoPlate,
    collectPlaceHierarchyIds,
    recordPlacePersonLink,
    recordPersonIndexMention,
  };
}
