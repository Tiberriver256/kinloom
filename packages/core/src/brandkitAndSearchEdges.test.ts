import { describe, expect, it } from 'vitest';
import {
  buildWebManifest,
  extractReadingExcerpt,
  formatBookOgFormatLabel,
  formatDeceasedLifespan,
  formatEvidenceTabLabel,
  isOgPersonRedacted,
  KINLOOM_BRAND_PALETTE,
  renderBrandkitHeadTags,
  renderFaviconSvg,
  renderIconSvg,
  renderOgCardSvg,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
} from './brandkit.js';
import { buildExcerpt, searchArchive } from './domain/archiveSearch.js';
import { parseKinloomConfig } from './schemas/config.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  Person,
  Place,
  RawPerson,
  ReadingsBundle,
} from './schemas/entities.js';

function makeSiteConfig(overrides?: {
  brand?: Record<string, unknown>;
  site?: Record<string, unknown>;
  branches?: Array<{ id: string; label: string; description?: string }>;
  migrationEras?: Array<{
    id: string;
    label: string;
    startYear: number;
    endYear: number;
    description?: string;
  }>;
}) {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Jones Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'JONES_SYNTHETIC',
      description: 'Synthetic test archive for Sidney Jones and family.',
      footerCredit: 'Curated by steward@example.org',
      ...(overrides?.site ?? {}),
    },
    brand: overrides?.brand,
    branches: overrides?.branches ?? [
      { id: 'north', label: 'Northern', description: 'Northern line' },
      { id: 'south', label: 'Southern Branch', description: 'Southern line' },
    ],
    migrationEras: overrides?.migrationEras,
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

function makeRawPerson(overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1855',
    death_edtf: '1922',
    portrait_url: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'pl_west',
    slug: 'westbrook-ohio',
    name: 'Westbrook',
    full_name: 'Westbrook, Ohio',
    place_type: 'town',
    parent_id: null,
    lat: 40.12,
    lng: -82.45,
    ...overrides,
  };
}

function makeCompiledPerson(overrides: Partial<Person> = {}): Person {
  return {
    ...makeRawPerson(),
    birth_year: 1855,
    death_year: 1922,
    event_count: 1,
    primary_place_id: 'pl_west',
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ArchiveEvent> = {}): ArchiveEvent {
  return {
    id: 'ev_1',
    title: 'Homestead Deed',
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: '1882',
    display_date: '1882',
    year: 1882,
    time_min: 1882,
    time_max: 1882,
    place_id: 'pl_west',
    summary: 'Sidney Jones recorded a parcel deed near Westbrook creek.',
    severity_rank: 3,
    participants: [{ person_id: 'per_sidney', role: 'principal' }],
    sources: [],
    ...overrides,
  };
}

function makeBundle(overrides: Partial<ArchiveBundle> = {}): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-01T00:00:00.000Z',
      counts: {
        people: 0,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people: [],
    events: [],
    residence_spans: [],
    places: [],
    place_ancestors: {},
    kinship: [],
    sources: [],
    ...overrides,
  };
}

