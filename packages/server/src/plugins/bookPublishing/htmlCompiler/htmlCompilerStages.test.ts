import type { ArchiveBundle, KinloomSiteConfig, MediaItem } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { SelectedInlineProofExhibit } from '../bookDataModel.js';
import { isRenderableImageUri } from '../bookPersonFormatting.js';
import { createHtmlBookCompileContext } from './context.js';
import { emitHtmlFrontMatter, selectFrontispieceMedia } from './frontMatter.js';
import { prepareProofExhibitText, renderInlineProofExhibitHtml } from './proofExhibits.js';

function makeSyntheticMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med-1',
    file: '/media/portrait-sidney-jones.jpg',
    kind: 'portrait',
    caption: 'Sidney Jones studio portrait, c. 1898',
    date_edtf: '1898',
    provenance: 'Jones Family Collection',
    ...overrides,
  };
}

function makeMinimalSyntheticArchive(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
} {
  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'Jones Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'Synthetic Test GEDCOM',
      canonicalUrl: 'https://archive.example.com',
      description: 'Synthetic test archive',
      footerCredit: 'Synthetic Archive Stewards',
    },
    privacy: {
      livingCutoffYears: 110,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
    lineageSections: [],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 39.96,
      centerLng: -82.99,
      zoom: 6,
      minSpanDeg: 1,
    },
    branches: [
      {
        id: 'jones-main',
        label: 'Jones Line',
        description: 'Primary synthetic test branch',
        surnames: ['Jones', 'Zhang'],
        lineageGroups: ['jones-main'],
        supportsDirectMode: true,
      },
    ],
  };

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: 2,
        living_redacted: 0,
        events: 1,
        residence_spans: 0,
        places: 1,
        sources: 1,
        media: 1,
        narratives: 1,
      },
    },
    place_ancestors: {},
    people: [
      {
        id: 'p-sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'M',
        birth_edtf: '1865-03-14',
        birth_year: 1865,
        death_edtf: '1938-11-02',
        death_year: 1938,
        is_living: false,
        lineage_group: 'jones-main',
        branch: 'jones-main',
        portrait_url: null,
        event_count: 1,
        primary_place_id: 'pl-riverdale',
      },
      {
        id: 'p-zhang',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        given_name: 'Wei',
        surname: 'Zhang',
        alt_names: [],
        sex: 'F',
        birth_edtf: '1868-07-20',
        birth_year: 1868,
        death_edtf: '1942-05-11',
        death_year: 1942,
        is_living: false,
        lineage_group: 'jones-main',
        branch: 'jones-main',
        portrait_url: null,
        event_count: 0,
        primary_place_id: 'pl-riverdale',
      },
    ],
    kinship: [
      {
        from: 'p-sidney',
        to: 'p-zhang',
        relation: 'spouse',
      },
    ],
    events: [
      {
        id: 'ev-birth-sidney',
        title: 'Birth of Sidney Jones in Riverdale, Ohio',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1865-03-14',
        time_min: 1865,
        time_max: 1865,
        display_date: '14 March 1865',
        year: 1865,
        summary: 'Birth of Sidney Jones in Riverdale, Ohio.',
        place_id: 'pl-riverdale',
        participants: [{ person_id: 'p-sidney', role: 'principal' }],
        sources: [{ source_id: 'src-vital-1', confidence: 'high' }],
      },
    ],
    places: [
      {
        id: 'pl-riverdale',
        slug: 'riverdale-ohio',
        name: 'Riverdale',
        full_name: 'Riverdale, Ohio',
        place_type: 'town',
        parent_id: null,
        lat: 39.96,
        lng: -82.99,
      },
    ],
    sources: [
      {
        id: 'src-vital-1',
        citation: 'Riverdale Municipal Birth Register, 1865, p. 14',
        source_type: 'vital_record',
      },
    ],
    media: [
      makeSyntheticMedia({
        id: 'med-sidney-portrait',
        person_id: 'p-sidney',
        person_ids: ['p-sidney'],
      }),
    ],
    narratives: [
      {
        id: 'nar-sidney',
        slug: 'early-life-sidney-jones',
        title: 'Early Life of Sidney Jones',
        subject_person_id: 'p-sidney',
        person_ids: ['p-sidney'],
        place_ids: ['pl-riverdale'],
        event_ids: ['ev-birth-sidney'],
        source_ids: ['src-vital-1'],
        body_md: 'Sidney Jones was born in Riverdale, Ohio, and worked as a municipal archivist.',
      },
    ],
    residence_spans: [],
  };

  return { bundle, siteConfig };
}

