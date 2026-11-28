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
  title: Stout Family Archive
  familyName: Stout
  gedcomSourceName: STOUT_GEDCOM
  baseUrl: https://stout.example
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
  slug: willem-stout
  full_name: Willem Stout
  given_name: Willem
  surname: Stout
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
        title: 'Stout Chronicle',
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
    expect(full.coverHtml).toContain('Stout Chronicle');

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
});