describe('brandkit sanitization, formatting, and allowance helpers', () => {
  it('sanitizes book OG formats, labels, and volume bounds', () => {
    expect(sanitizeOgBookFormat(undefined)).toBeUndefined();
    expect(sanitizeOgBookFormat(null)).toBeUndefined();
    expect(sanitizeOgBookFormat('   ')).toBeUndefined();
    expect(sanitizeOgBookFormat('mobi')).toBeUndefined();
    expect(sanitizeOgBookFormat('  PORTRAIT-PDF ')).toBe('portrait-pdf');
    expect(sanitizeOgBookFormat('Landscape-Pdf')).toBe('landscape-pdf');
    expect(sanitizeOgBookFormat('epub')).toBe('epub');

    expect(formatBookOgFormatLabel('portrait-pdf')).toBe('Portrait Print PDF');
    expect(formatBookOgFormatLabel('landscape-pdf')).toBe('Landscape Monograph PDF');
    expect(formatBookOgFormatLabel('epub')).toBe('Kindle / E-Reader (EPUB)');
    expect(formatBookOgFormatLabel('invalid')).toBeNull();
    expect(formatBookOgFormatLabel(null)).toBeNull();

    expect(sanitizeOgBookVolume(undefined)).toBeUndefined();
    expect(sanitizeOgBookVolume(null)).toBeUndefined();
    expect(sanitizeOgBookVolume('')).toBeUndefined();
    expect(sanitizeOgBookVolume('abc')).toBeUndefined();
    expect(sanitizeOgBookVolume('-2')).toBeUndefined();
    expect(sanitizeOgBookVolume('12345')).toBeUndefined();
    expect(sanitizeOgBookVolume(0)).toBeUndefined();
    expect(sanitizeOgBookVolume(1.5)).toBeUndefined();
    expect(sanitizeOgBookVolume(1000)).toBeUndefined();
    expect(sanitizeOgBookVolume(' 3 ')).toBe(3);
    expect(sanitizeOgBookVolume(2, 2)).toBe(2);
    expect(sanitizeOgBookVolume(3, 2)).toBeUndefined();
    // Invalid or non-positive maxVolume falls back to MAX_OG_BOOK_VOLUME (999)
    expect(sanitizeOgBookVolume(12, 0)).toBe(12);
    expect(sanitizeOgBookVolume(12, 2.5)).toBe(12);
    expect(sanitizeOgBookVolume(999, 5000)).toBe(999);
    expect(sanitizeOgBookVolume(1000, 5000)).toBeUndefined();
  });

  it('extracts reading excerpts across empty, short, word-boundary, and hard-cut inputs', () => {
    expect(extractReadingExcerpt(null)).toBe('');
    expect(extractReadingExcerpt(undefined)).toBe('');
    expect(extractReadingExcerpt('   \n\t  ')).toBe('');
    expect(extractReadingExcerpt('Short   archival   note.')).toBe('Short archival note.');

    const spaced = 'Ledger entry from Westbrook township recording timber sales, —';
    const cutSpaced = extractReadingExcerpt(spaced, 36);
    expect(cutSpaced.endsWith('…')).toBe(true);
    expect(cutSpaced).not.toContain(',…');
    expect(cutSpaced.length).toBeLessThanOrEqual(36);

    const noLateSpace = `Start ${'X'.repeat(80)}`;
    const hardCut = extractReadingExcerpt(noLateSpace, 30);
    expect(hardCut.endsWith('…')).toBe(true);
    expect(hardCut.length).toBe(30);
  });

  it('formats deceased lifespans and evaluates OG person redaction fail-closed', () => {
    expect(formatDeceasedLifespan({ birth_edtf: '1850', death_edtf: '1920' })).toBe('1850–1920');
    expect(formatDeceasedLifespan({ birth_edtf: '1850', death_edtf: '' })).toBe('b. 1850');
    expect(formatDeceasedLifespan({ birth_edtf: '', death_edtf: '1920' })).toBe('d. 1920');
    expect(formatDeceasedLifespan({ birth_edtf: '', death_edtf: '' })).toBe('Historical Record');

    expect(
      isOgPersonRedacted({ is_living: true, full_name: '   ', birth_edtf: '1840', death_edtf: '1910' })
    ).toBe(true);
    expect(
      isOgPersonRedacted({ is_living: false, full_name: 'Living', birth_edtf: '1840', death_edtf: '1910' })
    ).toBe(true);
    // Missing referenceYear fails closed to 0 for undated living-ambiguous record
    expect(
      isOgPersonRedacted({ is_living: false, full_name: 'Sidney Jones', birth_edtf: '', death_edtf: '' })
    ).toBe(true);
    // Explicitly deceased record with death date is allowed
    expect(
      isOgPersonRedacted(
        { is_living: false, full_name: 'Sidney Jones', birth_edtf: '1855', death_edtf: '1922' },
        { livingCutoffYears: 101 },
        2026
      )
    ).toBe(false);
    // Born within cutoff window without death date is redacted
    expect(
      isOgPersonRedacted(
        { is_living: false, full_name: 'Alex Garcia', birth_edtf: '1990', death_edtf: '' },
        { livingCutoffYears: 101 },
        2026
      )
    ).toBe(true);
  });

  it('formats evidence tabs and allowlists branch and era options with fallbacks', () => {
    expect(formatEvidenceTabLabel(undefined)).toBeNull();
    expect(formatEvidenceTabLabel('   ')).toBeNull();
    expect(formatEvidenceTabLabel('unknown')).toBeNull();
    expect(formatEvidenceTabLabel(' SOURCES ')).toBe('Sources');
    expect(formatEvidenceTabLabel('conflicts')).toBe('Discrepancies');
    expect(formatEvidenceTabLabel('citations')).toBe('Citations');
    expect(formatEvidenceTabLabel('uncited')).toBe('Needs Citation');
    expect(formatEvidenceTabLabel('media')).toBe('Media & Scans');

    const branches = {
      branches: [
        {
          id: 'east',
          label: 'Eastern',
          description: 'East line',
          surnames: [],
          lineageGroups: [],
          supportsDirectMode: false,
        },
        {
          id: 'blank',
          label: '   ',
          description: 'Blank label fallback',
          surnames: [],
          lineageGroups: [],
          supportsDirectMode: false,
        },
      ],
    };
    expect(resolveAllowedOgBranch('', branches)).toBeNull();
    expect(resolveAllowedOgBranch('missing', branches)).toBeNull();
    expect(resolveAllowedOgBranch(' EAST ', branches)).toEqual({ id: 'east', label: 'Eastern' });
    expect(resolveAllowedOgBranch('blank', branches)).toEqual({ id: 'blank', label: 'blank' });

    expect(resolveAllowedOgEra('', { migrationEras: [] })).toBeNull();
    expect(resolveAllowedOgEra('not-an-era', { migrationEras: [] })).toBeNull();
    // Empty migrationEras falls back to DEFAULT_MIGRATION_ERAS
    expect(resolveAllowedOgEra('western', { migrationEras: [] })).not.toBeNull();
    expect(
      resolveAllowedOgEra('custom', {
        migrationEras: [
          { id: 'custom', label: '   ', startYear: 1900, endYear: 1950, description: 'Custom' },
        ],
      })
    ).toEqual({ id: 'custom', label: 'custom' });
  });
});

