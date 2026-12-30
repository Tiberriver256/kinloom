import { type ArchiveBundle, parseKinloomConfig, type ResidenceSpan } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  findDuplicateResidenceSpans,
  runDualCompileCheck,
  runDualCompileCheckWithArtifacts,
  scanPublicLivingNames,
} from './checks.js';

function makeSpan(overrides: Partial<ResidenceSpan> & { id: string; person_id: string }): ResidenceSpan {
  return {
    id: overrides.id,
    person_id: overrides.person_id,
    place_id: overrides.place_id ?? 'plc_a',
    time_min: overrides.time_min ?? 1850,
    time_max: overrides.time_max ?? 1860,
    start_year: overrides.start_year ?? 1850,
    end_year: overrides.end_year ?? 1860,
    confidence_tier: overrides.confidence_tier ?? 'Confirmed',
    from_event_id: overrides.from_event_id ?? 'evt_1',
    to_event_id: overrides.to_event_id ?? 'evt_2',
  };
}

function bundleWithSpans(residence_spans: ResidenceSpan[]): ArchiveBundle {
  return { residence_spans } as unknown as ArchiveBundle;
}

describe('findDuplicateResidenceSpans', () => {
  it('returns empty list for empty residence spans', () => {
    expect(findDuplicateResidenceSpans(bundleWithSpans([]), 'private')).toEqual([]);
  });

  it('detects duplicate span IDs and duplicate tuples across contiguous person groups', () => {
    const spans = [
      makeSpan({ id: 'sp_1', person_id: 'per_1', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_2', person_id: 'per_1', place_id: 'plc_b', time_min: 1860, time_max: 1870 }),
      makeSpan({ id: 'sp_3', person_id: 'per_1', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_4', person_id: 'per_2', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_4', person_id: 'per_2', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
    ];

    expect(findDuplicateResidenceSpans(bundleWithSpans(spans), 'private')).toEqual([
      'private:span:sp_3(per_1@plc_a)',
      'private:id:sp_4',
      'private:span:sp_4(per_2@plc_a)',
    ]);
  });

  it('falls back to global tuple tracking when a person_id reappears non-contiguously', () => {
    const spans = [
      makeSpan({ id: 'sp_1', person_id: 'per_1', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_2', person_id: 'per_2', place_id: 'plc_b', time_min: 1870, time_max: 1880 }),
      makeSpan({ id: 'sp_3', person_id: 'per_1', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_4', person_id: 'per_2', place_id: 'plc_c', time_min: 1880, time_max: 1890 }),
      makeSpan({ id: 'sp_5', person_id: 'per_2', place_id: 'plc_b', time_min: 1870, time_max: 1880 }),
    ];

    expect(findDuplicateResidenceSpans(bundleWithSpans(spans), 'public')).toEqual([
      'public:span:sp_3(per_1@plc_a)',
      'public:span:sp_5(per_2@plc_b)',
    ]);

    // Non-contiguous reappearance with a distinct (non-duplicate) tuple
    const uniqueNonContig = [
      makeSpan({ id: 'sp_a', person_id: 'per_1', place_id: 'plc_a', time_min: 1850, time_max: 1860 }),
      makeSpan({ id: 'sp_b', person_id: 'per_2', place_id: 'plc_b', time_min: 1870, time_max: 1880 }),
      makeSpan({ id: 'sp_c', person_id: 'per_1', place_id: 'plc_z', time_min: 1890, time_max: 1900 }),
    ];
    expect(findDuplicateResidenceSpans(bundleWithSpans(uniqueNonContig), 'public')).toEqual([]);
  });

  it('scans media provenance, transcription, translation, callouts, source repositories, and event summaries for living names', () => {
    const res = scanPublicLivingNames({
      people: [
        {
          id: 'per_living',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '1992',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_dec',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'evt_b',
          title: 'Archive Gathering',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '2010',
          place_id: null,
          summary: 'Notes submitted by Alex Garcia.',
          participants: [{ person_id: 'per_dec', role: 'honoree' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
        {
          id: 'evt_a',
          title: 'Undated Note',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '',
          place_id: null,
          summary: 'Also mentions Alex Garcia.',
          participants: [],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      sources: [
        {
          id: 'src_1',
          citation: 'Family letter',
          source_type: 'original',
          repository: 'Held by Alex Garcia',
        },
      ],
      media: [
        {
          id: 'med_1',
          kind: 'document_scan',
          person_ids: ['per_dec'],
          event_id: 'evt_b',
          file: '/media/letter.jpg',
          caption: 'Old letter',
          provenance: 'Gift of Alex Garcia',
          transcription: 'Dear Alex Garcia',
          translation: 'Translated by Alex Garcia',
          callouts: [
            { bbox: [0.1, 0.1, 0.2, 0.2], label: 'Signature', note: 'Alex Garcia note' },
            { id: 'c2', bbox: [0.4, 0.4, 0.5, 0.5], label: 'Alex Garcia' },
          ],
        },
      ],
      narratives: [],
      privacy: { referenceYear: 2026 },
    });

    expect(res.ok).toBe(false);
    const locs = res.hits.map((h) => h.location);
    expect(locs).toContain('media:med_1:provenance');
    expect(locs).toContain('media:med_1:transcription');
    expect(locs).toContain('media:med_1:translation');
    expect(locs).toContain('media:med_1:callout:Signature');
    expect(locs).toContain('media:med_1:callout:c2');
    expect(locs).toContain('source:src_1:repository');
    expect(locs).toContain('event:evt_b:summary');
  });

  it('returns privateBundle from runDualCompileCheckWithArtifacts and matching result from runDualCompileCheck', () => {
    const archive = {
      people: [
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M' as const,
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1870',
          death_edtf: '1945',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      enrichments: [],
      siteConfig: parseKinloomConfig({
        site: {
          title: 'Synthetic Archive',
          familyName: 'Jones',
          gedcomSourceName: 'SYNTHETIC',
        },
      }),
    };

    const withArtifacts = runDualCompileCheckWithArtifacts(archive);
    expect(withArtifacts.result.ok).toBe(true);
    expect(withArtifacts.privateBundle.meta.build_mode).toBe('private');
    expect(withArtifacts.privateBundle.people.map((p) => p.id)).toEqual(['per_sidney']);

    const summaryOnly = runDualCompileCheck(archive);
    expect(summaryOnly).toEqual(withArtifacts.result);

    // Exercise scanPublicLivingNames when precomputedLivingIds is supplied without precomputed matcher or narratives.
    const precomputedScan = scanPublicLivingNames({
      people: [
        {
          id: 'per_living',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '1992',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1870',
          death_edtf: '1945',
          portrait_url: null,
        },
      ],
      events: [],
      sources: [
        {
          id: 'src_note',
          citation: 'Letter mentioning Alex Garcia',
          source_type: 'original',
        },
      ],
      media: [],
      narratives: [],
      precomputedLivingIds: new Set(['per_living']),
    });
    expect(precomputedScan.ok).toBe(false);
    expect(precomputedScan.hits[0]?.location).toBe('source:src_note:citation');

    // Redacted 'Living' person yields empty living-name matcher -> returns ok cleanly.
    const emptyMatcherScan = scanPublicLivingNames({
      people: [
        {
          id: 'per_living_redacted',
          slug: 'living-1',
          full_name: 'Living',
          given_name: 'Living',
          surname: '',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      events: [],
      sources: [],
      media: [],
      narratives: [],
      precomputedLivingIds: new Set(['per_living_redacted']),
    });
    expect(emptyMatcherScan).toEqual({ ok: true, hits: [] });
  });
});
