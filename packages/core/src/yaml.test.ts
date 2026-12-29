import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseKinloomConfig } from './schemas/config.js';
import type { MediaItem, Narrative, Place, RawEvent, RawPerson, SourceRecord } from './schemas/entities.js';
import {
  isCanonicalVerifiedCollection,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  parseYaml,
  serializeEventsYaml,
  serializeKinloomConfigYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
  stringifyYaml,
} from './yaml.js';

describe('deterministic YAML serializer and loader', () => {
  it('round-trips people, events, places, sources, media, narratives, and site config deterministically', () => {
    const people: RawPerson[] = [
      {
        id: 'per_b',
        slug: 'b-person',
        full_name: 'Beatrice Bramwell',
        given_name: 'Beatrice',
        surname: 'Bramwell',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1842',
        death_edtf: '1918-04-03',
        portrait_url: null,
      },
      {
        id: 'per_a',
        slug: 'a-person',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        alt_names: ['A. Alder'],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1839-01-12',
        death_edtf: '1911',
        portrait_url: null,
      },
    ];

    const y1 = serializePeopleYaml(people, { sortById: true });
    const parsedPeople = parsePeopleYaml(y1);
    const y2 = serializePeopleYaml(parsedPeople, { sortById: true });
    expect(y1).toBe(y2);
    expect(parsedPeople.map((p) => p.id)).toEqual(['per_a', 'per_b']);

    const places: Place[] = [
      {
        id: 'plc_oak',
        slug: 'oak-county',
        name: 'Oak County',
        full_name: 'Oak County, Ohio, USA',
        place_type: 'county',
        parent_id: null,
        lat: 40.2,
        lng: -82.8,
      },
    ];
    expect(parsePlacesYaml(serializePlacesYaml(places))).toEqual(places);

    const sources: SourceRecord[] = [
      {
        id: 'src_1',
        citation: '1880 Federal Census',
        source_type: 'census',
        repository: 'NARA',
      },
    ];
    expect(parseSourcesYaml(serializeSourcesYaml(sources))).toEqual(sources);

    const events: RawEvent[] = [
      {
        id: 'evt_1',
        title: 'Birth of Arthur Alder',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1839-01-12',
        place_id: 'plc_oak',
        summary: 'Born in Oak County.',
        participants: [{ person_id: 'per_a', role: 'birth_subject' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
      },
    ];
    expect(parseEventsYaml(serializeEventsYaml(events))).toEqual(events);

    const media: MediaItem[] = [
      {
        id: 'med_1',
        kind: 'headstone',
        person_ids: ['per_a', 'per_b'],
        file: '/media/photos/joint.jpg',
        caption: 'Joint monument',
      },
    ];
    expect(parseMediaYaml(serializeMediaYaml(media))).toEqual(media);

    const narratives: Narrative[] = [
      {
        id: 'nar_1',
        slug: 'oak-homestead',
        title: 'Oak County Homestead',
        body_md: '# Homestead\n\nFounded in 1848.',
        person_ids: ['per_a'],
        place_ids: ['plc_oak'],
        event_ids: ['evt_1'],
        source_ids: ['src_1'],
      },
    ];
    expect(parseNarrativesYaml(serializeNarrativesYaml(narratives))).toEqual(narratives);

    const config = parseKinloomConfig({
      site: {
        title: 'Alder Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      theme: { accent: '#2F5245' },
      branches: [{ id: 'alder', label: 'Alder Line' }],
    });
    const cfgYaml = serializeKinloomConfigYaml(config);
    expect(parseKinloomConfigYaml(cfgYaml)).toEqual(config);
  });

  it('coerces bare YAML integer years to strings and rejects invalid hex accents at boundary', () => {
    const rawYaml = `
- id: per_num_year
  slug: num-year
  full_name: Samuel Darrow
  given_name: Samuel
  surname: Darrow
  birth_edtf: 1852
  death_edtf: 1920
`;
    const parsed = parsePeopleYaml(rawYaml);
    expect(parsed[0]?.birth_edtf).toBe('1852');
    expect(parsed[0]?.death_edtf).toBe('1920');

    expect(() =>
      parseKinloomConfigYaml(`
site:
  title: Bad Accent
  familyName: Test
  gedcomSourceName: TEST_ARCHIVE
theme:
  accent: not-a-hex
`)
    ).toThrow();
  });

  it('property: YAML serialization is idempotent for arbitrary valid RawPerson lists', async () => {
    const personArb = fc.record({
      id: fc.stringMatching(/^per_[a-z]{3,8}$/),
      slug: fc.stringMatching(/^[a-z]{3,8}$/),
      full_name: fc.stringMatching(/^[A-Za-z0-9 .,'"-]{1,25}$/),
      given_name: fc.stringMatching(/^[A-Za-z0-9 .,'"-]{1,15}$/),
      surname: fc.stringMatching(/^[A-Za-z0-9 .,'"-]{1,15}$/),
      alt_names: fc.array(fc.stringMatching(/^[A-Za-z ]{2,15}$/), { maxLength: 3 }),
      sex: fc.constantFrom('M', 'F', 'U'),
      is_living: fc.boolean(),
      lineage_group: fc.constantFrom('ancestor', 'descendant', 'extended'),
      birth_edtf: fc.constantFrom('', '1850', '1850-04-12', '1850~'),
      death_edtf: fc.constantFrom('', '1920', '1920-11-01'),
      portrait_url: fc.constantFrom(null, '/media/photos/a.jpg'),
    });

    await fc.assert(
      fc.property(fc.array(personArb, { maxLength: 5 }), (people) => {
        const y1 = serializePeopleYaml(people, { sortById: true });
        const roundTripped = parsePeopleYaml(y1);
        const y2 = serializePeopleYaml(roundTripped, { sortById: true });
        expect(y2).toBe(y1);
      }),
      { numRuns: 50 }
    );
  });

  it('invokes onRawParsed with pre-Zod values (including unknown keys) and null for blank input across all six collections', () => {
    let rawPeople: unknown;
    const people = parsePeopleYaml(
      `- id: per_hook
  slug: hook-person
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  birth_date: 1890
`,
      {
        onRawParsed: (raw) => {
          rawPeople = raw;
        },
      }
    );
    expect(people).toHaveLength(1);
    expect('birth_date' in (people[0] ?? {})).toBe(false);
    expect(Array.isArray(rawPeople)).toBe(true);
    expect((rawPeople as Array<Record<string, unknown>>)[0]?.['birth_date']).toBe(1890);

    let rawEvents: unknown;
    parseEventsYaml(
      `- id: evt_hook
  title: Milestone
  scope: personal
  event_kind: point_event
  category: life_milestone
  edtf_date: "1900"
  summary: Summary
  extra_event_key: keep-in-raw
`,
      {
        onRawParsed: (raw) => {
          rawEvents = raw;
        },
      }
    );
    expect((rawEvents as Array<Record<string, unknown>>)[0]?.['extra_event_key']).toBe('keep-in-raw');

    let rawPlaces: unknown;
    parsePlacesYaml(
      `- id: plc_hook
  slug: oak-town
  name: Oak Town
  full_name: Oak Town, Ohio
  place_type: town
  parent_id: null
  lat: 40.1
  lng: -82.5
  latitude: 40.1
`,
      {
        onRawParsed: (raw) => {
          rawPlaces = raw;
        },
      }
    );
    expect((rawPlaces as Array<Record<string, unknown>>)[0]?.['latitude']).toBe(40.1);

    let rawSources: unknown;
    parseSourcesYaml(
      `- id: src_hook
  citation: 1900 Census
  source_type: census
  link: https://archive.example.com/1900
`,
      {
        onRawParsed: (raw) => {
          rawSources = raw;
        },
      }
    );
    expect((rawSources as Array<Record<string, unknown>>)[0]?.['link']).toBe(
      'https://archive.example.com/1900'
    );

    let rawMedia: unknown;
    parseMediaYaml(
      `- id: med_hook
  kind: document_scan
  file: /media/scan.png
  caption: Scan
  path: /media/old.png
`,
      {
        onRawParsed: (raw) => {
          rawMedia = raw;
        },
      }
    );
    expect((rawMedia as Array<Record<string, unknown>>)[0]?.['path']).toBe('/media/old.png');

    let rawNarratives: unknown;
    parseNarrativesYaml(
      `- id: nar_hook
  slug: story-hook
  title: Story
  body_md: Body
  markdown: extra
`,
      {
        onRawParsed: (raw) => {
          rawNarratives = raw;
        },
      }
    );
    expect((rawNarratives as Array<Record<string, unknown>>)[0]?.['markdown']).toBe('extra');

    const blankCaptures: unknown[] = [];
    expect(parsePeopleYaml('', { onRawParsed: (raw) => blankCaptures.push(raw) })).toEqual([]);
    expect(parseEventsYaml('   \n\t  ', { onRawParsed: (raw) => blankCaptures.push(raw) })).toEqual([]);
    expect(
      parseNarrativesYaml('# comment only\n', { onRawParsed: (raw) => blankCaptures.push(raw) })
    ).toEqual([]);
    expect(blankCaptures).toEqual([null, null, null]);

    // When onRawParsed is provided, parseListYamlFast must not alias parsed output with raw input.
    let rawClean: unknown;
    const cleanPeople = parsePeopleYaml(
      `- id: per_no_alias
  slug: no-alias
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  alt_names:
    - S. Jones
  sex: U
  is_living: false
  lineage_group: ancestor
  birth_edtf: "1850"
  death_edtf: "1920"
  portrait_url: null
`,
      {
        onRawParsed: (raw) => {
          rawClean = raw;
        },
      }
    );
    cleanPeople[0]?.alt_names.push('Mutated');
    if (cleanPeople[0]) {
      cleanPeople[0].full_name = 'Mutated Name';
    }
    const rawCleanRow = (rawClean as Array<Record<string, unknown>>)[0];
    expect(rawCleanRow?.['full_name']).toBe('Sidney Jones');
    expect(rawCleanRow?.['alt_names']).toEqual(['S. Jones']);

    // onRawParsed still fires with the raw value before schema validation throws.
    let rawInvalid: unknown;
    expect(() =>
      parsePeopleYaml('not_an_array: true\n', {
        onRawParsed: (raw) => {
          rawInvalid = raw;
        },
      })
    ).toThrow();
    expect(rawInvalid).toEqual({ not_an_array: true });

    // Invalid YAML syntax does not invoke onRawParsed.
    let calledOnSyntaxError = false;
    expect(() =>
      parsePeopleYaml(':\n  - [unclosed', {
        onRawParsed: () => {
          calledOnSyntaxError = true;
        },
      })
    ).toThrow();
    expect(calledOnSyntaxError).toBe(false);
  });

  it('fails closed to Zod validation on malformed canonical YAML inputs and preserves allowAliasedRaw unknown-key detection', () => {
    // Bare numeric literal in a non-EDTF string field must still fail Zod validation.
    expect(() =>
      parsePeopleYaml(
        '- id: per_num_name\n  slug: num-name\n  full_name: 12345\n  given_name: Sam\n  surname: Jones\n'
      )
    ).toThrow();

    // Disallowed javascript: URI scheme in portrait_url / media file must fail Zod validation.
    expect(() =>
      parsePeopleYaml(
        '- id: per_xss\n  slug: xss\n  full_name: Alex Garcia\n  given_name: Alex\n  surname: Garcia\n  portrait_url: "javascript:alert(1)"\n'
      )
    ).toThrow();
    expect(() =>
      parseMediaYaml('- id: med_xss\n  kind: portrait\n  file: "javascript:alert(1)"\n  caption: Unsafe\n')
    ).toThrow();

    // Duplicate keys in canonical YAML must fall back and throw under js-yaml.
    expect(() =>
      parseEventsYaml(
        '- id: evt_dup\n  title: First\n  title: Second\n  scope: personal\n  event_kind: point_event\n'
      )
    ).toThrow();

    // Out-of-range coordinates in places.yaml must still fail Zod validation.
    expect(() =>
      parsePlacesYaml(
        '- id: plc_bad\n  slug: bad\n  name: Bad\n  full_name: Bad\n  place_type: town\n  parent_id: null\n  lat: 91.5\n  lng: -82.0\n'
      )
    ).toThrow();

    // Unknown top-level keys must bypass the canonical fast path even when allowAliasedRaw is true.
    let capturedRaw: unknown;
    const parsedWithUnknown = parsePeopleYaml(
      '- id: per_unknown_key\n  slug: unknown-key\n  full_name: Zhang Wei\n  given_name: Zhang\n  surname: Wei\n  extra_typo_key: hello\n',
      {
        allowAliasedRaw: true,
        onRawParsed: (raw) => {
          capturedRaw = raw;
        },
      }
    );
    expect(parsedWithUnknown).toHaveLength(1);
    expect((capturedRaw as Array<Record<string, unknown>>)[0]?.['extra_typo_key']).toBe('hello');

    // Clean canonical YAML with allowAliasedRaw invokes onRawParsed with the parsed entries.
    let capturedClean: unknown;
    const cleanPlaces = parsePlacesYaml(
      '- id: plc_clean\n  slug: clean-town\n  name: Clean Town\n  full_name: Clean Town, Ohio\n  place_type: town\n  parent_id: null\n  lat: 40.25\n  lng: -82.75\n',
      {
        allowAliasedRaw: true,
        onRawParsed: (raw) => {
          capturedClean = raw;
        },
      }
    );
    expect(capturedClean).toBe(cleanPlaces);
    expect(cleanPlaces[0]?.lat).toBe(40.25);
  });

  it('preserves canonical quoting and key ordering across edge-case scalars, multi-shape sequences, and large key orders', () => {
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto['z'] = 'last';
    nullProto['a'] = 'first';
    nullProto['skipped'] = undefined;

    const rows = [
      {
        id: 'row_1',
        title: '1890 Cedar County Directory Listing',
        edtf_date: '1890-04-12',
        bare_year: '1890',
        hex_token: '0x1f',
        keyword_str: 'true',
        c1_control: 'alpha\u0080beta',
        long_c1: 'aaaaaaaaaaaaaaaaaaaaaaaa\u0080',
        long_safe: 'This prose summary exceeds sixteen characters and stays unquoted.',
        empty_nested: { gone: undefined },
        meta: { b: 2, a: 1 },
        extra_flag: true,
      },
      {
        title: 'Second shape out of order',
        id: 'row_2',
        edtf_date: '1890~',
        bare_year: '.5',
        hex_token: '0b10_1',
        keyword_str: 'Null',
        c1_control: 'a😀b',
        long_c1: 'aaaaaaaaaaaaaaaaaaaaaaaa:colon',
        long_safe: 'a'.repeat(100),
        empty_nested: nullProto,
        meta: { c: 3, a: 1, b: 2 },
        extra_a: 'alpha',
        extra_b: 'beta',
      },
      {
        id: 'row_3',
        title: 'Third shape with undefined',
        optional_undef: undefined,
        meta: { d: 4, b: 2, c: 3, a: 1 },
      },
    ];

    const yaml = stringifyYaml(rows, {
      preferredKeyOrder: ['id', 'title', 'edtf_date', 'bare_year', 'hex_token', 'keyword_str'],
    });
    expect(yaml).toContain('title: 1890 Cedar County Directory Listing\n');
    expect(yaml).toContain('edtf_date: 1890-04-12\n');
    expect(yaml).toContain('bare_year: "1890"\n');
    expect(yaml).toContain('hex_token: "0x1f"\n');
    expect(yaml).toContain('keyword_str: "true"\n');
    expect(yaml).toContain('c1_control: "alpha\u0080beta"\n');
    expect(yaml).toContain('long_c1: "aaaaaaaaaaaaaaaaaaaaaaaa\u0080"\n');
    expect(yaml).toContain('empty_nested: {}\n');
    expect(yaml).toContain('long_safe: This prose summary exceeds sixteen characters and stays unquoted.\n');

    const roundTripped = parseYaml(yaml) as Array<Record<string, unknown>>;
    expect(roundTripped).toHaveLength(3);
    expect(roundTripped[0]?.['bare_year']).toBe('1890');
    expect(roundTripped[0]?.['c1_control']).toBe('alpha\u0080beta');
    expect(roundTripped[0]?.['empty_nested']).toEqual({});
    expect(roundTripped[1]?.['empty_nested']).toEqual({ a: 'first', z: 'last' });
    expect(roundTripped[2]?.['meta']).toEqual({ a: 1, b: 2, c: 3, d: 4 });
    expect(
      stringifyYaml(roundTripped, {
        preferredKeyOrder: ['id', 'title', 'edtf_date', 'bare_year', 'hex_token', 'keyword_str'],
      })
    ).toBe(yaml);

    // > 30 preferred keys exercises the non-bitmask fallback path deterministically.
    const largeOrder = Array.from({ length: 34 }, (_, i) => `field_${String(i).padStart(2, '0')}`);
    const largeObj: Record<string, string> = { extra_z: 'z', extra_a: 'a' };
    for (let i = 33; i >= 0; i -= 2) {
      largeObj[`field_${String(i).padStart(2, '0')}`] = `v${i}`;
    }
    const largeYaml = stringifyYaml([largeObj], { preferredKeyOrder: largeOrder });
    expect(parseYaml(largeYaml)).toEqual([largeObj]);
    expect(largeYaml.indexOf('field_01:')).toBeLessThan(largeYaml.indexOf('field_33:'));
    expect(largeYaml.indexOf('field_33:')).toBeLessThan(largeYaml.indexOf('extra_a:'));
    expect(largeYaml.indexOf('extra_a:')).toBeLessThan(largeYaml.indexOf('extra_z:'));
  });

  it('marks canonical fast-parsed collections as schema-key verified and leaves fallback arrays unmarked', () => {
    const events: RawEvent[] = [
      {
        id: 'evt_canon_1',
        title: 'Birth of Sidney Jones',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1850-05-01',
        place_id: 'plc_oak',
        summary: 'Born in Oak Town.',
        participants: [{ person_id: 'per_sidney', role: 'principal' }],
        sources: [{ source_id: 'src_1', confidence: 'high', citation_detail: 'Page 4' }],
        has_primary_source: true,
      },
      {
        id: 'evt_canon_2',
        title: 'Census of Sidney Jones',
        scope: 'family',
        event_kind: 'residence_anchor',
        category: 'census',
        edtf_date: '1870-06-01',
        place_id: 'plc_oak',
        summary: 'Enumerated in Oak Town.',
        participants: [{ person_id: 'per_sidney', role: 'head' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
        has_primary_source: true,
      },
    ];
    const canonicalYaml = serializeEventsYaml(events, { sortById: true });
    let capturedCanonical: unknown;
    const parsedCanonical = parseEventsYaml(canonicalYaml, {
      allowAliasedRaw: true,
      onRawParsed: (raw) => {
        capturedCanonical = raw;
      },
    });
    expect(parsedCanonical).toEqual(events);
    expect(isCanonicalVerifiedCollection(parsedCanonical)).toBe(true);
    expect(isCanonicalVerifiedCollection(capturedCanonical)).toBe(true);

    const yamlWithUnknownKey = `${canonicalYaml.trimEnd()}\n  legacy_extra_field: unexpected\n`;
    let capturedFallback: unknown;
    const parsedFallback = parseEventsYaml(yamlWithUnknownKey, {
      allowAliasedRaw: true,
      onRawParsed: (raw) => {
        capturedFallback = raw;
      },
    });
    expect(isCanonicalVerifiedCollection(parsedFallback)).toBe(false);
    expect(isCanonicalVerifiedCollection(capturedFallback)).toBe(false);
  });

  it('maintains byte-for-byte parity for fast event serialization and parsing across mixed shapes and edge-case scalars', () => {
    const mixedEvents: RawEvent[] = [
      {
        id: 'evt_mix_1',
        title: 'Birth of Zhang Wei',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1850-05-01',
        place_id: 'plc_oak',
        summary: 'Recorded in parish book#12.',
        participants: [{ person_id: 'per_zhang', role: 'principal' }],
        sources: [{ source_id: 'src_1', confidence: 'high', citation_detail: 'Folio 4' }],
        has_primary_source: true,
      },
      {
        id: 'evt_mix_2',
        title: '123e-4 scientific edge and 1850~ date',
        scope: 'family',
        event_kind: 'residence_anchor',
        category: null,
        edtf_date: '1850~',
        place_id: null,
        summary: 'Note: contains colon and https://example.com#ref',
        participants: [],
        sources: [{ source_id: 'src_2', confidence: 'medium', citation_detail: null }],
        has_primary_source: false,
      },
      {
        id: 'evt_mix_3',
        title: '1234',
        scope: 'local',
        event_kind: 'context_span',
        edtf_date: '1860/1865',
        place_id: 'plc_oak',
        summary: 'Event with alternate dates and source_url.',
        alternate_dates: [{ edtf_date: '1861', source_id: 'src_1', note: 'County tax roll' }],
        source_url: 'https://example.org/rolls/1860#p2',
        participants: [
          { person_id: 'per_zhang', role: 'head' },
          { person_id: 'per_alex', role: 'resident' },
        ],
        sources: [{ source_id: 'src_1', confidence: 'low' }],
      },
    ];

    const fastYaml = serializeEventsYaml(mixedEvents, { sortById: true });
    const genericYaml = stringifyYaml(mixedEvents, {
      preferredKeyOrder: [
        'id',
        'title',
        'scope',
        'event_kind',
        'category',
        'edtf_date',
        'alternate_dates',
        'alternate_places',
        'fact_conflicts',
        'place_id',
        'place_precision',
        'summary',
        'severity_rank',
        'weather_metrics',
        'source_url',
        'photo_url',
        'photo_placeholder_caption',
        'participants',
        'sources',
        'extensions',
      ],
    });
    expect(fastYaml).toBe(genericYaml);

    const reparsed = parseEventsYaml(fastYaml);
    expect(reparsed).toEqual(mixedEvents);
    expect(isCanonicalVerifiedCollection(reparsed)).toBe(true);

    // Inline comment (` #`) must still fail closed out of the canonical fast path.
    const withInlineComment = `${fastYaml.replace('Folio 4', 'Folio 4 # inline comment')}`;
    const parsedComment = parseEventsYaml(withInlineComment);
    expect(isCanonicalVerifiedCollection(parsedComment)).toBe(false);
    expect(parsedComment[0]?.sources[0]?.citation_detail).toBe('Folio 4');
  });

  it('round-trips js-yaml Core Schema fallback across non-finite numbers, Dates, multiline strings, tabs, special chars, and Unicode', () => {
    const shared = { code: 'A-1', label: 'Shared Leaf' };
    const fallbackDoc = {
      z_last: 'ordered-last',
      id: 'fallback_1',
      non_finite: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0],
      recorded_at: new Date('1880-06-01T12:00:00.000Z'),
      invalid_date: new Date(Number.NaN),
      multiline_clip: 'Line one\nLine two\n  indented\n',
      multiline_strip: 'No trailing newline\nSecond line',
      multiline_keep: 'Trailing blanks\n\n',
      tabs_and_specials: 'col1\tcol2\nkey: value # comment [a] {b} "q" \'s\'',
      yaml_keywords: [true, false, null, 'true', 'false', 'null', '~', 'yes', 'no', '1850', '0x1f'],
      empty_arr: [],
      empty_obj: {},
      unicode: 'Café résumé — 日本語 👨‍👩‍👧‍👦',
      c1_control: 'alpha\u0080beta',
      ref_a: shared,
      ref_b: shared,
    };

    const emitted = stringifyYaml(fallbackDoc, { preferredKeyOrder: ['id', 'recorded_at'] });
    expect(emitted.indexOf('id:')).toBeLessThan(emitted.indexOf('recorded_at:'));
    expect(emitted.indexOf('recorded_at:')).toBeLessThan(emitted.indexOf('c1_control:'));
    expect(emitted.indexOf('c1_control:')).toBeLessThan(emitted.indexOf('z_last:'));
    expect(emitted).not.toContain('&ref');
    expect(emitted).not.toContain('*ref');
    expect(emitted).toContain('.nan');
    expect(emitted).toContain('.inf');
    expect(emitted).toContain('-.inf');

    const reparsed = parseYaml(emitted) as Record<string, unknown>;
    expect(reparsed['id']).toBe('fallback_1');
    expect(reparsed['recorded_at']).toBe('1880-06-01T12:00:00.000Z');
    expect(reparsed['invalid_date']).toBeNull();
    expect(reparsed['multiline_clip']).toBe('Line one\nLine two\n  indented\n');
    expect(reparsed['multiline_strip']).toBe('No trailing newline\nSecond line');
    expect(reparsed['multiline_keep']).toBe('Trailing blanks\n\n');
    expect(reparsed['tabs_and_specials']).toBe('col1\tcol2\nkey: value # comment [a] {b} "q" \'s\'');
    expect(reparsed['yaml_keywords']).toEqual([
      true,
      false,
      null,
      'true',
      'false',
      'null',
      '~',
      'yes',
      'no',
      '1850',
      '0x1f',
    ]);
    expect(reparsed['empty_arr']).toEqual([]);
    expect(reparsed['empty_obj']).toEqual({});
    expect(reparsed['unicode']).toBe('Café résumé — 日本語 👨‍👩‍👧‍👦');
    expect(reparsed['c1_control']).toBe('alpha\u0080beta');
    expect(reparsed['ref_a']).toEqual(shared);
    expect(reparsed['ref_b']).toEqual(shared);

    const nums = reparsed['non_finite'] as number[];
    expect(Number.isNaN(nums[0])).toBe(true);
    expect(nums[1]).toBe(Number.POSITIVE_INFINITY);
    expect(nums[2]).toBe(Number.NEGATIVE_INFINITY);
    expect(Object.is(nums[3], -0)).toBe(true);

    // Idempotent second serialization through the fallback path
    expect(stringifyYaml(reparsed, { preferredKeyOrder: ['id', 'recorded_at'] })).toBe(emitted);
    expect(stringifyYaml(Number.NaN)).toBe('.nan\n');
    expect(stringifyYaml(Number.POSITIVE_INFINITY)).toBe('.inf\n');
    expect(stringifyYaml(Number.NEGATIVE_INFINITY)).toBe('-.inf\n');
    expect(stringifyYaml(-0)).toBe('-0.0\n');
    expect(stringifyYaml(undefined)).toBe('');
  });
});