describe('brandkit spec, manifest, head tags, and SVG edges', () => {
  it('resolves overrides, shortName truncation, footer credit toggling, and invalid hex/URL fallbacks', () => {
    const config = makeSiteConfig({
      site: {
        title: 'Superlongarchiveidentifierwithoutanyspaces',
        canonicalUrl: undefined,
      },
      brand: {
        showFooterCredit: true,
        accent: '#000000',
        themeColorLight: '#FAF7F0',
        themeColorDark: '#121314',
        ogImage: '/custom-og.png',
        ogImageAlt: 'Custom Alt',
      },
    });
    const noFamilySpec = resolveBrandSpec({
      ...config,
      site: { ...config.site, familyName: '' },
    });
    expect(noFamilySpec.subtitle).toBe('Archival Family History Explorer');
    const spec = resolveBrandSpec(config);
    expect(spec.shortName).toBe('Superlongarchive');
    expect(spec.footerCredit).toBe('Curated by steward@example.org');
    expect(spec.themeColorLight).toBe('#FAF7F0');
    expect(spec.themeColorDark).toBe('#121314');
    expect(spec.ogImagePath).toBe('/custom-og.png');
    expect(spec.ogImageAlt).toBe('Custom Alt');
    expect(spec.canonicalUrl).toBeNull();

    const trailingAmp = resolveBrandSpec(config, {
      title: 'Jones & Partners Archive',
      footerCredit: '   ',
      accent: 'bad-hex',
      surface: 'navy',
      canonicalUrl: 'ftp://archive.example.com/path',
      siteName: 'Jones Site',
      description: 'Override desc',
      metadataLine: '1850–1950',
    });
    expect(trailingAmp.shortName).toBe('Jones & Partners');
    expect(trailingAmp.footerCredit).toBeNull();
    expect(trailingAmp.accent).toBe(KINLOOM_BRAND_PALETTE.ochre);
    expect(trailingAmp.surface).toBe('navy');
    expect(trailingAmp.canonicalUrl).toBeNull();
    expect(trailingAmp.siteName).toBe('Jones Site');
    expect(trailingAmp.description).toBe('Override desc');
    expect(trailingAmp.metadataLine).toBe('1850–1950');

    const navyManifest = buildWebManifest(config, { surface: 'navy' });
    expect(navyManifest.background_color).toBe('#121314');
    expect(navyManifest.theme_color).toBe('#121314');

    const customHead = renderBrandkitHeadTags(config, {
      canonicalUrl: 'https://archive.example.com',
      ogImagePath: '/custom-og.png',
    });
    expect(customHead).toContain('content="https://archive.example.com/custom-og.png"');

    const customFav = renderFaviconSvg({
      customMarkInnerSvg: '<circle cx="12" cy="12" r="4"/>',
      label: '',
    });
    expect(customFav).toContain('aria-label="Kinloom icon"');
    expect(customFav).toContain('<circle cx="12" cy="12" r="4"/>');

    const customIcon = renderIconSvg({
      size: 64,
      variant: 'any',
      customMarkInnerSvg: '<rect width="10" height="10"/>',
    });
    expect(customIcon).toContain('<rect width="10" height="10"/>');

    const customOg = renderOgCardSvg({
      title: 'Sidney Jones',
      subtitle: '1855–1922',
      accent: 'not-hex',
      vignetteDataUri: 'data:image/png;base64,AA==',
      vignetteAlign: 'top',
    });
    expect(customOg).toContain('preserveAspectRatio="xMidYMin slice"');
  });
});

