import {
  compileArchive,
  type KinloomSiteConfig,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { compileArchivalBook } from './compiler.js';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfigYaml(`
site:
  title: Alder Family Archive
  familyName: Alder
  gedcomSourceName: ALDER_GEDCOM
  baseUrl: https://alder.example.com
privacy:
  livingCutoffYears: 110
  referenceYear: 2026
branches:
  - id: dutch-line
    label: Dutch Line
    lineageGroups: [dutch]
    surnames: [Vries]
lineageSections:
  - id: sec-dutch
    title: Dutch Pioneers
    subtitle: From Drenthe to Michigan
    branchId: dutch-line
    lineageGroups: [dutch]
`);
}

describe('compileArchivalBook behavioral branch coverage', () => {
  it('compiles with branchId scoping, rootPersonId ancestor scoping, lineageSections, proofMarks, and low-DPI audit', () => {
    const siteConfig = makeSiteConfig();
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'private',
      generatedAt: '2026-11-28T00:00:00Z',
      referenceYear: 2026,
      people: parsePeopleYaml(`
- id: p1
  slug: willem-alder
  full_name: Willem Alder
  given_name: Willem
  surname: Alder
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1840"
  death_edtf: "1912"
  bio_summary: "See [Census](https://example.org) and ![Photo](/media/p1.jpg) and [unclosed and [empty]() text."
- id: p2
  slug: hendrik-vries
  full_name: Hendrik Vries
  given_name: Hendrik
  surname: Vries
  lineage_group: other
  birth_edtf: "1865"
  death_edtf: "1935"
  bio_summary: "Farmer in Michigan."
- id: p3
  slug: clara-baker
  full_name: Clara Baker
  given_name: Clara
  surname: Baker
  lineage_group: collateral
  birth_edtf: "1845"
  death_edtf: "1910"
`),
      events: parseEventsYaml(`
- id: e1
  type: birth
  scope: family
  event_kind: point_event
  title: Birth of Willem
  edtf_date: "1840"
  place_id: pl1
  participants:
    - person_id: p1
      role: subject
  sources:
    - source_id: s1
      confidence: high
- id: e2
  type: migration
  scope: family
  event_kind: point_event
  title: Arrival in Michigan
  edtf_date: "1870"
  place_id: pl2
  participants:
    - person_id: p1
      role: subject
    - person_id: p2
      role: subject
  sources:
    - source_id: s1
      confidence: high
`),
      places: parsePlacesYaml(`
- id: pl1
  slug: drenthe
  name: Drenthe
  full_name: Drenthe, Netherlands
  place_type: state
  parent_id: ""
  lat: 52.8
  lng: 6.6
- id: pl2
  slug: hudsonville
  name: Hudsonville
  full_name: Hudsonville, MI
  place_type: town
  parent_id: ""
  lat: 42.87
  lng: -85.86
`),
      sources: parseSourcesYaml(`
- id: s1
  title: 1880 Census
  citation: 1880 US Federal Census
  source_type: census
  repository: NARA
`),
      kinship: parseKinshipYaml(`
- id: k1
  from: p1
  to: p2
  relation: parent
- id: k2
  from: p2
  to: p1
  relation: child
`),
      media: parseMediaYaml(`
- id: m1
  kind: portrait
  file: /media/p1.jpg
  caption: Willem Portrait
  person_id: p1
  width: 300
  height: 200
`),
      narratives: parseNarrativesYaml(`
- id: n1
  slug: drenthe-crossing
  title: The Drenthe Crossing
  kind: family_story
  person_ids: [p1]
  body_md: "# Chapter\\n\\nThey sailed with **hope** and [letters](https://example.org)."
`),
    });

    const full = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        title: 'Alder Chronicle',
        subtitle: 'Four Generations',
        dedication: 'For the grandchildren',
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        edition: 'public',
        proofMarks: true,
        generatedAtIso: '2026-11-28T00:00:00Z',
        referenceYear: 2026,
      },
    });
    expect(full.report.chapters.length).toBeGreaterThanOrEqual(1);
    expect(full.interiorHtml).toContain('For the grandchildren');
    expect(full.coverHtml).toContain('Alder Chronicle');

    const scoped = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        branchId: 'dutch-line',
        rootPersonId: 'p2',
        edition: 'public',
        generatedAtIso: '2026-11-28T00:00:00Z',
        referenceYear: 2026,
      },
    });
    expect(scoped.report.counts.includedPeople).toBe(2);

    const noSections = compileArchivalBook({
      bundle,
      siteConfig: { ...siteConfig, lineageSections: [] },
      options: {
        edition: 'public',
        generatedAtIso: '2026-11-28T00:00:00Z',
        referenceYear: 2026,
      },
    });
    expect(noSections.report.chapters[0]?.id).toBe('chronicle');
  });

  it('extracts ancestralContext from bundle and options variants and splits oversized opening paragraphs safely', () => {
    const siteConfig = makeSiteConfig();
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      generatedAt: '2026-11-28T00:00:00Z',
      referenceYear: 2026,
      people: parsePeopleYaml(`
- id: p1
  slug: sidney-jones
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1840"
  death_edtf: "1912"
  bio_summary: "Settled in Riverbend Township (see county deed book for extended metes and bounds description that continues past the clause trim threshold without closing parenthesis"
- id: p2
  slug: alex-garcia
  full_name: Alex Garcia
  given_name: Alex
  surname: Garcia
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1868"
  death_edtf: "1940"
`),
      events: parseEventsYaml(`
- id: e1
  type: birth
  scope: family
  event_kind: point_event
  title: Birth of Sidney Jones
  edtf_date: "1840"
  place_id: pl1
  participants:
    - person_id: p1
      role: subject
  sources:
    - source_id: s1
      confidence: high
`),
      places: parsePlacesYaml(`
- id: pl1
  slug: riverbend
  name: Riverbend
  full_name: Riverbend, Michigan
  place_type: town
  parent_id: ""
  lat: 42.87
  lng: -85.86
`),
      sources: parseSourcesYaml(`
- id: s1
  title: 1880 Census
  citation: 1880 US Federal Census
  source_type: census
  repository: NARA
`),
      kinship: parseKinshipYaml(`
- id: k1
  from: p1
  to: p2
  relation: parent
`),
      media: parseMediaYaml(`
- id: m1
  kind: portrait
  file: /media/p1.jpg
  caption: "Sidney Jones Portrait | https://archive.example.org/p1.jpg (0123456789abcdef0123456789abcdef) *Original* -> Print"
  person_id: p1
  width: 900
  height: 1200
`),
      narratives: parseNarrativesYaml(`
- id: n1
  slug: sidney-jones-bio
  title: Sidney Jones Biography
  kind: biography
  subject_person_id: p1
  person_ids: [p1]
  body_md: |-
    # Sidney Jones

    Sidney Jones arrived in Riverbend Township in eighteen seventy and opened a cooperage along the creek (see county register volume four. Additional note inside open parenthesis that must not split mid-paren and [bracket note. still inside bracket] plus **bold phrase. still inside bold** and *italic phrase. still inside italic*). After acquiring eighty acres of bottomland from the state land office, Sidney Jones built a timber barn, established a seasonal cider press, and served three terms on the local township school board while corresponding with relatives across the Great Lakes region.[^s1] Subsequent county assessment ledgers confirm steady expansion of the Riverbend farmstead across the eighteen eighties and nineties, recording orchard yields, livestock inventories, and road district labor assessments alongside neighboring homesteads in Kent County.
    Second single-newline paragraph exceeding one hundred sixty characters so the single-newline paragraph normalizer inserts a paragraph break cleanly between these two complete archival sentences for readable book typography.
`),
    });

    const slicedBundle = {
      ...bundle,
      people: bundle.people.filter((p) => p.id === 'p2'),
      kinship: [],
    };

    // Variant 1: bundle.ancestralContext with fullPeople / fullKinship
    const viaBundleFull = compileArchivalBook({
      bundle: {
        ...slicedBundle,
        ancestralContext: {
          fullPeople: bundle.people,
          fullKinship: bundle.kinship,
        },
      } as unknown as Parameters<typeof compileArchivalBook>[0]['bundle'],
      siteConfig,
      options: { trimPreset: 'trade-6x9', edition: 'public', generatedAtIso: '2026-11-28T00:00:00Z' },
    });
    expect(viaBundleFull.report.counts.includedPeople).toBe(1);

    // Variant 2: options.ancestralContext with people / kinship
    const viaOptsPeople = compileArchivalBook({
      bundle: slicedBundle,
      siteConfig,
      options: {
        trimPreset: 'trade-6x9',
        edition: 'public',
        generatedAtIso: '2026-11-28T00:00:00Z',
        ancestralContext: { people: bundle.people, kinship: bundle.kinship },
      } as NonNullable<Parameters<typeof compileArchivalBook>[0]['options']>,
    });
    expect(viaOptsPeople.report.counts.includedPeople).toBe(1);

    // Variant 3: options.ancestralContext with fullPeople / fullKinship
    const viaOptsFull = compileArchivalBook({
      bundle: slicedBundle,
      siteConfig,
      options: {
        trimPreset: 'trade-6x9',
        edition: 'public',
        generatedAtIso: '2026-11-28T00:00:00Z',
        ancestralContext: { fullPeople: bundle.people, fullKinship: bundle.kinship },
      } as unknown as NonNullable<Parameters<typeof compileArchivalBook>[0]['options']>,
    });
    expect(viaOptsFull.report.counts.includedPeople).toBe(1);

    // Variant 4: options.fullArchivePeople / options.fullArchiveKinship + full bundle compile with oversized opening paragraph
    const viaFlatOpts = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        trimPreset: 'trade-6x9',
        edition: 'public',
        generatedAtIso: '2026-11-28T00:00:00Z',
        fullArchivePeople: bundle.people,
        fullArchiveKinship: bundle.kinship,
      } as unknown as NonNullable<Parameters<typeof compileArchivalBook>[0]['options']>,
    });
    expect(viaFlatOpts.interiorHtml).toContain('Sidney Jones');
    expect(viaFlatOpts.interiorHtml).toContain('Original — Print');
    expect(viaFlatOpts.interiorHtml).toContain('Second single-newline paragraph');

    // Compile with portrait-card and landscape-card inline proof exhibits across trade-6x9, small-9x7-landscape, and quarto-8.5x11
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const proofBundle = {
      ...bundle,
      sources: [
        ...bundle.sources,
        {
          id: 's2',
          citation: 'Riverbend Township Tax Ledger, leaves 14-15 (1884).',
          author: 'Township Clerk',
          publisher: null,
          source_type: 'tax_roll',
          repository: 'Kent County Archives',
          url: null,
          has_primary_source: true,
        },
      ],
      media: [
        ...(bundle.media ?? []),
        {
          id: 'm_portrait_proof',
          kind: 'headstone' as const,
          file: tinyPng,
          caption: 'Headstone marker of Sidney Jones at Oakwood Cemetery, Riverbend Township, 1912',
          provenance: 'Kent County Cemetery Survey, leaves 14-15, IO_12345678-1234-1234-1234-1234567890ab',
          date_edtf: '1912',
          person_id: 'p1',
          source_id: 's1',
        },
        {
          id: 'm_land_proof',
          kind: 'record_scan' as const,
          file: tinyPng,
          caption: '1880 U.S. Federal Census population schedule for Sidney Jones household',
          provenance: null,
          person_id: 'p1',
          source_id: 's2',
        },
      ],
      narratives: [
        {
          ...bundle.narratives![0]!,
          body_md: [
            `Sidney Jones lived on Riverbend Creek and kept detailed township records across three decades. ${'Verified archival prose for Riverbend homestead. '.repeat(8)}[^s1|m_portrait_proof][^s2|m_portrait_proof]`,
            `Second paragraph documenting census enumerations and farmstead assessments in Kent County. ${'Additional verified context from county ledgers. '.repeat(8)}[^s2|m_land_proof]`,
            `Third paragraph summarizing estate inventory and cemetery burial confirmation in 1912. ${'Final archival confirmation for Riverbend records. '.repeat(8)}`,
          ].join('\n\n'),
        },
      ],
    };

    for (const trimPreset of ['trade-6x9', 'small-9x7-landscape', 'quarto-8.5x11'] as const) {
      const compiledProofs = compileArchivalBook({
        bundle: proofBundle,
        siteConfig,
        options: { trimPreset, edition: 'public', generatedAtIso: '2026-11-28T00:00:00Z' },
      });
      expect(compiledProofs.interiorHtml).toContain('Headstone marker of Sidney Jones');
      expect(compiledProofs.interiorHtml).toContain('1880 U.S. Federal Census');
    }

    // Stub-person dossiers (no biography narrative) with alt_names, sex F/U, siblings, related narratives, and associated media
    const { bundle: stubBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      generatedAt: '2026-11-28T00:00:00Z',
      referenceYear: 2026,
      people: parsePeopleYaml(`
- id: p_par
  slug: zhang-wei-sr
  full_name: Zhang Wei Sr.
  given_name: Zhang
  surname: Wei
  sex: M
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1820"
  death_edtf: "1890"
- id: p_sib
  slug: morgan-wei
  full_name: Morgan Wei
  given_name: Morgan
  surname: Wei
  sex: U
  alt_names: ["M. Wei"]
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1848"
  death_edtf: "1918"
- id: p_stub_f
  slug: clara-wei
  full_name: Clara Wei
  given_name: Clara
  surname: Wei
  sex: F
  alt_names: ["C. Wei", "Clara W."]
  branch: dutch-line
  lineage_group: dutch
  birth_edtf: "1852"
  death_edtf: "1924"
`),
      events: parseEventsYaml(`
- id: e_stub
  type: birth
  scope: family
  event_kind: point_event
  title: Birth of Clara Wei
  edtf_date: "1852"
  place_id: pl1
  participants:
    - person_id: p_stub_f
      role: subject
  sources:
    - source_id: s1
      confidence: high
`),
      places: parsePlacesYaml(`
- id: pl1
  slug: riverbend
  name: Riverbend
  full_name: Riverbend, Michigan, United States
  place_type: town
  parent_id: ""
  lat: 42.87
  lng: -85.86
`),
      sources: parseSourcesYaml(`
- id: s1
  title: Parish Register
  citation: Riverbend Parish Register, Vol. 2, p. 14.
  source_type: vital_record
  repository: County Archives
- id: s2
  title: Probate Packet
  citation: Kent County Probate Packet 88 (1890).
  source_type: probate
  repository: County Archives
`),
      kinship: parseKinshipYaml(`
- id: k_s1
  from: p_par
  to: p_sib
  relation: parent
- id: k_s2
  from: p_par
  to: p_stub_f
  relation: parent
`),
      media: parseMediaYaml(`
- id: m_stub
  kind: family_photo
  file: /media/clara-wei.jpg
  caption: Clara Wei family group
  person_ids: [p_stub_f]
  source_id: s2
`),
      narratives: parseNarrativesYaml(`
- id: n_par
  slug: zhang-wei-sr-bio
  title: Zhang Wei Sr. Biography
  kind: biography
  subject_person_id: p_par
  person_ids: [p_par, p_stub_f, p_sib]
  source_ids: [s1, s2]
  body_md: "Zhang Wei Sr. raised Clara Wei and Morgan Wei in Riverbend Township."
`),
    });
    for (const stubTrim of ['quarto-8.5x11', 'trade-6x9', 'small-9x7-landscape'] as const) {
      const compiledStubs = compileArchivalBook({
        bundle: stubBundle,
        siteConfig,
        options: { trimPreset: stubTrim, edition: 'public', generatedAtIso: '2026-11-28T00:00:00Z' },
      });
      expect(compiledStubs.interiorHtml).toContain('Clara Wei');
      expect(compiledStubs.interiorHtml).toContain('daughter of');
      expect(compiledStubs.interiorHtml).toContain('Morgan Wei');
    }

    // Heading-only narrative and unbalanced-markdown opening paragraph (exercises targetIdx < 0 & isBalancedMarkdownPrefix guards)
    const unbalancedNarrative = [
      'Sidney Jones recorded land deeds across Riverbend Township (opening parenthetical note. Still inside open paren for over two hundred characters so the sentence scanner tests the unbalanced parenthesis guard thoroughly before closing cleanly).',
      'He also maintained county correspondence [bracketed ledger extract. Still inside bracketed extract so the bracket balance check rejects splitting mid-bracket cleanly] and **bold archival transcription. Still inside bold emphasis so the bold balance check rejects mid-bold splits** plus *italic marginalia. Still inside italic emphasis before closing* followed by a complete closing sentence documenting the Riverbend mill construction across Kent County in eighteen eighty four.',
    ].join(' ');
    const unbalancedBundle = {
      ...bundle,
      narratives: [
        {
          ...bundle.narratives![0]!,
          id: 'n_unbal',
          subject_person_id: 'p1',
          person_ids: ['p1'],
          body_md: unbalancedNarrative,
        },
        {
          ...bundle.narratives![0]!,
          id: 'n_head_only',
          subject_person_id: 'p2',
          person_ids: ['p2'],
          body_md: '## Heading Only Without Prose',
        },
      ],
    };
    const compiledUnbal = compileArchivalBook({
      bundle: unbalancedBundle,
      siteConfig,
      options: { trimPreset: 'trade-6x9', edition: 'public', generatedAtIso: '2026-11-28T00:00:00Z' },
    });
    expect(compiledUnbal.interiorHtml).toContain('Heading Only Without Prose');
    expect(compiledUnbal.interiorHtml).toContain('Riverbend mill construction');

    // Exercise opener main-column proof exhibits (portrait-card + document-card, with/without provenance meta, single vs multiple notes)
    // across narrow portrait (trade-6x9), compact landscape (small-9x7-landscape), and quarto trims
    const openerProofBundle = {
      ...bundle,
      sources: [
        ...bundle.sources,
        {
          id: 's2',
          source_type: 'original' as const,
          citation: '1884 Kent County Land Deed, Book 4, p. 112',
          repository: 'County Archives',
          has_primary_source: true,
        },
      ],
      media: [
        ...(bundle.media ?? []),
        {
          id: 'm_opener_portrait_proof',
          kind: 'record_scan' as const,
          person_id: 'p1',
          source_id: 's1',
          file: '/media/opener-portrait-scan.jpg',
          caption: '1880 Riverbend Census Sheet',
          date_edtf: '1880-06-12',
          width: 720,
          height: 1120,
        },
        {
          id: 'm_opener_wide_proof',
          kind: 'record_scan' as const,
          person_id: 'p2',
          source_id: 's2',
          file: '/media/opener-wide-deed.jpg',
          caption: 'County Patent Ledger Extract',
          width: 1200,
          height: 800,
        },
      ],
      narratives: [
        {
          ...bundle.narratives![0]!,
          id: 'n_opener_p1',
          subject_person_id: 'p1',
          person_ids: ['p1'],
          body_md:
            'Sidney Jones settled Riverbend Township and documented his homestead in federal and county records.[^s1|m_opener_portrait_proof][^s2|m_opener_portrait_proof]',
        },
        {
          ...bundle.narratives![0]!,
          id: 'n_opener_p2',
          subject_person_id: 'p2',
          person_ids: ['p2'],
          body_md: 'Alex Garcia inherited the Riverbend cooperage ledger.[^s2|m_opener_wide_proof]',
        },
      ],
    };
    const imageDimensionsByFile = {
      '/media/opener-portrait-scan.jpg': { widthPx: 720, heightPx: 1120 },
      '/media/opener-wide-deed.jpg': { widthPx: 1200, heightPx: 800 },
    };
    for (const trimPreset of ['trade-6x9', 'small-9x7-landscape', 'quarto-8.5x11'] as const) {
      const res = compileArchivalBook({
        bundle: openerProofBundle,
        siteConfig,
        options: {
          trimPreset,
          edition: 'public',
          generatedAtIso: '2026-11-28T00:00:00Z',
          imageDimensionsByFile,
        },
      });
      expect(res.interiorHtml).toContain('proof-exhibit');
    }
  });
});
