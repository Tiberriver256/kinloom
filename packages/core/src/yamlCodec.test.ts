import { CORE_SCHEMA, load as loadJsYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { emitCanonicalEventsYamlFast, emitCanonicalYaml, getRankMap } from './yamlCodec.js';

const EVENT_ORDER = [
  'id',
  'title',
  'scope',
  'event_kind',
  'category',
  'edtf_date',
  'place_id',
  'summary',
  'participants',
  'sources',
  'has_primary_source',
] as const;

describe('yamlCodec canonical emitter and fast paths', () => {
  it('caches preferred key rank maps and deduplicates duplicate keys in preferredKeyOrder', () => {
    expect(getRankMap(undefined)).toBeUndefined();
    expect(getRankMap([])).toBeUndefined();

    const order = ['b', 'a', 'b', 'c'];
    const map1 = getRankMap(order);
    const map2 = getRankMap(order);
    expect(map1).toBe(map2);
    expect(map1?.get('b')).toBe(2);

    const yaml = emitCanonicalYaml({ c: 3, a: 1, b: 2, z: 9, d: 4 }, { preferredKeyOrder: order });
    expect(yaml).toBe('a: 1\nb: 2\nc: 3\nd: 4\nz: 9\n');
  });

  it('quotes numeric-like scalars, core keywords, and special tokens while preserving plain strings', () => {
    const sample = {
      hex: '0x1f_a',
      badHex: '0x1g',
      oct: '0o77',
      bin: '0b1010',
      plusOnly: '+',
      minusOnly: '-',
      underscoresInt: '1_000',
      underscoresFrac: '1_0.2_5',
      plusInfLower: '+.inf',
      plusInfCap: '+.Inf',
      plusInfUpper: '+.INF',
      expValid: '1e+5',
      expBadTail: '1e+',
      expBadDigit: '1e2x',
      dotOnly: '.',
      proseWithDigits: '1890 Oak County Directory',
      edtfApprox: '1850~',
      edtfRange: '1850/1860',
      edtfDate: '1850-04-12',
    };
    const yaml = emitCanonicalYaml(sample);
    expect(loadJsYaml(yaml, { schema: CORE_SCHEMA })).toEqual(sample);
    expect(yaml).toContain('hex: "0x1f_a"');
    expect(yaml).toContain('badHex: 0x1g');
    expect(yaml).toContain('plusInfLower: "+.inf"');
    expect(yaml).toContain('plusInfCap: "+.Inf"');
    expect(yaml).toContain('plusInfUpper: "+.INF"');
    expect(yaml).toContain('proseWithDigits: 1890 Oak County Directory');
    expect(yaml).toContain('edtfDate: 1850-04-12');
  });

  it('emits top-level scalars, null-prototype objects, deep nesting, key-cache rollover, and fallback types', () => {
    expect(emitCanonicalYaml(null)).toBe('null\n');
    expect(emitCanonicalYaml(true)).toBe('true\n');
    expect(emitCanonicalYaml(false)).toBe('false\n');
    expect(emitCanonicalYaml(42)).toBe('42\n');
    expect(emitCanonicalYaml('plain')).toBe('plain\n');
    expect(emitCanonicalYaml('true')).toBe('"true"\n');
    expect(emitCanonicalYaml(-0)).toBe('-0.0\n');
    expect(emitCanonicalYaml(Number.NaN)).toBe('.nan\n');

    // Deeply nested arrays/objects (> 32 levels) to exercise dynamic indent fallback
    let deep: unknown = 'leaf';
    for (let i = 0; i < 35; i += 1) {
      deep = i % 2 === 0 ? [deep] : { n: deep };
    }
    const deepYaml = emitCanonicalYaml(deep);
    expect(loadJsYaml(deepYaml, { schema: CORE_SCHEMA })).toEqual(deep);

    // Null-prototype objects and Date / invalid Date / custom class fallback
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto['b'] = 2;
    nullProto['a'] = 1;
    expect(emitCanonicalYaml(nullProto)).toBe('a: 1\nb: 2\n');
    expect(emitCanonicalYaml([{ child: nullProto }])).toBe('- child:\n    a: 1\n    b: 2\n');
    expect(emitCanonicalYaml({ onlyUndef: undefined })).toBe('{}\n');
    expect(emitCanonicalYaml([{}])).toBe('- {}\n');

    const dateVal = new Date('2026-01-15T12:00:00.000Z');
    const invalidDate = new Date(Number.NaN);
    expect(loadJsYaml(emitCanonicalYaml({ d: dateVal, bad: invalidDate }), { schema: CORE_SCHEMA })).toEqual({
      bad: null,
      d: '2026-01-15T12:00:00.000Z',
    });

    class CustomBox {
      val = 1;
    }
    const fallbackWithBox = emitCanonicalYaml({ arr: [new CustomBox()] });
    expect(fallbackWithBox).toBe('arr: []\n');

    // Exceed MAX_FORMATTED_KEY_CACHE (2048) to exercise cache clear branch
    const manyKeys: Record<string, number> = {};
    for (let i = 0; i < 2060; i += 1) {
      manyKeys[`k_${String(i).padStart(4, '0')}`] = i;
    }
    const manyYaml = emitCanonicalYaml(manyKeys);
    expect(manyYaml).toContain('k_0000: 0\n');
    expect(manyYaml).toContain('k_2059: 2059\n');
  });

  it('exercises unordered small-shape ring buffer (2, 3, 4, and 5+ keys) and non-canonical fallbacks', () => {
    // 5 distinct 2-key and 3-key shapes to fill and cycle all 4 slots (uShape0..uShape3)
    const items = [
      { b: 1, a: 2 },
      { b: 3, a: 4 },
      { d: 1, c: 2 },
      { d: 3, c: 4 },
      { f: 1, e: 2 },
      { f: 3, e: 4 },
      { h: 1, g: 2 },
      { h: 3, g: 4 },
      { c: 3, b: 2, a: 1 },
      { c: 6, b: 5, a: 4 },
      { z: 1, y: 2, x: 3, w: 4 },
      { w: 4, z: 1, x: 3, y: 2 },
      { e: 5, d: 4, c: 3, b: 2, a: 1 },
    ];
    const yaml = emitCanonicalYaml(items);
    expect(loadJsYaml(yaml, { schema: CORE_SCHEMA })).toEqual(items);

    // Non-finite numbers in each position of 2-, 3-, 4-, and 5-key unordered objects trigger js-yaml fallback
    const fallbackItems = [
      { a: Number.NaN, b: 1 },
      { a: 1, b: Number.POSITIVE_INFINITY },
      { a: Number.NaN, b: 1, c: 2 },
      { a: 1, b: Number.NaN, c: 2 },
      { a: 1, b: 2, c: Number.NaN },
      { a: Number.NaN, b: 1, c: 2, d: 3 },
      { a: 1, b: Number.NaN, c: 2, d: 3 },
      { a: 1, b: 2, c: Number.NaN, d: 3 },
      { a: 1, b: 2, c: 3, d: Number.NaN },
      { a: 1, b: 2, c: 3, d: 4, e: Number.NaN },
      { arr: [[Number.NaN]] },
      { fn: () => 1 },
      { singleObjArr: [new Date('2026-01-01T00:00:00.000Z')] },
      { singleNullProtoArr: [Object.assign(Object.create(null) as Record<string, unknown>, { x: 1 })] },
    ];
    for (const obj of fallbackItems) {
      const dumped = emitCanonicalYaml(obj);
      expect(typeof dumped).toBe('string');
      expect(dumped.length).toBeGreaterThan(0);
    }
  });

  it('exercises ordered mapping fast paths, >30-key preferred order, extra keys, and sequence shape cache', () => {
    const order = ['id', 'name', 'flag', 'count', 'nested'];

    // Depth 0 with extras: 0, 1, 2 (swapped), and 3+ extra keys, plus empty object
    expect(emitCanonicalYaml({}, { preferredKeyOrder: order })).toBe('{}\n');
    expect(emitCanonicalYaml([{}], { preferredKeyOrder: order })).toBe('- {}\n');
    expect(
      emitCanonicalYaml(
        { z_extra: 1, id: 'p1', a_extra: 2, name: 'Sidney', m_extra: 3, undef: undefined },
        { preferredKeyOrder: order }
      )
    ).toBe('id: p1\nname: Sidney\na_extra: 2\nm_extra: 3\nz_extra: 1\n');
    expect(emitCanonicalYaml({ z_extra: 1, a_extra: 2 }, { preferredKeyOrder: order })).toBe(
      'a_extra: 2\nz_extra: 1\n'
    );
    expect(emitCanonicalYaml({ only_extra: 1 }, { preferredKeyOrder: order })).toBe('only_extra: 1\n');

    // Ordered sequence with >=2 items exercising shape0 (in-order), shape1 (out-of-order), 3rd shape, undefined, and -1 fallback
    const seq = [
      { id: '1', name: 'A', flag: true, count: 1, nested: { b: 2, a: 1 } },
      { id: '2', name: 'B', flag: false, count: null, nested: [] },
      { name: 'C', id: '3', flag: true, count: 3 },
      { name: 'D', id: '4', flag: false, count: null },
      { id: '5', name: 'E', extra1: 'x', extra2: 'y' },
      { id: '6', name: 'F', extra1: undefined },
      { id: '7' },
    ];
    const seqYaml = emitCanonicalYaml(seq, { preferredKeyOrder: order });
    const parsedSeq = loadJsYaml(seqYaml, { schema: CORE_SCHEMA }) as Array<Record<string, unknown>>;
    expect(parsedSeq).toHaveLength(7);
    expect(parsedSeq[2]).toEqual({ id: '3', name: 'C', flag: true, count: 3 });

    // Non-finite numbers in cached in-order & out-of-order shapes trigger fallback
    const seqWithBadNum = [
      { id: '1', count: 1 },
      { id: '2', count: Number.NaN },
    ];
    expect(emitCanonicalYaml(seqWithBadNum, { preferredKeyOrder: order })).toContain('.nan');

    const seqOutOfOrderBadNum = [
      { count: 1, id: '1' },
      { count: Number.NEGATIVE_INFINITY, id: '2' },
    ];
    expect(emitCanonicalYaml(seqOutOfOrderBadNum, { preferredKeyOrder: order })).toContain('-.inf');

    const seqBadNested = [
      { id: '1', nested: { a: 1 } },
      { id: '2', nested: { a: Number.NaN } },
    ];
    expect(emitCanonicalYaml(seqBadNested, { preferredKeyOrder: order })).toContain('.nan');

    const seqOutOfOrderBadNested = [
      { nested: { a: 1 }, id: '1' },
      { nested: { a: Number.NaN }, id: '2' },
    ];
    expect(emitCanonicalYaml(seqOutOfOrderBadNested, { preferredKeyOrder: order })).toContain('.nan');

    // Preferred key order with > 30 keys falls back from bitmask to getSortedDefinedKeys
    const longOrder = Array.from({ length: 34 }, (_, i) => `f_${String(i).padStart(2, '0')}`);
    expect(emitCanonicalYaml({}, { preferredKeyOrder: longOrder })).toBe('{}\n');
    expect(emitCanonicalYaml([{}], { preferredKeyOrder: longOrder })).toBe('- {}\n');
    expect(
      emitCanonicalYaml(
        { z_tail: 9, f_33: 'last', f_00: 'first', a_tail: 8 },
        { preferredKeyOrder: longOrder }
      )
    ).toBe('f_00: first\nf_33: last\na_tail: 8\nz_tail: 9\n');
    expect(emitCanonicalYaml({ f_00: Number.NaN }, { preferredKeyOrder: longOrder })).toContain('.nan');

    // Sequences containing non-plain objects or unsupported primitives fall back cleanly
    expect(emitCanonicalYaml([new Date('2026-01-01T00:00:00.000Z')])).toContain('2026-01-01T00:00:00.000Z');
    expect(emitCanonicalYaml([Symbol('x')])).toBe('[]\n');
  });

  it('exercises emitCanonicalEventsYamlFast parity across canonical, custom, and fallback event shapes', () => {
    expect(emitCanonicalEventsYamlFast([], EVENT_ORDER)).toBe('[]\n');
    expect(emitCanonicalEventsYamlFast([{ id: 'e1' }], [])).toBe('- id: e1\n');

    const baseEvent = {
      id: 'evt_1',
      title: 'Homestead Survey',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'birth',
      edtf_date: '1880',
      place_id: 'plc_1',
      summary: 'Survey record.',
      participants: [{ person_id: 'per_1', role: 'principal' }],
      sources: [{ citation_detail: 'Page 1', confidence: 'high', source_id: 'src_1' }],
      has_primary_source: true,
    };

    const variedEvents = [
      baseEvent,
      // Empty participants & sources, null category, null place_id, has_primary_source false
      {
        ...baseEvent,
        id: 'evt_2',
        scope: 'national',
        event_kind: 'context_span',
        category: null,
        place_id: null,
        participants: [],
        sources: [],
        has_primary_source: false,
      },
      // Non-common scope/kind/category/role/confidence + null citation_detail
      {
        ...baseEvent,
        id: 'evt_3',
        scope: 'custom_scope',
        event_kind: 'custom_kind',
        category: 'custom_cat',
        participants: [{ person_id: 'per_2', role: 'witness' }],
        sources: [{ citation_detail: null, confidence: 'custom_conf', source_id: 'src_2' }],
      },
      // Single source without citation_detail (custom confidence + standard low)
      {
        ...baseEvent,
        id: 'evt_4',
        scope: 'global',
        participants: [{ person_id: 'per_2', role: 'spouse' }],
        sources: [{ confidence: 'low', source_id: 'src_3' }],
      },
      {
        ...baseEvent,
        id: 'evt_5',
        scope: 'state',
        participants: [{ person_id: 'per_2', role: 'head' }],
        sources: [{ confidence: 'custom_conf', source_id: 'src_4' }],
      },
      // Multi participants & multi sources (falls through to emitMappingLines)
      {
        ...baseEvent,
        id: 'evt_6',
        participants: [
          { person_id: 'per_1', role: 'head' },
          { person_id: 'per_2', role: 'spouse' },
        ],
        sources: [
          { confidence: 'high', source_id: 'src_1' },
          { confidence: 'medium', source_id: 'src_2' },
        ],
      },
      // Extra key & undefined value & bad participant/source shapes (delegate cleanly to emitMappingLines)
      {
        ...baseEvent,
        id: 'evt_7',
        source_url: 'https://archive.example.com/e7',
        participants: [{ person_id: 'per_1', role: 'head', extra: 'x' }],
        sources: [{ source_id: 'src_1', confidence: 'high', scan_url: '/media/s.jpg' }],
      },
      {
        ...baseEvent,
        id: 'evt_8',
        participants: [{ person_id: 'per_1', role: undefined }],
        sources: [{ source_id: 'src_1', confidence: 'high', citation_detail: 123 }],
      },
      {
        ...baseEvent,
        id: 'evt_9',
        participants: ['not-an-object'],
        sources: ['not-an-object'],
      },
      {
        ...baseEvent,
        id: 'evt_10',
        participants: [new Date('2026-01-01T00:00:00.000Z')],
        sources: [new Date('2026-01-01T00:00:00.000Z')],
      },
      {
        ...baseEvent,
        id: 'evt_11',
        participants: [{ person_id: 123, role: 'head' }],
        sources: [{ source_id: 123, confidence: 'high' }],
      },
      {
        ...baseEvent,
        id: 'evt_12',
        participants: [{ person_id: 'per_1' }],
        sources: [{ source_id: 'src_1', citation_detail: 'only2' }],
      },
      {
        ...baseEvent,
        id: 'evt_13',
        participants: [{ person_id: 'per_1', role: 'head' }],
        sources: [{ source_id: 'src_1' }],
      },
    ];

    for (const ev of variedEvents) {
      expect(emitCanonicalEventsYamlFast([ev], EVENT_ORDER)).toBe(
        emitCanonicalYaml([ev], { preferredKeyOrder: EVENT_ORDER })
      );
    }
    expect(emitCanonicalEventsYamlFast(variedEvents, EVENT_ORDER)).toBe(
      emitCanonicalYaml(variedEvents, { preferredKeyOrder: EVENT_ORDER })
    );

    // Non-object / class instance / fewer than 9 keys / NaN value fallbacks
    expect(emitCanonicalEventsYamlFast(['scalar'], EVENT_ORDER)).toBe(
      emitCanonicalYaml(['scalar'], { preferredKeyOrder: EVENT_ORDER })
    );
    expect(emitCanonicalEventsYamlFast([new Date('2026-01-01T00:00:00.000Z')], EVENT_ORDER)).toBe(
      emitCanonicalYaml([new Date('2026-01-01T00:00:00.000Z')], { preferredKeyOrder: EVENT_ORDER })
    );
    expect(emitCanonicalEventsYamlFast([{ id: 'short', title: 'Short' }], EVENT_ORDER)).toBe(
      emitCanonicalYaml([{ id: 'short', title: 'Short' }], { preferredKeyOrder: EVENT_ORDER })
    );
    expect(emitCanonicalEventsYamlFast([{ ...baseEvent, extra_nan: Number.NaN }], EVENT_ORDER)).toBe(
      emitCanonicalYaml([{ ...baseEvent, extra_nan: Number.NaN }], { preferredKeyOrder: EVENT_ORDER })
    );
  });

  it('covers isSafeUnquotedString edge cases, depth>=2 ordered mappings, and mixed sequence item types', () => {
    // Exhaust all YAML 1.2 Core Schema scalar ambiguity, leading punctuation, numeric-vs-date, and >32-char branches
    const trickyScalars = [
      '',
      '~',
      '[arr]',
      ']close',
      '{obj}',
      '}close',
      ',comma',
      '#hash',
      '\\slash',
      '\u0080c1',
      '\uD800lone',
      'trailing ',
      'null',
      'Null',
      'NULL',
      'true',
      'True',
      'TRUE',
      '.nan',
      '.NaN',
      '.NAN',
      '.inf',
      '.Inf',
      '.INF',
      'false',
      'False',
      'FALSE',
      '+.inf',
      '+.Inf',
      '+.INF',
      '1234',
      '12345',
      '1900~',
      '1900/1910',
      '1900 era',
      '1900-01',
      '1e2-3',
      '+12',
      '.5',
      'short: colon',
      'safe!|~word',
      'café résumé',
      'a'.repeat(40),
      `${'a'.repeat(35)}: colon`,
    ];
    for (const s of trickyScalars) {
      const yaml = emitCanonicalYaml({ v: s });
      const parsed = loadJsYaml(yaml, { schema: CORE_SCHEMA }) as { v: unknown };
      expect(parsed.v).toBe(s);
    }

    // Ordered mapping at depth >= 2 (not depth 0 or 1), plus empty / nested sequence items (scalars, null, bool, arrays, bad num)
    const nested = {
      outer: {
        inner: {
          z_extra: 1,
          a_extra: 2,
          name: 'Deep',
          id: 'd1',
        },
      },
      mixedSeq: ['plain', 'null', null, true, false, 42, [], [['nested']]],
    };
    const nestedYaml = emitCanonicalYaml(nested, { preferredKeyOrder: ['id', 'name'] });
    expect(loadJsYaml(nestedYaml, { schema: CORE_SCHEMA })).toEqual(nested);
    expect(emitCanonicalYaml([-0])).toContain('-0');
    expect(emitCanonicalYaml([Number.POSITIVE_INFINITY])).toContain('.inf');
  });
});