describe('resolveRouteOgMetadata uncovered branches', () => {
  const dynamicConfig = makeSiteConfig({ brand: { dynamicOg: true } });
  const staticConfig = makeSiteConfig({ brand: { dynamicOg: false } });
  const deceased = makeRawPerson();
  const living = makeRawPerson({
    id: 'per_alex',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    is_living: true,
    birth_edtf: '1991',
    death_edtf: '',
  });
  const place = makePlace();

  it('handles implicit route resolution and all media kinds with callouts and redaction', () => {
    expect(resolveRouteOgMetadata({ siteConfig: dynamicConfig }).imagePath).toBe('/og/site.png');
    expect(
      resolveRouteOgMetadata({
        siteConfig: dynamicConfig,
        route: 'media',
      }).redacted
    ).toBe(false);
    expect(
      resolveRouteOgMetadata({
        siteConfig: dynamicConfig,
        mediaRedacted: true,
        media: { id: 'm1', kind: 'portrait', caption: 'Hidden Portrait' },
      })
    ).toEqual(
      expect.objectContaining({
        redacted: true,
        imagePath: '/og/site.png',
      })
    );

    const expectedLabels = [
      ['portrait', 'Archival Portrait'],
      ['family_photo', 'Family Photograph'],
      ['record_scan', 'Archival Record Scan'],
      ['headstone', 'Headstone Photograph'],
      ['document_scan', 'Document Scan'],
      ['milestone', 'Milestone Photograph'],
      ['video_story', 'Video Recording'],
      ['audio_oral_history', 'Oral History Recording'],
      ['recipe_photo', 'Recipe Card Photograph'],
    ] as const;

    for (const [kind, label] of expectedLabels) {
      const meta = resolveRouteOgMetadata({
        siteConfig: dynamicConfig,
        media: { id: `med_${kind}`, kind, caption: '   ' },
      });
      expect(meta.title).toBe(`${label} | Jones Family Archive`);
      expect(meta.imagePath).toBe(`/og/media/med_${kind}.png`);
      expect(meta.ogType).toBe('article');
    }

    const withCalloutLabel = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      media: {
        id: 'med_call',
        kind: 'document_scan',
        caption: 'Deed Scan',
        dateEdtf: '1882',
        calloutKey: 'c1',
        calloutLabel: 'Signature',
      },
    });
    expect(withCalloutLabel.title).toBe('Signature — Deed Scan | Jones Family Archive');
    expect(withCalloutLabel.description).toContain('Highlighted excerpt "Signature" in Deed Scan (1882)');
    expect(withCalloutLabel.imagePath).toBe('/og/media/med_call.png?callout=c1');

    const withCalloutNote = resolveRouteOgMetadata({
      siteConfig: staticConfig,
      media: {
        id: 'med_note',
        kind: 'document_scan',
        caption: 'Deed Scan',
        calloutNote: 'Witnessed by Zhang Wei.',
      },
    });
    expect(withCalloutNote.description).toBe('Witnessed by Zhang Wei. — Deed Scan in Jones Family Archive.');
    expect(withCalloutNote.imagePath).toBe('/og-default.png');

    const dateOnlyMedia = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      media: { id: 'med_date', kind: 'portrait', caption: 'Sidney Studio', dateEdtf: '1890' },
    });
    expect(dateOnlyMedia.description).toBe('Sidney Studio (1890) in Jones Family Archive.');
  });

  it('covers tree, map, and kinship edge cases including singular counts and blank names', () => {
    const blankNameDeceased = makeRawPerson({ full_name: '   ' });
    const treeBlank = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'tree', branch: 'south' },
      focusPerson: blankNameDeceased,
    });
    expect(treeBlank.title).toBe('Historical Person — Family Tree | Jones Family Archive');
    expect(treeBlank.imagePath).toBe('/og/tree.png?focus=sidney-jones&branch=south');

    const treeBranchSuffix = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'tree', branch: 'south' },
    });
    expect(treeBranchSuffix.title).toBe('Southern Branch — Family Tree | Jones Family Archive');

    const treeBranchNoSuffix = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'tree', branch: 'north' },
    });
    expect(treeBranchNoSuffix.title).toBe('Northern Branch — Family Tree | Jones Family Archive');

    const treeRedactedBranch = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'tree', branch: 'north' },
      focusPerson: living,
    });
    expect(treeRedactedBranch.redacted).toBe(true);
    expect(treeRedactedBranch.imagePath).toBe('/og/tree.png?branch=north');

    const mapBlankPerson = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'map' },
      person: blankNameDeceased,
    });
    expect(mapBlankPerson.title).toBe('Historical Person — Migration Map | Jones Family Archive');

    const mapBlankPlace = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'map' },
      place: makePlace({ full_name: '   ', name: '   ' }),
    });
    expect(mapBlankPlace.title).toBe('Historical Place — Migration Map | Jones Family Archive');

    const mapYearOnly = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'map', year: '1890' },
    });
    expect(mapYearOnly.title).toBe('Migration Map (1890) | Jones Family Archive');
    expect(mapYearOnly.imagePath).toBe('/og/map.png?year=1890');

    const kinshipSingular = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'kinship' },
      fromPerson: blankNameDeceased,
      toPerson: makeRawPerson({ id: 'per_zhang', slug: 'zhang-wei', full_name: 'Zhang Wei' }),
      kinship: {
        connected: true,
        headline: 'Sidney Jones is the Parent of Zhang Wei',
        stepCount: 1,
        overlapYears: { start: 1890, end: 1891, durationYears: 1 },
      },
    });
    expect(kinshipSingular.description).toContain('1 step');
    expect(kinshipSingular.description).toContain('1 yr lifespan overlap (1890–1891)');

    const kinshipNoHeadline = resolveRouteOgMetadata({
      siteConfig: staticConfig,
      route: { kind: 'kinship' },
      fromPerson: deceased,
      toPerson: makeRawPerson({ id: 'per_zhang', slug: 'zhang-wei', full_name: 'Zhang Wei' }),
      kinship: {
        connected: true,
        headline: '   ',
        stepCount: 0,
      },
    });
    expect(kinshipNoHeadline.title).toBe('Sidney Jones & Zhang Wei — Kinship | Jones Family Archive');
    expect(kinshipNoHeadline.description).toContain('Explore the family relationship');

    const kinshipUnconnectedOverlap = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'kinship' },
      fromPerson: deceased,
      toPerson: makeRawPerson({ id: 'per_taylor', slug: 'taylor-brown', full_name: 'Taylor Brown' }),
      kinship: {
        connected: false,
        stepCount: 0,
        overlapYears: { start: 1880, end: 1885, durationYears: 5 },
      },
    });
    expect(kinshipUnconnectedOverlap.description).toContain('No documented kinship path');
    expect(kinshipUnconnectedOverlap.description).toContain('5 yrs lifespan overlap (1880–1885)');

    const kinshipZeroSteps = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'kinship' },
      fromPerson: deceased,
      toPerson: makeRawPerson({ id: 'per_morgan', slug: 'morgan-lee', full_name: 'Morgan Lee' }),
      kinship: {
        connected: true,
        headline: 'Self Match',
        stepCount: 0,
      },
    });
    expect(kinshipZeroSteps.description).toBe('No lifespan overlap in Jones Family Archive.');
  });

  it('covers books, evidence reading documents, story, recipe, place, and person edge branches', () => {
    const bookFormatOnly = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books', format: 'portrait-pdf' },
      book: {
        edition: 'public',
        totalPeople: 1,
        totalVolumes: 1,
        formats: [{ format: 'portrait-pdf', label: 'Portrait Print PDF', totalVolumes: 1, pageCount: 80 }],
      },
    });
    expect(bookFormatOnly.title).toBe('Portrait Print PDF — Family Book | Jones Family Archive');
    expect(bookFormatOnly.description).toContain('(1 volume, 80 pages, 1 ancestor)');

    const bookFormatNoBook = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books', format: 'landscape-pdf' },
    });
    expect(bookFormatNoBook.description).toBe(
      'Read or download the Landscape Monograph PDF edition of Jones Family Archive.'
    );

    const bookVolumeOnly = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books', volume: 2 },
      book: {
        edition: 'public',
        totalPeople: 12,
        totalVolumes: 3,
        selectedVolumePageCount: 95,
      },
    });
    expect(bookVolumeOnly.title).toBe('Volume 2 — Family Book | Jones Family Archive');
    expect(bookVolumeOnly.description).toContain('(95 pages, 12 ancestors)');

    const bookVolumeNoBook = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books', volume: 1 },
    });
    expect(bookVolumeNoBook.description).toBe(
      'Read or download Volume 1 of the Jones Family Archive Family Book.'
    );

    const bookMinimalFormatAndVol = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books', format: 'epub', volume: 1 },
      book: {
        edition: 'public',
        totalPeople: 0,
        totalVolumes: 1,
      },
    });
    expect(bookMinimalFormatAndVol.description).toBe(
      'Read or download Volume 1 in Kindle / E-Reader (EPUB) from the Jones Family Archive Family Book.'
    );

    const bookSummaryNoFormats = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'books' },
      book: {
        edition: 'public',
        totalPeople: 1,
        totalVolumes: 1,
      },
    });
    expect(bookSummaryNoFormats.description).toBe(
      'Read or download the Jones Family Archive Family Book (1 volume, 1 ancestor).'
    );

    const evidenceMedia = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'evidence', tab: 'sources' },
      media: { id: 'ev_med', kind: 'record_scan', caption: 'Tax Roll' },
    });
    expect(evidenceMedia.imagePath).toBe('/og/media/ev_med.png');

    const evidenceDocWithPageInTitle = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'evidence', page: 4 },
      readingDocument: {
        sourceId: 'src_1',
        title: 'Ledger Page 4',
        pageLabel: 'Page 4',
        author: 'County Clerk',
        provenance: 'Westbrook Records',
      },
    });
    expect(evidenceDocWithPageInTitle.title).toBe('Ledger Page 4 | Jones Family Archive');
    expect(evidenceDocWithPageInTitle.description).toBe(
      'County Clerk · Westbrook Records — Jones Family Archive.'
    );
    expect(evidenceDocWithPageInTitle.imagePath).toBe('/og/evidence.png?read=src_1&page=4');

    const evidenceDocDefaults = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'evidence' },
      readingDocument: {
        sourceId: 'src_2',
        title: '   ',
        pageLabel: 'Folio 2',
        page: 2,
        excerpt: 'Short folio excerpt.',
      },
    });
    expect(evidenceDocDefaults.title).toBe('Original Source — Folio 2 | Jones Family Archive');
    expect(evidenceDocDefaults.description).toBe('Short folio excerpt.');
    expect(evidenceDocDefaults.imagePath).toBe('/og/evidence.png?read=src_2&page=2');

    const evidenceDocNoMeta = resolveRouteOgMetadata({
      siteConfig: staticConfig,
      route: { kind: 'evidence' },
      readingDocument: {
        sourceId: 'src_3',
        title: 'Deed Register',
        page: 0,
      },
    });
    expect(evidenceDocNoMeta.description).toBe(
      'Original source manuscript and transcript in Jones Family Archive.'
    );
    expect(evidenceDocNoMeta.imagePath).toBe('/og-default.png');

    const evidenceInvalidTab = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'evidence', tab: 'bogus' },
    });
    expect(evidenceInvalidTab.imagePath).toBe('/og/evidence.png');
    expect(evidenceInvalidTab.redacted).toBe(false);

    const evidenceMediaRedacted = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'evidence', tab: 'bogus' },
      mediaRedacted: true,
    });
    expect(evidenceMediaRedacted.imagePath).toBe('/og/site.png');
    expect(evidenceMediaRedacted.redacted).toBe(true);

    const storyBlank = resolveRouteOgMetadata({
      siteConfig: staticConfig,
      route: { kind: 'story', slug: 'west-road' },
      story: { slug: 'west-road', title: '   ', summary: '   ' },
      person: living,
    });
    expect(storyBlank.redacted).toBe(true);

    const storyFallback = resolveRouteOgMetadata({
      siteConfig: staticConfig,
      route: { kind: 'story', slug: 'west-road' },
      story: { slug: 'west-road', title: '   ', summary: '   ' },
    });
    expect(storyFallback.title).toBe('Family Story | Jones Family Archive');
    expect(storyFallback.description).toBe('Family Story in Jones Family Archive.');

    const recipeMedia = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'recipe', slug: 'oat-bread' },
      recipe: { slug: 'oat-bread', title: 'Oat Bread' },
      media: { id: 'med_rec', kind: 'recipe_photo', caption: 'Oat Bread Card' },
    });
    expect(recipeMedia.imagePath).toBe('/og/media/med_rec.png');

    const recipeBlankTitle = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'recipe', slug: 'oat-bread' },
      recipe: { slug: 'oat-bread', title: '   ' },
    });
    expect(recipeBlankTitle.title).toBe('Family Recipe | Jones Family Archive');
    expect(recipeBlankTitle.redacted).toBe(false);

    const recipeLivingPerson = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'recipe', slug: 'tea' },
      recipe: { slug: 'tea', title: 'Mint Tea', attributedPerson: living },
    });
    expect(recipeLivingPerson.redacted).toBe(true);

    const placeFallback = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'place', id: place.id },
      place: makePlace({ full_name: '   ', name: '   ', summary: '   ' }),
    });
    expect(placeFallback.title).toBe('Historical Place | Jones Family Archive');
    expect(placeFallback.description).toBe('Historical Place in Jones Family Archive.');

    const personMedia = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'person', id: deceased.id },
      person: deceased,
      media: { id: 'med_p', kind: 'portrait', caption: 'Portrait of Sidney Jones' },
    });
    expect(personMedia.imagePath).toBe('/og/media/med_p.png');

    const personBlank = resolveRouteOgMetadata({
      siteConfig: dynamicConfig,
      route: { kind: 'person', id: deceased.id },
      person: makeRawPerson({ full_name: '   ' }),
    });
    expect(personBlank.title).toBe('Historical Person (1855–1922) | Jones Family Archive');
    expect(personBlank.redacted).toBe(false);
  });
});

