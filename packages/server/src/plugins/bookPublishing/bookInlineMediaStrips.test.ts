import { type ArchiveBundle, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { compileBookIr } from './bookIrCompiler.js';
import { renderMarkdownBlocksWithProofs, stripMarkdownToPlain } from './bookMarkdownProofs.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import { emitTypstVolumeFromIr } from './typstEmitter.js';

const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d,
  0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Jones Historical Archive',
    familyName: 'Jones',
    gedcomSourceName: 'JONES_ARCHIVE',
  },
});

const SAMPLE_BUNDLE: ArchiveBundle = {
  meta: {
    build_mode: 'private',
    generated_at: '2026-01-01T00:00:00Z',
    counts: {
      people: 2,
      living_redacted: 0,
      events: 1,
      residence_spans: 0,
      places: 1,
      sources: 1,
    },
  },
  people: [
    {
      id: 'p_sidney_jones',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      portrait_url: null,
      birth_year: 1809,
      death_year: 1865,
      event_count: 1,
      primary_place_id: 'pl_springfield',
    },
    {
      id: 'p_alex_garcia_living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1992-05-01',
      death_edtf: '',
      portrait_url: null,
      birth_year: 1992,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    },
  ],
  places: [
    {
      id: 'pl_springfield',
      slug: 'springfield-il',
      name: 'Springfield',
      full_name: 'Springfield, Sangamon County, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.7817,
      lng: -89.6501,
    },
  ],
  events: [
    {
      id: 'evt_1850_census',
      title: '1850 Federal Census',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'census',
      edtf_date: '1850-11-07',
      display_date: 'Nov 7, 1850',
      year: 1850,
      time_min: 1850,
      time_max: 1850,
      place_id: 'pl_springfield',
      summary: 'Recorded in Springfield, Sangamon County, Illinois.',
      participants: [{ person_id: 'p_sidney_jones', role: 'primary' }],
      sources: [{ source_id: 'src_census_1850', confidence: 'high' }],
    },
  ],
  residence_spans: [],
  place_ancestors: { pl_springfield: ['pl_springfield'] },
  sources: [
    {
      id: 'src_census_1850',
      citation: '1850 U.S. Federal Census, Springfield, Sangamon County, Illinois, p. 129A.',
      source_type: 'original',
      repository: 'National Archives',
    },
  ],
  kinship: [],
  media: [
    {
      id: 'med_census_1850',
      kind: 'record_scan',
      source_id: 'src_census_1850',
      person_ids: ['p_sidney_jones'],
      file: '/media/census-1850.png',
      caption: '1850 U.S. Federal Census Schedule I, Springfield, Illinois',
      date_edtf: '1850-11-07',
      provenance: 'National Archives Microfilm M432',
      callouts: [
        {
          id: 'jones-row',
          label: 'Zoom to household row',
          note: 'Lines 32 to 35 list the Sidney Jones household.',
          bbox: [0.06, 0.745, 0.89, 0.09],
        },
      ],
    },
    {
      id: 'med_patent_drawing',
      kind: 'document_scan',
      person_ids: ['p_sidney_jones'],
      file: '/media/patent-drawing.png',
      caption: 'Original 1849 patent drawing',
      date_edtf: '1849-05-22',
      provenance: 'National Archives',
    },
    {
      id: 'med_living_only',
      kind: 'document_scan',
      person_ids: ['p_alex_garcia_living'],
      file: '/media/living-private.png',
      caption: 'Private document for Alex Garcia',
      date_edtf: '2020',
      provenance: 'Private Collection',
    },
  ],
  narratives: [
    {
      id: 'nar_sidney_bio',
      slug: 'sidney-jones-biography',
      kind: 'biography',
      subject_person_id: 'p_sidney_jones',
      title: 'Sidney Jones in Springfield',
      summary: 'Archival summary of Sidney Jones in Illinois.',
      date_edtf: '1809/1865',
      person_ids: ['p_sidney_jones'],
      place_ids: ['pl_springfield'],
      event_ids: ['evt_1850_census'],
      source_ids: ['src_census_1850'],
      body_md: [
        'Sidney Jones practiced law in Springfield during the 1840s and 1850s.[^src_census_1850|med_census_1850]',
        '',
        '[[media:med_census_1850#jones-row|Excerpt of lines 32 to 35 showing Sidney Jones in Springfield]]',
        '',
        '[[media:med_census_1850#jones-row|Duplicate strip must be deduplicated]]',
        '',
        '[[media:med_patent_drawing|Uncropped patent drawing]]',
        '',
        '[[media:med_living_only|Private scan for Alex Garcia that must be omitted]]',
        '',
        'Later records trace his public career through 1865.',
      ].join('\n'),
    },
  ],
};

