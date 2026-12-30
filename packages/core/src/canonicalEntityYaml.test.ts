import { describe, expect, it } from 'vitest';
import {
  isCanonicalVerifiedCollection,
  tryParseCanonicalEventsYaml,
  tryParseCanonicalKinshipYaml,
  tryParseCanonicalMediaYaml,
  tryParseCanonicalNarrativesYaml,
  tryParseCanonicalPeopleYaml,
  tryParseCanonicalPlacesYaml,
  tryParseCanonicalSourcesYaml,
} from './canonicalEntityYaml.js';

describe('canonicalEntityYaml fail-closed parsers', () => {
  it('rejects empty, non-sequence, document-marker, tab, CRLF, and inline-comment inputs across parsers', () => {
    const rejectedInputs = [
      '',
      'id: not_a_list\n',
      '---\n- id: src_1\n  citation: Census\n  source_type: census\n',
      '- id: src_1\n\tcitation: Census\n  source_type: census\n',
      '- id: src_1\r\n  citation: Census\r\n  source_type: census\r\n',
      '- id: src_1 # inline comment\n  citation: Census\n  source_type: census\n',
    ];
    for (const raw of rejectedInputs) {
      expect(tryParseCanonicalEventsYaml(raw)).toBeNull();
      expect(tryParseCanonicalPeopleYaml(raw)).toBeNull();
      expect(tryParseCanonicalPlacesYaml(raw)).toBeNull();
      expect(tryParseCanonicalSourcesYaml(raw)).toBeNull();
      expect(tryParseCanonicalKinshipYaml(raw)).toBeNull();
      expect(tryParseCanonicalMediaYaml(raw)).toBeNull();
      expect(tryParseCanonicalNarrativesYaml(raw)).toBeNull();
    }
    expect(isCanonicalVerifiedCollection([])).toBe(false);
    expect(isCanonicalVerifiedCollection(null)).toBe(false);
  });

  it('validates scalar decoding edge cases including quotes, escapes, colons, keywords, non-ASCII, and EDTF dates', () => {
    // Non-ASCII initial char, unspaced '#' inside URL, escaped double quotes, and 4/5-char non-keywords
    const validSources = tryParseCanonicalSourcesYaml(
      [
        '- id: src_unicode',
        '  citation: "Line 1\\nLine 2 \\"quoted\\" \\u00e9"',
        '  source_type: name',
        '  author: Élodie Mercer',
        '  publisher: Town',
        '  repository: Front',
        '  url: https://archive.example.com/record#page1',
        '- id: src_non_kw',
        '  citation: "plain double quoted"',
        '  source_type: 1890s',
        '  author: Name',
        '  publisher: town',
        '  repository: front',
      ].join('\n')
    );
    expect(validSources).toEqual([
      {
        id: 'src_unicode',
        citation: 'Line 1\nLine 2 "quoted" é',
        source_type: 'name',
        author: 'Élodie Mercer',
        publisher: 'Town',
        repository: 'Front',
        url: 'https://archive.example.com/record#page1',
      },
      {
        id: 'src_non_kw',
        citation: 'plain double quoted',
        source_type: '1890s',
        author: 'Name',
        publisher: 'town',
        repository: 'front',
      },
    ]);
    expect(isCanonicalVerifiedCollection(validSources)).toBe(true);

    // Every rejected scalar form must return null (fail-closed)
    const badCitations = [
      '',
      ' leading',
      'trailing ',
      '"unclosed',
      '"',
      '"raw " inside"',
      '"ctrl\u0007char"',
      '"bad\\qescape"',
      "'single-quoted'",
      '|',
      '>',
      '&anchor',
      '*alias',
      '!tag',
      '%directive',
      '@reserved',
      '`backtick`',
      '? question',
      '[flow]',
      '{flow: 1}',
      '1890: colon in numeric start',
      '1890:',
      'plain: colon in text',
      'plain:',
      '~',
      'null',
      'Null',
      'NULL',
      'true',
      'True',
      'TRUE',
      'false',
      'False',
      'FALSE',
      '42',
      '-3.14',
      '0x10',
      '0o77',
      '.nan',
      '.inf',
      '+.inf',
      '-.inf',
    ];
    for (const citation of badCitations) {
      const yaml = `- id: src_bad\n  citation: ${citation}\n  source_type: census\n`;
      expect(tryParseCanonicalSourcesYaml(yaml), `citation=${JSON.stringify(citation)}`).toBeNull();
    }
  });

  it('parses canonical events across straight-line fast path, general dispatch loop, all enums, and nested blocks', () => {
    // Fast path: all scopes, kinds, common categories, common roles, confidences, empty & single blocks, EOF without newline
    const fastEventsYaml = [
      '- id: evt_fast_1',
      '  title: Birth of Arthur Alder',
      '  scope: personal',
      '  event_kind: point_event',
      '  category: birth',
      '  edtf_date: 1850-04-12',
      '  place_id: plc_1',
      '  summary: Born in Oak County.',
      '  participants:',
      '    - person_id: per_1',
      '      role: principal',
      '  sources:',
      '    - citation_detail: Page 12',
      '      confidence: high',
      '      source_id: src_1',
      '  has_primary_source: true',
      '- id: evt_fast_2',
      '  title: Census Enumeration',
      '  scope: family',
      '  event_kind: residence_anchor',
      '  category: census',
      '  edtf_date: 1880~',
      '  place_id: null',
      '  summary: Enumerated in township.',
      '  participants:',
      '    - person_id: per_1',
      '      role: head',
      '  sources:',
      '    - confidence: medium',
      '      source_id: src_2',
      '  has_primary_source: false',
      '- id: evt_fast_3',
      '  title: Regional Context',
      '  scope: local',
      '  event_kind: context_span',
      '  category: null',
      '  edtf_date: 1890/1895',
      '  place_id: plc_1',
      '  summary: Local flood.',
      '  participants: []',
      '  sources: []',
      '  has_primary_source: true',
      '- id: evt_fast_4',
      '  title: State Milestone',
      '  scope: state',
      '  event_kind: point_event',
      '  category: residence',
      '  edtf_date: "1900"',
      '  place_id: null',
      '  summary: State charter.',
      '  participants:',
      '    - person_id: per_1',
      '      role: resident',
      '  sources:',
      '    - citation_detail: null',
      '      confidence: low',
      '      source_id: src_1',
      '  has_primary_source: false',
    ].join('\n');

    const fastEvents = tryParseCanonicalEventsYaml(fastEventsYaml);
    expect(fastEvents).toHaveLength(4);
    expect(fastEvents?.[0]?.category).toBe('birth');
    expect(fastEvents?.[0]?.sources).toEqual([
      { source_id: 'src_1', confidence: 'high', citation_detail: 'Page 12' },
    ]);
    expect(fastEvents?.[1]?.sources).toEqual([{ source_id: 'src_2', confidence: 'medium' }]);
    expect(fastEvents?.[2]?.category).toBeNull();
    expect(fastEvents?.[2]?.participants).toEqual([]);
    expect(fastEvents?.[2]?.sources).toEqual([]);
    expect(fastEvents?.[3]?.sources).toEqual([
      { source_id: 'src_1', confidence: 'low', citation_detail: null },
    ]);

    // General loop: non-canonical key order, optional fields, multi participants/sources, alternate_dates, all categories/roles/scopes
    const generalEventsYaml = [
      '- id: evt_gen_1',
      '  scope: national',
      '  title: Marriage & Homestead',
      '  event_kind: point_event',
      '  category: marriage',
      '  edtf_date: null',
      '  place_id: plc_1',
      '  place_precision: county',
      '  summary: null',
      '  source_url: https://archive.example.com/marriage',
      '  photo_url: /media/marriage.jpg',
      '  photo_placeholder_caption: Ceremony photo',
      '  participants:',
      '    - role: spouse',
      '      person_id: per_1',
      '    - person_id: per_2',
      '      role: attendee',
      '    - person_id: per_3',
      '      role: witness',
      '  sources:',
      '    - source_id: src_1',
      '      confidence: high',
      '      citation_detail: Vol 1',
      '      claimed_date: "1892"',
      '      scan_url: /media/scan1.jpg',
      '      scan_title: Register 1',
      '    - source_id: src_2',
      '      confidence: low',
      '      citation_detail: null',
      '  alternate_dates:',
      '    - edtf_date: "1893"',
      '      source_id: src_2',
      '      note: Family Bible',
      '    - source_id: src_1',
      '      edtf_date: null',
      '      note: null',
      '  has_primary_source: true',
      '- id: evt_gen_2',
      '  title: Global Note',
      '  scope: global',
      '  event_kind: context_span',
      '  category: death',
      '  edtf_date: "1918"',
      '  place_id: null',
      '  summary: Global event.',
      '  participants: []',
      '  sources: []',
      '  alternate_dates:',
      '    - source_id: src_1',
      '  has_primary_source: false',
      '- id: evt_gen_3',
      '  scope: personal',
      '  title: Milestone',
      '  event_kind: point_event',
      '  category: milestone',
      '  participants: []',
      '  sources: []',
      '- id: evt_gen_4',
      '  scope: personal',
      '  title: Life Milestone',
      '  event_kind: point_event',
      '  category: life_milestone',
      '- id: evt_gen_5',
      '  scope: personal',
      '  title: Custom Category',
      '  event_kind: point_event',
      '  category: null',
      '  edtf_date: "1920"',
    ].join('\n');

    const generalEvents = tryParseCanonicalEventsYaml(generalEventsYaml);
    expect(generalEvents).toHaveLength(5);
    expect(generalEvents?.[0]).toEqual({
      id: 'evt_gen_1',
      title: 'Marriage & Homestead',
      scope: 'national',
      event_kind: 'point_event',
      edtf_date: '',
      place_id: 'plc_1',
      summary: '',
      participants: [
        { person_id: 'per_1', role: 'spouse' },
        { person_id: 'per_2', role: 'attendee' },
        { person_id: 'per_3', role: 'witness' },
      ],
      sources: [
        {
          source_id: 'src_1',
          confidence: 'high',
          citation_detail: 'Vol 1',
          claimed_date: '1892',
          scan_url: '/media/scan1.jpg',
          scan_title: 'Register 1',
        },
        {
          source_id: 'src_2',
          confidence: 'low',
          citation_detail: null,
        },
      ],
      category: 'marriage',
      alternate_dates: [
        { edtf_date: '1893', source_id: 'src_2', note: 'Family Bible' },
        { edtf_date: '', source_id: 'src_1', note: '' },
      ],
      place_precision: 'county',
      source_url: 'https://archive.example.com/marriage',
      photo_url: '/media/marriage.jpg',
      photo_placeholder_caption: 'Ceremony photo',
      has_primary_source: true,
    });
    expect(generalEvents?.[1]?.alternate_dates).toEqual([{ edtf_date: '', source_id: 'src_1', note: '' }]);
    expect(generalEvents?.[2]?.category).toBe('milestone');
    expect(generalEvents?.[3]?.category).toBe('life_milestone');
    expect(generalEvents?.[4]?.category).toBeNull();
  });

  it('rejects malformed events across straight-line fast path, general loop, participants, sources, and alternate_dates', () => {
    const badEvents = [
      // Missing/invalid id
      '- title: No ID\n  scope: personal\n  event_kind: point_event\n',
      '- id: ""\n  title: Empty ID\n  scope: personal\n  event_kind: point_event\n',
      // Fast path value failures
      '- id: e1\n  title: 123\n  scope: personal\n  event_kind: point_event\n',
      '- id: e1\n  title: Ok\n  scope: cosmic\n  event_kind: point_event\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: bogus\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: true\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: 1850\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: 123\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: 123\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants:\n    - person_id: ""\n      role: head\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants:\n    - person_id: per_1\n      role: ""\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources:\n    - citation_detail: 123\n      confidence: high\n      source_id: src_1\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources:\n    - citation_detail: Page 1\n      confidence: bogus\n      source_id: src_1\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources:\n    - citation_detail: Page 1\n      confidence: high\n      source_id: ""\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources:\n    - confidence: bogus\n      source_id: src_1\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources:\n    - confidence: high\n      source_id: ""\n',
      '- id: e1\n  title: Ok\n  scope: personal\n  event_kind: point_event\n  category: birth\n  edtf_date: "1850"\n  place_id: null\n  summary: Ok\n  participants: []\n  sources: []\n  has_primary_source: yes\n',
      // Indentation / unknown / missing required / duplicates in general loop
      '- id: e1\n bad: indent\n',
      '- id: e1\n   extra: indent\n',
      '- id: e1\n  - dash: bad\n',
      '- id: e1\n  scope: personal\n  title: Ok\n',
      '- id: e1\n  scope: personal\n  scope: family\n  title: Ok\n  event_kind: point_event\n',
      '- id: e1\n  scope: cosmic\n  title: Ok\n  event_kind: point_event\n',
      '- id: e1\n  scope: personal\n  title: 123\n  event_kind: point_event\n',
      '- id: e1\n  scope: personal\n  title: A\n  title: B\n  event_kind: point_event\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: bad\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  event_kind: context_span\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  edtf_date: 1890\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  edtf_date: "1890"\n  edtf_date: "1891"\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  summary: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  summary: A\n  summary: B\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources: invalid\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources: []\n  sources: []\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  source_url: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  source_url: null\n  source_url: null\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  s_unknown: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  e_unknown: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  category: true\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  category: birth\n  category: death\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  place_id: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  place_id: null\n  place_id: null\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants: invalid\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants: []\n  participants: []\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  place_precision: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  place_precision: null\n  place_precision: null\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  photo_url: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  photo_url: null\n  photo_url: null\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  photo_placeholder_caption: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  photo_placeholder_caption: null\n  photo_placeholder_caption: null\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  p_unknown: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  has_primary_source: yes\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  has_primary_source: true\n  has_primary_source: false\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  unknown_key: x\n',
      // Participant block failures
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    bad: line\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n       bad_indent: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n      person_id: per_2\n      role: head\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: ""\n      role: head\n    - person_id: per_2\n      role: spouse\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n      role: head\n      role: spouse\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n      role: ""\n    - person_id: per_2\n      role: spouse\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n      extra: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  participants:\n    - person_id: per_1\n',
      // Sources block failures
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    bad: line\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n       bad_indent: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      source_id: src_2\n      confidence: high\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: ""\n      confidence: high\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      confidence: low\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: bogus\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      citation_detail: a\n      citation_detail: b\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      citation_detail: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      claimed_date: a\n      claimed_date: b\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      claimed_date: 1890\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      scan_url: a\n      scan_url: b\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      scan_url: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      scan_title: a\n      scan_title: b\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      scan_title: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n      confidence: high\n      unknown: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  sources:\n    - source_id: src_1\n',
      // alternate_dates block failures
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n  alternate_dates:\n    - source_id: s2\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    bad: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n       bad_indent: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - edtf_date: "1890"\n      edtf_date: "1891"\n      source_id: s1\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - edtf_date: 1890\n      source_id: s1\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n      source_id: s2\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: ""\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n      note: a\n      note: b\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n      note: 123\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - source_id: s1\n      unknown: x\n',
      '- id: e1\n  scope: personal\n  title: Ok\n  event_kind: point_event\n  alternate_dates:\n    - edtf_date: "1890"\n',
    ];
    for (const raw of badEvents) {
      expect(tryParseCanonicalEventsYaml(raw), raw).toBeNull();
    }
  });

  it('parses canonical people with all fields, lineage groups, pronunciation blocks, and rejects malformed records', () => {
    const validPeopleYaml = [
      '- id: per_1',
      '  slug: clara-alder',
      '  full_name: Clara Alder',
      '  given_name: Clara',
      '  surname: Alder',
      '  alt_names:',
      '    - Clara M. Alder',
      '    - ""',
      '  sex: F',
      '  is_living: false',
      '  lineage_group: direct_ancestor',
      '  branch: alder',
      '  birth_edtf: 1880-04-12',
      '  death_edtf: null',
      '  portrait_url: /media/clara.jpg',
      '  pronunciation:',
      '    ipa: /alder/',
      '    phonetic: AL-der',
      '    source_label: Family Notes',
      '    language: en',
      '    region: Midwest',
      '    note: Stress first syllable',
      '    audio_url: /audio/alder.mp3',
      '    source_url: https://archive.example.com/alder',
      '  has_primary_source: true',
      '- id: per_2',
      '  slug: sidney-jones',
      '  gedcom_xref: "@I2@"',
      '  full_name: Sidney Jones',
      '  given_name: Sidney',
      '  surname: Jones',
      '  alt_names: []',
      '  sex: U',
      '  is_living: true',
      '  lineage_group: collateral',
      '  branch: jones',
      '  birth_edtf: null',
      '  death_edtf: ""',
      '  portrait_url: null',
      '  thumb_url: /media/sidney-thumb.jpg',
      '  pronunciation: null',
      '  has_primary_source: false',
      '- id: per_3',
      '  slug: alex-garcia',
      '  full_name: Alex Garcia',
      '  given_name: Alex',
      '  surname: Garcia',
      '  sex: NB',
      '  lineage_group: spouse_in_law',
      '  branch: garcia',
      '  has_primary_source: true',
      '- id: per_4',
      '  slug: zhang-wei',
      '  full_name: Zhang Wei',
      '  given_name: Wei',
      '  surname: Zhang',
      '  sex: M',
      '  lineage_group: pivot_ancestor',
      '- id: per_5',
      '  slug: extended-member',
      '  full_name: Morgan Lee',
      '  given_name: Morgan',
      '  surname: Lee',
      '  lineage_group: extended',
      '- id: per_6',
      '  slug: ancestor-member',
      '  full_name: Robin Vance',
      '  given_name: Robin',
      '  surname: Vance',
      '  lineage_group: ancestor',
      '- id: per_7',
      '  slug: custom-group',
      '  full_name: Taylor Reed',
      '  given_name: Taylor',
      '  surname: Reed',
      '  lineage_group: custom_line',
    ].join('\n');

    const people = tryParseCanonicalPeopleYaml(validPeopleYaml);
    expect(people).toHaveLength(7);
    expect(people?.[0]?.pronunciation).toEqual({
      ipa: '/alder/',
      phonetic: 'AL-der',
      source_label: 'Family Notes',
      language: 'en',
      region: 'Midwest',
      note: 'Stress first syllable',
      audio_url: '/audio/alder.mp3',
      source_url: 'https://archive.example.com/alder',
    });
    expect(people?.[1]?.gedcom_xref).toBe('@I2@');
    expect(people?.[1]?.thumb_url).toBe('/media/sidney-thumb.jpg');
    expect(people?.[1]?.pronunciation).toBeNull();
    expect(people?.[2]?.sex).toBe('NB');
    expect(people?.[2]?.lineage_group).toBe('spouse_in_law');
    expect(people?.[3]?.lineage_group).toBe('pivot_ancestor');
    expect(people?.[6]?.lineage_group).toBe('custom_line');

    const base = '- id: p1\n  slug: p1\n  full_name: Sidney Jones\n  given_name: Sidney\n  surname: Jones\n';
    const badPeople = [
      '- slug: no-id\n  full_name: A\n  given_name: A\n  surname: B\n',
      '- id: ""\n  slug: p1\n  full_name: A\n  given_name: A\n  surname: B\n',
      '- id: p1\n bad: x\n',
      '- id: p1\n   extra: x\n',
      '- id: p1\n  slug: p1\n  full_name: A\n', // missing given_name & surname
      `${base}  slug: dup\n`,
      '- id: p1\n  slug: ""\n  full_name: A\n  given_name: A\n  surname: B\n',
      `${base}  surname: dup\n`,
      '- id: p1\n  slug: p1\n  full_name: A\n  given_name: A\n  surname: 123\n',
      `${base}  sex: M\n  sex: F\n`,
      `${base}  sex: 123\n`,
      `${base}  s_unknown: x\n`,
      `${base}  full_name: dup\n`,
      '- id: p1\n  slug: p1\n  full_name: 123\n  given_name: A\n  surname: B\n',
      `${base}  given_name: dup\n`,
      '- id: p1\n  slug: p1\n  full_name: A\n  given_name: 123\n  surname: B\n',
      `${base}  gedcom_xref: a\n  gedcom_xref: b\n`,
      `${base}  gedcom_xref: 123\n`,
      `${base}  g_unknown: x\n`,
      `${base}  alt_names: []\n  alt_names: []\n`,
      `${base}  alt_names: invalid\n`,
      `${base}  alt_names:\n`,
      `${base}  alt_names:\n    bad: x\n`,
      `${base}  alt_names:\n    - 123\n`,
      `${base}  is_living: true\n  is_living: false\n`,
      `${base}  is_living: maybe\n`,
      `${base}  lineage_group: ancestor\n  lineage_group: extended\n`,
      `${base}  lineage_group: 123\n`,
      `${base}  branch: a\n  branch: b\n`,
      `${base}  branch: 123\n`,
      `${base}  birth_edtf: "1850"\n  birth_edtf: "1851"\n`,
      `${base}  birth_edtf: 1850\n`,
      `${base}  b_unknown: x\n`,
      `${base}  death_edtf: "1920"\n  death_edtf: "1921"\n`,
      `${base}  death_edtf: 1920\n`,
      `${base}  portrait_url: null\n  portrait_url: null\n`,
      `${base}  portrait_url: 123\n`,
      `${base}  portrait_url: "javascript:alert(1)"\n`,
      `${base}  pronunciation: null\n  pronunciation: null\n`,
      `${base}  pronunciation: invalid\n`,
      `${base}  pronunciation:\n`,
      `${base}  pronunciation:\n     bad: x\n`,
      `${base}  pronunciation:\n    - bad\n`,
      `${base}  pronunciation:\n    ipa: a\n    ipa: b\n`,
      `${base}  pronunciation:\n    ipa: ""\n`,
      `${base}  pronunciation:\n    phonetic: a\n    phonetic: b\n`,
      `${base}  pronunciation:\n    phonetic: ""\n`,
      `${base}  pronunciation:\n    source_label: a\n    source_label: b\n`,
      `${base}  pronunciation:\n    source_label: ""\n`,
      `${base}  pronunciation:\n    language: en\n    language: fr\n`,
      `${base}  pronunciation:\n    language: ""\n`,
      `${base}  pronunciation:\n    region: a\n    region: b\n`,
      `${base}  pronunciation:\n    region: ""\n`,
      `${base}  pronunciation:\n    note: a\n    note: b\n`,
      `${base}  pronunciation:\n    note: ""\n`,
      `${base}  pronunciation:\n    audio_url: a\n    audio_url: b\n`,
      `${base}  pronunciation:\n    audio_url: ""\n`,
      `${base}  pronunciation:\n    source_url: a\n    source_url: b\n`,
      `${base}  pronunciation:\n    source_url: ""\n`,
      `${base}  pronunciation:\n    unknown: x\n`,
      `${base}  p_unknown: x\n`,
      `${base}  thumb_url: null\n  thumb_url: null\n`,
      `${base}  thumb_url: 123\n`,
      `${base}  thumb_url: "javascript:alert(1)"\n`,
      `${base}  has_primary_source: true\n  has_primary_source: false\n`,
      `${base}  has_primary_source: yes\n`,
      `${base}  unknown: x\n`,
    ];
    for (const raw of badPeople) {
      expect(tryParseCanonicalPeopleYaml(raw), raw).toBeNull();
    }
  });

  it('parses canonical places, sources, kinship, media, and narratives across all fields and rejects malformed records', () => {
    // Places (all 5 place types + optional fields + pronunciation block and null)
    const places = tryParseCanonicalPlacesYaml(
      [
        '- id: pl_1',
        '  slug: usa',
        '  name: United States',
        '  full_name: United States',
        '  place_type: country',
        '  parent_id: null',
        '  lat: 39.8',
        '  lng: -98.5',
        '  summary: Country entry',
        '  photo_url: /media/usa.jpg',
        '  photo_caption: Map view',
        '  pronunciation:',
        '    phonetic: yoo-NY-tid',
        '  has_primary_source: true',
        '- id: pl_2',
        '  slug: ohio',
        '  name: Ohio',
        '  full_name: Ohio, USA',
        '  place_type: state',
        '  parent_id: pl_1',
        '  lat: 40.4',
        '  lng: -82.9',
        '  pronunciation: null',
        '- id: pl_3',
        '  slug: oak-county',
        '  name: Oak County',
        '  full_name: Oak County, Ohio',
        '  place_type: county',
        '  parent_id: pl_2',
        '  lat: 40.2',
        '  lng: -82.8',
        '- id: pl_4',
        '  slug: westbrook',
        '  name: Westbrook',
        '  full_name: Westbrook, Ohio',
        '  place_type: town',
        '  parent_id: pl_3',
        '  lat: 40.1',
        '  lng: -82.7',
        '- id: pl_5',
        '  slug: alder-homestead',
        '  name: Alder Homestead',
        '  full_name: Alder Homestead, Ohio',
        '  place_type: homestead',
        '  parent_id: pl_4',
        '  lat: +40.1',
        '  lng: .5',
      ].join('\n')
    );
    expect(places?.map((p) => p.place_type)).toEqual(['country', 'state', 'county', 'town', 'homestead']);
    expect(places?.[0]?.summary).toBe('Country entry');
    expect(places?.[0]?.photo_url).toBe('/media/usa.jpg');
    expect(places?.[0]?.photo_caption).toBe('Map view');
    expect(places?.[0]?.has_primary_source).toBe(true);
    expect(places?.[1]?.pronunciation).toBeNull();
    expect(places?.[4]?.lng).toBe(0.5);

    const placeBase =
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 10\n  lng: 20\n';
    const badPlaces = [
      '- slug: x\n',
      '- id: ""\n',
      '- id: pl_x\n bad: x\n',
      '- id: pl_x\n   extra: x\n',
      '- id: pl_x\n  slug: x\n', // missing required
      `${placeBase}  slug: dup\n`,
      '- id: pl_x\n  slug: ""\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 10\n  lng: 20\n',
      `${placeBase}  summary: a\n  summary: b\n`,
      `${placeBase}  summary: 123\n`,
      `${placeBase}  s_unknown: x\n`,
      `${placeBase}  name: dup\n`,
      '- id: pl_x\n  slug: x\n  name: ""\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 10\n  lng: 20\n',
      `${placeBase}  full_name: dup\n`,
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: ""\n  place_type: town\n  parent_id: null\n  lat: 10\n  lng: 20\n',
      `${placeBase}  place_type: state\n`,
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: planet\n  parent_id: null\n  lat: 10\n  lng: 20\n',
      `${placeBase}  parent_id: null\n`,
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: 123\n  lat: 10\n  lng: 20\n',
      `${placeBase}  photo_url: a\n  photo_url: b\n`,
      `${placeBase}  photo_url: 123\n`,
      `${placeBase}  photo_caption: a\n  photo_caption: b\n`,
      `${placeBase}  photo_caption: 123\n`,
      `${placeBase}  pronunciation: null\n  pronunciation: null\n`,
      `${placeBase}  pronunciation: invalid\n`,
      `${placeBase}  pronunciation:\n`,
      `${placeBase}  p_unknown: x\n`,
      `${placeBase}  lat: 1\n`,
      `${placeBase}  lng: 1\n`,
      `${placeBase}  l_unknown: x\n`,
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: \n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: abc\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 1.2.3\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 0x10\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 0o10\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: -0\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 1e999\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: -91\n  lng: 20\n',
      '- id: pl_x\n  slug: x\n  name: X\n  full_name: X\n  place_type: town\n  parent_id: null\n  lat: 10\n  lng: 181\n',
      `${placeBase}  has_primary_source: true\n  has_primary_source: false\n`,
      `${placeBase}  has_primary_source: yes\n`,
      `${placeBase}  unknown: x\n`,
    ];
    for (const raw of badPlaces) {
      expect(tryParseCanonicalPlacesYaml(raw), raw).toBeNull();
    }

    // Sources
    const sources = tryParseCanonicalSourcesYaml(
      [
        '- id: src_1',
        '  gedcom_xref: "@S1@"',
        '  citation: County Register',
        '  author: County Clerk',
        '  publisher: Oak County',
        '  source_type: vital_record',
        '  repository: Archives',
        '  url: https://archive.example.com/1',
        '  has_primary_source: true',
      ].join('\n')
    );
    expect(sources).toEqual([
      {
        id: 'src_1',
        gedcom_xref: '@S1@',
        citation: 'County Register',
        author: 'County Clerk',
        publisher: 'Oak County',
        source_type: 'vital_record',
        repository: 'Archives',
        url: 'https://archive.example.com/1',
        has_primary_source: true,
      },
    ]);

    const srcBase = '- id: s1\n  citation: C\n  source_type: census\n';
    const badSources = [
      '- citation: C\n',
      '- id: ""\n  citation: C\n  source_type: census\n',
      '- id: s1\n bad: x\n',
      '- id: s1\n   extra: x\n',
      '- id: s1\n  citation: C\n',
      `${srcBase}  citation: dup\n`,
      `${srcBase}  source_type: dup\n`,
      '- id: s1\n  citation: C\n  source_type: 123\n',
      `${srcBase}  author: a\n  author: b\n`,
      `${srcBase}  author: 123\n`,
      `${srcBase}  publisher: a\n  publisher: b\n`,
      `${srcBase}  publisher: 123\n`,
      `${srcBase}  repository: a\n  repository: b\n`,
      `${srcBase}  repository: 123\n`,
      `${srcBase}  url: a\n  url: b\n`,
      `${srcBase}  url: 123\n`,
      `${srcBase}  gedcom_xref: a\n  gedcom_xref: b\n`,
      `${srcBase}  gedcom_xref: 123\n`,
      `${srcBase}  has_primary_source: true\n  has_primary_source: false\n`,
      `${srcBase}  has_primary_source: maybe\n`,
      `${srcBase}  unknown: x\n`,
    ];
    for (const raw of badSources) {
      expect(tryParseCanonicalSourcesYaml(raw), raw).toBeNull();
    }

    // Kinship (all 3 relations + with & without family_xref)
    const kinship = tryParseCanonicalKinshipYaml(
      [
        '- from: per_1',
        '  to: per_2',
        '  relation: parent',
        '  family_xref: "@F1@"',
        '- from: per_2',
        '  to: per_1',
        '  relation: child',
        '  family_xref: null',
        '- from: per_1',
        '  to: per_3',
        '  relation: spouse',
      ].join('\n')
    );
    expect(kinship).toEqual([
      { from: 'per_1', to: 'per_2', relation: 'parent', family_xref: '@F1@' },
      { from: 'per_2', to: 'per_1', relation: 'child', family_xref: null },
      { from: 'per_1', to: 'per_3', relation: 'spouse' },
    ]);

    const kinBase = '- from: p1\n  to: p2\n  relation: parent\n';
    const badKinship = [
      '- to: p2\n  relation: parent\n',
      '- from: ""\n  to: p2\n  relation: parent\n',
      '- from: p1\n bad: x\n',
      '- from: p1\n   extra: x\n',
      '- from: p1\n  to: p2\n',
      `${kinBase}  to: p3\n`,
      '- from: p1\n  to: ""\n  relation: parent\n',
      `${kinBase}  relation: child\n`,
      '- from: p1\n  to: p2\n  relation: cousin\n',
      `${kinBase}  family_xref: a\n  family_xref: b\n`,
      `${kinBase}  family_xref: 123\n`,
      `${kinBase}  unknown: x\n`,
    ];
    for (const raw of badKinship) {
      expect(tryParseCanonicalKinshipYaml(raw), raw).toBeNull();
    }

    // Media (all 8 kinds + all optional fields)
    const media = tryParseCanonicalMediaYaml(
      [
        '- id: med_1',
        '  kind: portrait',
        '  file: /media/p1.jpg',
        '  caption: Portrait',
        '  source_id: src_1',
        '  page: 2',
        '  person_id: per_1',
        '  person_ids:',
        '    - per_1',
        '    - per_2',
        '  person_slug: clara-alder',
        '  person_name: Clara Alder',
        '  event_id: evt_1',
        '  thumb_file: /media/p1-thumb.jpg',
        '  date_edtf: "1910"',
        '  provenance: Family album',
        '  mime_type: image/jpeg',
        '  duration_seconds: 125.5',
        '  poster_url: /media/poster.jpg',
        '  transcript_url: /media/transcript.vtt',
        '  has_primary_source: true',
        '- id: med_2',
        '  kind: document_scan',
        '  file: /media/doc.jpg',
        '  caption: Doc',
        '  page: null',
        '  person_ids: []',
        '  duration_seconds: null',
        '- id: med_3',
        '  kind: headstone',
        '  file: /media/stone.jpg',
        '  caption: Stone',
        '- id: med_4',
        '  kind: family_photo',
        '  file: /media/fam.jpg',
        '  caption: Family',
        '- id: med_5',
        '  kind: record_scan',
        '  file: /media/rec.jpg',
        '  caption: Record',
        '- id: med_6',
        '  kind: milestone',
        '  file: /media/mile.jpg',
        '  caption: Milestone',
        '- id: med_7',
        '  kind: video_story',
        '  file: /media/vid.mp4',
        '  caption: Video',
        '- id: med_8',
        '  kind: audio_oral_history',
        '  file: /media/aud.mp3',
        '  caption: Audio',
      ].join('\n')
    );
    expect(media?.map((m) => m.kind)).toEqual([
      'portrait',
      'document_scan',
      'headstone',
      'family_photo',
      'record_scan',
      'milestone',
      'video_story',
      'audio_oral_history',
    ]);
    expect(media?.[0]?.page).toBe(2);
    expect(media?.[0]?.duration_seconds).toBe(125.5);
    expect(media?.[1]?.page).toBeNull();
    expect(media?.[1]?.duration_seconds).toBeNull();
    expect(media?.[1]?.person_ids).toEqual([]);

    const medBase = '- id: m1\n  kind: portrait\n  file: /media/a.jpg\n  caption: Cap\n';
    const badMedia = [
      '- kind: portrait\n',
      '- id: ""\n  kind: portrait\n  file: /media/a.jpg\n  caption: Cap\n',
      '- id: m1\n bad: x\n',
      '- id: m1\n   extra: x\n',
      '- id: m1\n  kind: portrait\n  file: /media/a.jpg\n',
      `${medBase}  kind: headstone\n`,
      '- id: m1\n  kind: sketch\n  file: /media/a.jpg\n  caption: Cap\n',
      `${medBase}  file: /media/b.jpg\n`,
      '- id: m1\n  kind: portrait\n  file: ""\n  caption: Cap\n',
      `${medBase}  caption: dup\n`,
      '- id: m1\n  kind: portrait\n  file: /media/a.jpg\n  caption: 123\n',
      `${medBase}  source_id: a\n  source_id: b\n`,
      `${medBase}  source_id: 123\n`,
      `${medBase}  person_id: a\n  person_id: b\n`,
      `${medBase}  person_id: 123\n`,
      `${medBase}  person_ids: []\n  person_ids: []\n`,
      `${medBase}  person_ids: invalid\n`,
      `${medBase}  person_ids:\n    - ""\n`,
      `${medBase}  provenance: a\n  provenance: b\n`,
      `${medBase}  provenance: 123\n`,
      `${medBase}  page: 1\n  page: 2\n`,
      `${medBase}  page: 1.5\n`,
      `${medBase}  person_slug: a\n  person_slug: b\n`,
      `${medBase}  person_slug: 123\n`,
      `${medBase}  person_name: a\n  person_name: b\n`,
      `${medBase}  person_name: 123\n`,
      `${medBase}  poster_url: /media/p.jpg\n  poster_url: /media/q.jpg\n`,
      `${medBase}  poster_url: 123\n`,
      `${medBase}  poster_url: ""\n`,
      `${medBase}  poster_url: "javascript:alert(1)"\n`,
      `${medBase}  p_unknown: x\n`,
      `${medBase}  event_id: a\n  event_id: b\n`,
      `${medBase}  event_id: 123\n`,
      `${medBase}  date_edtf: "1900"\n  date_edtf: "1901"\n`,
      `${medBase}  date_edtf: 1900\n`,
      `${medBase}  duration_seconds: 10\n  duration_seconds: 20\n`,
      `${medBase}  duration_seconds: -1\n`,
      `${medBase}  d_unknown: x\n`,
      `${medBase}  mime_type: image/jpeg\n  mime_type: image/png\n`,
      `${medBase}  mime_type: ""\n`,
      `${medBase}  mime_type: 123\n`,
      `${medBase}  thumb_file: /media/t.jpg\n  thumb_file: /media/u.jpg\n`,
      `${medBase}  thumb_file: 123\n`,
      `${medBase}  thumb_file: "javascript:alert(1)"\n`,
      `${medBase}  transcript_url: /media/t.vtt\n  transcript_url: /media/u.vtt\n`,
      `${medBase}  transcript_url: ""\n`,
      `${medBase}  transcript_url: 123\n`,
      `${medBase}  t_unknown: x\n`,
      `${medBase}  has_primary_source: true\n  has_primary_source: false\n`,
      `${medBase}  has_primary_source: yes\n`,
      `${medBase}  unknown: x\n`,
    ];
    for (const raw of badMedia) {
      expect(tryParseCanonicalMediaYaml(raw), raw).toBeNull();
    }

    // Narratives (all 4 kinds + all optional fields & list variants)
    const narratives = tryParseCanonicalNarrativesYaml(
      [
        '- id: nar_1',
        '  slug: clara-bio',
        '  kind: biography',
        '  subject_person_id: per_1',
        '  title: Clara Alder Biography',
        '  summary: Short bio',
        '  body_md: Body text',
        '  date_edtf: "1910"',
        '  person_ids:',
        '    - per_1',
        '  place_ids:',
        '    - pl_1',
        '  event_ids:',
        '    - evt_1',
        '  source_ids:',
        '    - src_1',
        '  updated_at: "2026-11-27T00:00:00Z"',
        '  has_primary_source: true',
        '- id: nar_2',
        '  slug: story-2',
        '  kind: family_story',
        '  title: Story Two',
        '  body_md: Body two',
        '  person_ids: []',
        '  place_ids: []',
        '  event_ids: []',
        '  source_ids: []',
        '- id: nar_3',
        '  slug: note-3',
        '  kind: research_note',
        '  title: Note Three',
        '  body_md: Body three',
        '- id: nar_4',
        '  slug: memoir-4',
        '  kind: memoir',
        '  title: Memoir Four',
        '  body_md: Body four',
      ].join('\n')
    );
    expect(narratives?.map((n) => n.kind)).toEqual(['biography', 'family_story', 'research_note', 'memoir']);
    expect(narratives?.[0]?.subject_person_id).toBe('per_1');
    expect(narratives?.[0]?.updated_at).toBe('2026-11-27T00:00:00Z');
    expect(narratives?.[1]?.source_ids).toEqual([]);

    const narBase = '- id: n1\n  slug: s1\n  title: T\n  body_md: B\n';
    const badNarratives = [
      '- slug: s1\n',
      '- id: ""\n  slug: s1\n  title: T\n  body_md: B\n',
      '- id: n1\n bad: x\n',
      '- id: n1\n   extra: x\n',
      '- id: n1\n  slug: s1\n  title: T\n',
      `${narBase}  slug: dup\n`,
      '- id: n1\n  slug: ""\n  title: T\n  body_md: B\n',
      `${narBase}  subject_person_id: p1\n  subject_person_id: p2\n`,
      `${narBase}  subject_person_id: ""\n`,
      `${narBase}  summary: a\n  summary: b\n`,
      `${narBase}  summary: 123\n`,
      `${narBase}  source_ids: []\n  source_ids: []\n`,
      `${narBase}  source_ids: invalid\n`,
      `${narBase}  source_ids:\n    - ""\n`,
      `${narBase}  s_unknown: x\n`,
      `${narBase}  kind: memoir\n  kind: biography\n`,
      `${narBase}  kind: diary\n`,
      `${narBase}  title: dup\n`,
      '- id: n1\n  slug: s1\n  title: ""\n  body_md: B\n',
      `${narBase}  body_md: dup\n`,
      '- id: n1\n  slug: s1\n  title: T\n  body_md: 123\n',
      `${narBase}  date_edtf: "1900"\n  date_edtf: "1901"\n`,
      `${narBase}  date_edtf: 1900\n`,
      `${narBase}  person_ids: []\n  person_ids: []\n`,
      `${narBase}  person_ids: invalid\n`,
      `${narBase}  person_ids:\n    - ""\n`,
      `${narBase}  place_ids: []\n  place_ids: []\n`,
      `${narBase}  place_ids: invalid\n`,
      `${narBase}  place_ids:\n    - ""\n`,
      `${narBase}  p_unknown: x\n`,
      `${narBase}  event_ids: []\n  event_ids: []\n`,
      `${narBase}  event_ids: invalid\n`,
      `${narBase}  event_ids:\n    - ""\n`,
      `${narBase}  updated_at: "2026-01-01"\n  updated_at: "2026-01-02"\n`,
      `${narBase}  updated_at: 123\n`,
      `${narBase}  has_primary_source: true\n  has_primary_source: false\n`,
      `${narBase}  has_primary_source: yes\n`,
      `${narBase}  unknown: x\n`,
    ];
    for (const raw of badNarratives) {
      expect(tryParseCanonicalNarrativesYaml(raw), raw).toBeNull();
    }
  });
});