describe('archiveSearch edge, ranking, conflict, and redaction branches', () => {
  it('handles excerpt boundary conditions for word boundaries and missing spaces', () => {
    expect(buildExcerpt('Short text', 'short', 20)).toBe('Short text');
    expect(buildExcerpt('Alpha beta gamma delta epsilon', '', 1)).toBe('A…');
    expect(buildExcerpt('Alpha beta gamma delta', 'missing', 7)).toBe('Alpha beta…');
    expect(buildExcerpt('Superlongtokenwithoutanyspacesanywherehere', '', 6)).toBe('Superlongto…');

    const wordAligned = 'One two three four TARGET five six seven eight';
    const ex = buildExcerpt(wordAligned, 'target', 10);
    expect(ex.startsWith('…')).toBe(true);
    expect(ex.endsWith('…')).toBe(true);
    expect(ex).toContain('TARGET');

    // No space inside left window before match and no space inside right window after match
    const tight = `${'A'.repeat(20)}MATCH${'B'.repeat(20)}`;
    const exTight = buildExcerpt(tight, 'match', 10);
    expect(exTight).toContain('MATCH');
    expect(exTight.startsWith('…')).toBe(true);
    expect(exTight.endsWith('…')).toBe(true);

    // Match right at start has no leading ellipsis; match at end has no trailing ellipsis
    expect(buildExcerpt('TARGET followed by lots of archive text here', 'target', 8).startsWith('…')).toBe(
      false
    );
    expect(buildExcerpt('Lots of archive text ending right at TARGET', 'target', 8).endsWith('…')).toBe(
      false
    );
  });

  it('excludes Living placeholders, supports alt_names, missing years, and external placesById entries', () => {
    const west = makePlace({ id: 'pl_west', name: 'Westbrook', full_name: 'Westbrook, Ohio', lng: -82.45 });
    const east = makePlace({
      id: 'pl_east',
      slug: 'harbor-east',
      name: 'Harbor',
      full_name: 'Harbor, Kent',
      lat: 51.12,
      lng: 1.31,
    });
    const extraPlace = makePlace({
      id: 'pl_extra',
      slug: 'external-map-only',
      name: 'Cedar',
      full_name: 'Cedar Township',
      lng: 0,
    });

    const sidney = makeCompiledPerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      alt_names: ['Sid J.'],
      birth_year: null,
      death_year: null,
      is_living: false,
      primary_place_id: 'pl_extra',
    });
    const livingNamed = makeCompiledPerson({
      id: 'per_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      birth_year: 1991,
      death_year: null,
      is_living: true,
      primary_place_id: null,
    });
    const livingPlaceholder = makeCompiledPerson({
      id: 'per_hidden',
      slug: 'living-hidden',
      full_name: 'Living',
      birth_year: null,
      death_year: null,
      is_living: true,
      primary_place_id: null,
    });
    const middleMatch = makeCompiledPerson({
      id: 'per_morgan',
      slug: 'morgan-lee',
      full_name: 'Taylor Morgan Lee',
      birth_year: 1870,
      death_year: 1940,
      primary_place_id: 'pl_missing',
    });

    const bundle = makeBundle({
      people: [sidney, livingNamed, livingPlaceholder, middleMatch],
      places: [west, east],
    });
    const placesById = new Map<string, Place>([
      [west.id, west],
      [east.id, east],
      [extraPlace.id, extraPlace],
    ]);

    expect(
      searchArchive({ query: 'Living', bundle, placesById }).some((r) => r.id === 'person:per_hidden')
    ).toBe(false);
    expect(searchArchive({ query: 'a', bundle, placesById })).toEqual([]);
    expect(searchArchive({ query: 'a b', bundle, placesById })).toEqual([]);
    expect(searchArchive({ query: 'sidney', bundle, placesById, limitPerKind: -1 })).toEqual([]);

    const altHit = searchArchive({ query: 'sid j.', bundle, placesById });
    const sidneyResult = altHit.find((r) => r.id === 'person:per_sidney');
    expect(sidneyResult?.score).toBe(70);
    expect(sidneyResult?.subtitle).toBe('?–? · Cedar Township');

    const livingRes = searchArchive({ query: 'alex garcia', bundle, placesById }).find(
      (r) => r.id === 'person:per_alex'
    );
    expect(livingRes?.score).toBe(120);
    expect(livingRes?.subtitle).toBe('1991–Living');

    const middleRes = searchArchive({ query: 'morgan', bundle, placesById }).find(
      (r) => r.id === 'person:per_morgan'
    );
    expect(middleRes?.score).toBe(92);
    expect(middleRes?.subtitle).toBe('1870–1940');

    // Place exact (110), prefix (98), and substring/type (82) buckets + E/W formatting
    const placeExact = searchArchive({ query: 'harbor', bundle, placesById }).find(
      (r) => r.id === 'place:pl_east'
    );
    expect(placeExact?.score).toBe(110);
    expect(placeExact?.subtitle).toContain('1.31°E');

    const placePrefix = searchArchive({ query: 'west', bundle, placesById }).find(
      (r) => r.id === 'place:pl_west'
    );
    expect(placePrefix?.score).toBe(98);
    expect(placePrefix?.subtitle).toContain('82.45°W');

    const placeSub = searchArchive({ query: 'ohio', bundle, placesById }).find(
      (r) => r.id === 'place:pl_west'
    );
    expect(placeSub?.score).toBe(82);
  });

  it('indexes alternate_dates, alternate_places, fact_conflicts, participant fallback, event routes, and top-K bounds', () => {
    const west = makePlace();
    const livingPlaceholder = makeCompiledPerson({
      id: 'per_hidden',
      slug: 'living-hidden',
      full_name: 'Living',
      is_living: true,
    });
    const zhang = makeCompiledPerson({
      id: 'per_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      is_living: false,
    });

    const conflictEvent = makeEvent({
      id: 'ev_conflict',
      title: 'Boundary Survey',
      scope: 'state',
      severity_rank: 50, // clamped to 10
      participants: [
        { person_id: 'per_hidden', role: 'witness' },
        { person_id: 'per_zhang', role: 'surveyor' },
      ],
      alternate_dates: [{ edtf_date: '1883', source_id: 's1', note: 'ledger discrepancy' }],
      alternate_places: [{ place_name: 'Pine Ridge', source_id: 's1', note: 'old boundary name' }],
      fact_conflicts: [{ claim: 'disputed acreage', source_id: 's1', note: 'forty vs sixty' }],
    });
    const orphanEvent = makeEvent({
      id: 'ev_orphan',
      title: 'Orphan Charter Note',
      scope: 'family',
      place_id: null,
      participants: [{ person_id: 'per_hidden', role: 'witness' }],
      severity_rank: null,
    });
    const globalEvent = makeEvent({
      id: 'ev_global',
      title: 'Global Telegraph Cable',
      scope: 'global',
      summary: 'Should not appear in archive search.',
    });
    const extraEvents = Array.from({ length: 6 }, (_, i) =>
      makeEvent({
        id: `ev_extra_${i}`,
        title: `Charter Entry ${i}`,
        summary: 'charter record entry',
        severity_rank: i,
      })
    );

    const bundle = makeBundle({
      people: [livingPlaceholder, zhang],
      places: [west],
      events: [conflictEvent, orphanEvent, globalEvent, ...extraEvents],
    });
    const placesById = new Map<string, Place>([[west.id, west]]);

    // Picks Zhang Wei after skipping Living placeholder
    const dateHit = searchArchive({ query: 'ledger discrepancy', bundle, placesById }).find(
      (r) => r.id === 'event:ev_conflict'
    );
    expect(dateHit?.score).toBe(86); // 76 + min(10, 50)
    expect(dateHit?.route).toBe('/person/zhang-wei?event=ev_conflict');

    const altPlaceHit = searchArchive({ query: 'pine ridge', bundle, placesById });
    expect(altPlaceHit.some((r) => r.id === 'event:ev_conflict')).toBe(true);

    const factHit = searchArchive({ query: 'disputed acreage', bundle, placesById });
    expect(factHit.some((r) => r.id === 'event:ev_conflict')).toBe(true);

    const orphanHit = searchArchive({ query: 'orphan charter', bundle, placesById }).find(
      (r) => r.id === 'event:ev_orphan'
    );
    expect(orphanHit?.route).toBe('/');
    expect(orphanHit?.score).toBe(94);

    expect(searchArchive({ query: 'telegraph cable', bundle, placesById })).toEqual([]);

    const cappedEvents = searchArchive({ query: 'charter', bundle, placesById, limitPerKind: 3 }).filter(
      (r) => r.kind === 'event'
    );
    expect(cappedEvents).toHaveLength(3);
    expect(cappedEvents[0]?.score).toBeGreaterThanOrEqual(cappedEvents[1]?.score ?? 0);
    expect(cappedEvents[1]?.score).toBeGreaterThanOrEqual(cappedEvents[2]?.score ?? 0);

    // Different placesById map reference triggers a fresh index build without crashing
    const clonedPlaces = new Map(placesById);
    const rebuilt = searchArchive({ query: 'charter', bundle, placesById: clonedPlaces, limitPerKind: 3 });
    expect(rebuilt.filter((r) => r.kind === 'event')).toHaveLength(3);
  });

  it('scores readings by capped non-overlapping occurrence count and applies early top-K pruning', () => {
    const bundle = makeBundle();
    const placesById = new Map<string, Place>();
    const readings: ReadingsBundle = {
      version: 1,
      event_page_map: {},
      documents: {
        src_doc: {
          source_id: 'src_doc',
          title: 'Westbrook Minutes',
          author: 'Taylor Brown',
          provenance: 'Town Vault',
          pages: [
            {
              page: 1,
              label: 'Page 1',
              file: 'p1.txt',
              text: 'Quiet entry with grain mentioned once and rye separately.',
            },
            {
              page: 2,
              label: 'Page 2',
              file: 'p2.txt',
              text: 'mill mill mill mill mill mill',
            },
            {
              page: 3,
              label: 'Page 3',
              file: 'p3.txt',
              text: 'mill mill mill mill mill',
            },
            {
              page: 4,
              label: 'Page 4',
              file: 'p4.txt',
              text: 'mill once',
            },
          ],
        },
      },
    };

    // Multi-token match across different positions yields 0 exact phrase hits -> score 74
    const zeroExact = searchArchive({
      query: 'Grain Rye',
      bundle,
      placesById,
      readings,
    });
    expect(zeroExact[0]?.score).toBe(74);
    expect(zeroExact[0]?.sourceReaderTarget?.query).toBe('Grain Rye');

    // Exact phrase saturation caps score at 94 and prunes remaining pages once limitPerKind filled at 94
    const saturated = searchArchive({
      query: '  Mill  ',
      bundle,
      placesById,
      readings,
      limitPerKind: 2,
    });
    expect(saturated).toHaveLength(2);
    expect(saturated.every((r) => r.score === 94)).toBe(true);
    expect(saturated.map((r) => r.id)).toEqual(['reading:src_doc:2', 'reading:src_doc:3']);

    // Warm readings WeakMap cache path returns identical scores
    const warm = searchArchive({
      query: 'mill',
      bundle,
      placesById,
      readings,
      limitPerKind: 3,
    });
    expect(warm.map((r) => r.score)).toEqual([94, 94, 78]);
  });

  it('covers brandkitSvg XML escaping, HSL dark-accent derivation, favicon modes, icon variants, and wide glyph wrapping', async () => {
    const {
      deriveDarkModeFaviconAccent,
      escapeXml,
      renderDarkFaviconSvg,
      renderFaviconSvg,
      renderIconSvg,
      renderLightFaviconSvg,
      renderOgCardSvg,
    } = await import('./brandkitSvg.js');

    expect(escapeXml('Plain ASCII')).toBe('Plain ASCII');
    expect(escapeXml(`&<"'>`)).toBe('&amp;&lt;&quot;&#39;&gt;');
    expect(escapeXml('A&B')).toBe('A&amp;B');

    // Already-contrasting bright accent returns unchanged; dark gray (s=0), red-dominant (g<b), green-dominant, blue-dominant trigger HSL binary search
    expect(deriveDarkModeFaviconAccent('#FFF5E0')).toBe('#FFF5E0');
    expect(deriveDarkModeFaviconAccent('#222222')).toMatch(/^#[0-9A-F]{6}$/);
    expect(deriveDarkModeFaviconAccent('#401030')).toMatch(/^#[0-9A-F]{6}$/);
    expect(deriveDarkModeFaviconAccent('#104020')).toMatch(/^#[0-9A-F]{6}$/);
    expect(deriveDarkModeFaviconAccent('#102050')).toMatch(/^#[0-9A-F]{6}$/);

    const lightFav = renderLightFaviconSvg({ label: 'Alder & Co', customMarkInnerSvg: '<circle r="4"/>' });
    expect(lightFav).toContain('aria-label="Alder &amp; Co"');
    expect(lightFav).toContain('<circle r="4"/>');
    expect(lightFav).not.toContain('prefers-color-scheme: dark');

    const darkFav = renderDarkFaviconSvg({ accent: '#7A4612', accentDark: '#E6B87A' });
    expect(darkFav).toContain('#E6B87A');
    expect(darkFav).not.toContain('prefers-color-scheme: dark');

    const adaptiveFav = renderFaviconSvg({ accent: 'invalid', accentDark: 'invalid' });
    expect(adaptiveFav).toContain('prefers-color-scheme: dark');

    expect(
      renderIconSvg({ size: 192, variant: 'any', surface: 'navy', transparentBackground: true })
    ).not.toContain('<rect');
    expect(renderIconSvg({ size: 512, variant: 'maskable', surface: 'parchment' })).toContain('<rect x="0"');
    expect(renderIconSvg({ size: 180, variant: 'apple', customMarkInnerSvg: '<path d="M0 0"/>' })).toContain(
      '<path d="M0 0"/>'
    );

    // Exercise OG text wrapping with hyphenated mega-words, surrogate pairs, CJK glyphs, accented characters, and dangling preposition rebalance
    const ogSvg = renderOgCardSvg({
      title: 'Chronicle of North-Western-Supercalifragilisticexpialidocious-Valley 漢字 🌿 Éclair',
      subtitle:
        'Superlongunhyphenatedtokenwithoutanybreaksatallforoversizedwordtruncationtesting — 1840–1920',
      kicker: 'Archive 🌿',
      footerCredit: 'archive.example.com',
      surface: 'navy',
      fanChart: { initials: 'AL' },
    });
    expect(ogSvg).toContain('<svg');
    expect(ogSvg).toContain('ARCHIVE.EXAMPLE.COM');
    expect(ogSvg).toContain('data-og-visual="fan-chart"');

    const kinshipSvg = renderOgCardSvg({
      title: 'Kinship of Two Relatives',
      subtitle: 'Generations apart',
      kinshipPortraits: [{ initials: 'AA', portraitDataUri: 'data:image/png;base64,AA==' }, { initials: '' }],
    });
    expect(kinshipSvg).toContain('kl-kinship-clip-0');
    expect(kinshipSvg).toContain('>?<');
  });
});