describe('htmlCompiler extracted stage modules', () => {
  it('selectFrontispieceMedia prefers unannotated portraits over annotated group photos and archival fallbacks', () => {
    const annotated = makeSyntheticMedia({
      id: 'med-annotated',
      kind: 'family_photo',
      caption: 'Annotated family group photo (labeled)',
      file: '/media/group-labeled.jpg',
    });
    const fallbackScan = makeSyntheticMedia({
      id: 'med-scan',
      kind: 'document_scan',
      caption: '1890 census schedule',
      file: '/media/census-1890.jpg',
    });
    const unrenderableUri = makeSyntheticMedia({
      id: 'med-invalid',
      kind: 'portrait',
      file: 'javascript:alert(1)',
    });
    const cleanPortrait = makeSyntheticMedia({
      id: 'med-clean',
      kind: 'portrait',
      caption: 'Sidney Jones portrait',
      file: '/media/sidney.jpg',
    });

    expect(
      selectFrontispieceMedia([unrenderableUri, annotated, fallbackScan, cleanPortrait], isRenderableImageUri)
        ?.id
    ).toBe('med-clean');
    expect(selectFrontispieceMedia([unrenderableUri, fallbackScan], isRenderableImageUri)?.id).toBe(
      'med-scan'
    );
    expect(selectFrontispieceMedia([unrenderableUri], isRenderableImageUri)).toBeUndefined();
  });

  it('prepareProofExhibitText and renderInlineProofExhibitHtml strip UUIDs, normalize page ranges, and format callouts', () => {
    const exhibit: SelectedInlineProofExhibit = {
      figNum: 2,
      placement: 'opener-main',
      afterBlockIndex: 0,
      layout: 'landscape-card',
      aspectRatio: 1.45,
      footnoteNums: [3, 5],
      media: makeSyntheticMedia({
        id: 'med-proof-1',
        kind: 'document_scan',
        file: '/media/deed-1901.jpg',
        caption: 'Land deed for Sidney Jones',
        date_edtf: '1901',
        provenance: 'National Archives, IO_12345678-1234-1234-1234-1234567890ab, pp. 12-14',
      }),
    };
    const trimGeom = { isNarrowPortraitTrim: false, isCompactLandscapeTrim: false };

    const prepared = prepareProofExhibitText(exhibit, 'opener', trimGeom);
    expect(prepared.metaLine).toContain('National Archives');
    expect(prepared.metaLine).toMatch(/pp\.\s12–14/);
    expect(prepared.figPlainText).toBe('Fig.\u00A02 · Notes 3,5');

    const html = renderInlineProofExhibitHtml(exhibit, 'opener', trimGeom);
    expect(html).toContain('Fig.\u00A02');
    expect(html).toContain('Notes 3,5');
    expect(html).toContain('/media/deed-1901.jpg');
    expect(html).toContain('proof-exhibit-opener');
  });

  it('createHtmlBookCompileContext and emitHtmlFrontMatter emit structured front-matter pages with roman folios', () => {
    const { bundle, siteConfig } = makeMinimalSyntheticArchive();
    const ctx = createHtmlBookCompileContext({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        trimPreset: 'trade-6x9',
        referenceYear: 2026,
      },
    });

    const frontMatter = emitHtmlFrontMatter(ctx);
    expect(frontMatter.tocPageIndex).toBeGreaterThan(0);
    expect(ctx.pages.length).toBeGreaterThanOrEqual(5);

    const kinds = ctx.pages.map((p) => p.kind);
    expect(kinds).toContain('half-title');
    expect(kinds).toContain('frontispiece');
    expect(kinds).toContain('title');
    expect(kinds).toContain('copyright');
    expect(kinds).toContain('toc');
    expect(kinds).toContain('preface');

    const tocPage = ctx.pages[frontMatter.tocPageIndex];
    expect(tocPage?.kind).toBe('toc');
    expect(tocPage?.heading).toBe('Table of Contents');
    expect(tocPage?.pageNumber).toBe(frontMatter.tocPageIndex + 1);
    expect(
      ctx.pages.some((p) => p.kind === 'preface' && p.heading === 'Archival Preface & Methodology')
    ).toBe(true);
  });
});