describe('Book publishing inline cropped document strips', () => {
  it('extracts standalone [[media:...]] directives in renderMarkdownBlocksWithProofs and strips them from plain text', () => {
    const md = [
      '[[media:med_lead]]',
      '',
      'Opening paragraph.',
      '',
      '[[media:med_census_1850#jones-row|Census strip]]',
      '',
      '[[media:med_bad@0.9,0.9,0.5,0.5]]',
      '',
      'Closing paragraph.',
    ].join('\n');

    const blocks = renderMarkdownBlocksWithProofs(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.inlineMediaStrips?.map((s) => s.mediaId)).toEqual(['med_lead', 'med_census_1850']);
    expect(blocks.map((b) => b.html).join('\n')).not.toContain('[[media:');
    expect(stripMarkdownToPlain(md)).not.toContain('[[media:');
  });

  it('compiles cropped inline strips into Book IR, Typst PDF, and EPUB while omitting living-linked strips', async () => {
    const ir = await compileBookIr({
      bundle: SAMPLE_BUNDLE,
      siteConfig: SITE_CONFIG,
      options: {
        edition: 'public',
        referenceYear: 2026,
        imageDimensionsByFile: {
          '/media/census-1850.png': { widthPx: 1200, heightPx: 1600 },
          '/media/patent-drawing.png': { widthPx: 1400, heightPx: 1000 },
        },
      },
    });

    const dossier = ir.volumes
      .flatMap((v) => v.chapters)
      .flatMap((c) => c.people)
      .find((p) => p.id === 'p_sidney_jones');
    expect(dossier).toBeDefined();

    // Raw [[media:...]] markup never leaks into narrative blocks
    const narrativeText = (dossier?.narrativeBlocks ?? [])
      .flatMap((b) => b.runs.map((r) => ('text' in r ? r.text : '')))
      .join(' ');
    expect(narrativeText).not.toContain('[[media:');
    expect(narrativeText).not.toContain('Alex Garcia');

    // Explicit census strip is compiled with exact bbox cropInsets and custom caption; living strip is omitted
    const exhibits = dossier?.inlineExhibits ?? [];
    expect(exhibits.filter((ex) => ex.mediaId === 'med_census_1850')).toHaveLength(1);
    expect(exhibits.some((ex) => ex.mediaId === 'med_living_only')).toBe(false);

    const censusExhibit = exhibits.find((ex) => ex.mediaId === 'med_census_1850');
    expect(censusExhibit?.cropInsets).toEqual({
      top: 0.745,
      right: 0.05,
      bottom: 0.165,
      left: 0.06,
    });
    expect(censusExhibit?.caption).toContain('Excerpt of lines 32 to 35 showing Sidney Jones in Springfield');
    expect(censusExhibit?.layout).toBe('panoramic-strip');
    const patentExhibit = exhibits.find((ex) => ex.mediaId === 'med_patent_drawing');
    expect(patentExhibit?.layout).toBe('landscape-card');
    expect(patentExhibit?.caption).toContain('Uncropped patent drawing');

    // Typst output carries the cropped insets and 0.04 strip clamp
    const firstVolume = ir.volumes[0];
    expect(firstVolume).toBeDefined();
    const typst = emitTypstVolumeFromIr(ir, firstVolume!, {
      trimPreset: 'quarto-8.5x11',
      resolveMediaPath: (file) => file,
      imageDimensionsByFile: {
        '/media/census-1850.png': { widthPx: 1200, heightPx: 1600 },
      },
    });
    expect(typst).toContain('calc.max(0.04, 1.0 - ct - cb)');
    expect(typst).toContain('top: 0.745');
    expect(typst).not.toContain('[[media:');
    expect(typst).not.toContain('Alex Garcia');

    // EPUB output embeds the inline figure with caption and zero living-person leakage
    const epub = emitEpubFromBookIr(ir, {
      resolveMediaAsset: (file) =>
        file === '/media/census-1850.png' ? { bytes: TINY_PNG_BYTES, mediaType: 'image/png' } : null,
    });
    const epubText = new TextDecoder().decode(epub.bytes);
    expect(epubText).toContain('class="proof-exhibit"');
    expect(epubText).toContain('Excerpt of lines 32 to 35 showing Sidney Jones in Springfield');
    expect(epubText).not.toContain('[[media:');
    expect(epubText).not.toContain('Alex Garcia');
  });
});
