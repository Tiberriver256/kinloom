import { describe, expect, it } from 'vitest';
import { buildExcerpt, searchArchive } from '../domain/archiveSearch.js';
import { emitCanonicalYaml, getRankMap } from '../yamlCodec.js';
import {
  defaultIncludeInDigest,
  inferLegacyBatchChangeKind,
  inferLegacyChangeKind,
  isChangeKind,
  parseChangeKindFromSummary,
  resolveChangeKindAlias,
} from './changeKind.js';
import type { ArchiveBundle, Place, ReadingsBundle } from './entities.js';
import {
  extractPluginSettingsDefaults,
  isSecretPluginSettingField,
  type PluginSettingField,
  type PluginSettingsSchema,
  validatePluginSettingFieldValue,
  validatePluginSettingsSchemaDefinition,
  validatePluginSettingsUpdate,
} from './pluginSettings.js';

describe('changeKind branch coverage', () => {
  it('covers all parseChangeKindFromSummary, alias, validation, and legacy inference branches', () => {
    expect(isChangeKind('addition')).toBe(true);
    expect(isChangeKind('bogus')).toBe(false);
    expect(isChangeKind(42)).toBe(false);
    expect(resolveChangeKindAlias('  CENSUS  ')).toBe('research');
    expect(resolveChangeKindAlias('unknown')).toBeNull();
    expect(defaultIncludeInDigest('chore')).toBe(false);
    expect(defaultIncludeInDigest('story')).toBe(true);

    // Conflicting flags: --kind + --title + -m
    expect(
      parseChangeKindFromSummary({
        change_kind: 'fix',
        title: 'Valid title',
        summary: 'fix: Another title',
      })
    ).toMatchObject({ ok: false, code: 'CONFLICTING_FLAGS' });

    // Explicit --kind + --title validation errors & success
    expect(parseChangeKindFromSummary({ change_kind: 'fix', title: 'bad\x00title' })).toMatchObject({
      ok: false,
      code: 'CONTROL_CHARS',
    });
    expect(parseChangeKindFromSummary({ change_kind: 'fix', title: 'abc' })).toMatchObject({
      ok: false,
      code: 'TITLE_TOO_SHORT',
    });
    expect(parseChangeKindFromSummary({ change_kind: 'fix', title: 'x'.repeat(121) })).toMatchObject({
      ok: false,
      code: 'TITLE_TOO_LONG',
    });
    expect(
      parseChangeKindFromSummary({
        change_kind: 'chore',
        title: 'Cleaned duplicate tag',
        notes: '   ',
        include_in_digest: true,
      })
    ).toEqual({
      ok: true,
      change_kind: 'chore',
      title: 'Cleaned duplicate tag',
      notes: null,
      summary: 'chore: Cleaned duplicate tag',
      include_in_digest: true,
    });

    // Missing summary
    expect(parseChangeKindFromSummary({ summary: '   ' })).toMatchObject({
      ok: false,
      code: 'MISSING_PREFIX',
    });

    // Conflicting multiline notes + explicit --notes
    expect(
      parseChangeKindFromSummary({
        summary: 'research: Added 1880 Census\nBody note line',
        notes: 'Explicit note',
      })
    ).toMatchObject({ ok: false, code: 'CONFLICTING_FLAGS' });

    // No prefix with explicit --kind (both invalid and valid title)
    expect(parseChangeKindFromSummary({ change_kind: 'story', summary: 'hi' })).toMatchObject({
      ok: false,
      code: 'TITLE_TOO_SHORT',
    });
    expect(
      parseChangeKindFromSummary({
        change_kind: 'story',
        summary: 'Grandmother quilt memory\nRecorded in 1992',
      })
    ).toMatchObject({
      ok: true,
      change_kind: 'story',
      title: 'Grandmother quilt memory',
      notes: 'Recorded in 1992',
    });

    // No prefix without explicit --kind
    expect(parseChangeKindFromSummary('Plain summary without colon')).toMatchObject({
      ok: false,
      code: 'MISSING_PREFIX',
    });

    // Unknown prefix with git hint and without git hint
    const featRes = parseChangeKindFromSummary('feat: Added new branch');
    expect(featRes).toMatchObject({ ok: false, code: 'UNKNOWN_PREFIX' });
    if (!featRes.ok) {
      expect(featRes.hint).toContain('addition:');
    }
    const weirdRes = parseChangeKindFromSummary('banana: Added new branch');
    expect(weirdRes).toMatchObject({ ok: false, code: 'UNKNOWN_PREFIX' });

    // Conflicting kind between --kind and prefix
    expect(
      parseChangeKindFromSummary({ change_kind: 'fix', summary: 'story: Family picnic memory' })
    ).toMatchObject({ ok: false, code: 'CONFLICTING_KIND' });

    // Valid prefix with short title -> TITLE_TOO_SHORT
    expect(parseChangeKindFromSummary('fix: ok')).toMatchObject({
      ok: false,
      code: 'TITLE_TOO_SHORT',
    });

    // Valid prefix with scope and multiline notes
    expect(parseChangeKindFromSummary('research(census): Verified 1900 household\nSheet 4B')).toMatchObject({
      ok: true,
      change_kind: 'research',
      title: 'Verified 1900 household',
      notes: 'Sheet 4B',
      include_in_digest: true,
    });

    // Legacy inference branches
    expect(inferLegacyChangeKind('person', 'revert')).toBeNull();
    expect(inferLegacyChangeKind('narrative', 'create')).toBe('story');
    expect(inferLegacyChangeKind('narrative', 'update')).toBe('story');
    expect(inferLegacyChangeKind('person', 'create')).toBe('addition');
    expect(inferLegacyChangeKind('media', 'create')).toBe('addition');
    expect(inferLegacyChangeKind('place', 'create')).toBe('addition');
    expect(inferLegacyChangeKind('source', 'create')).toBe('research');
    expect(inferLegacyChangeKind('person', 'update')).toBe('fix');

    expect(
      inferLegacyBatchChangeKind([
        { entity_type: 'person', action: 'revert' },
        { entity_type: 'person', action: 'update' },
        { entity_type: 'source', action: 'create' },
        { entity_type: 'narrative', action: 'update' },
        { entity_type: 'person', action: 'create' },
      ])
    ).toBe('addition');
    expect(inferLegacyBatchChangeKind([{ entity_type: 'person', action: 'revert' }])).toBe('chore');
  });
});

describe('archiveSearch branch coverage', () => {
  it('covers buildExcerpt word boundaries and searchArchive conflict/redacted/reading branches', () => {
    expect(buildExcerpt('Short text', '', 10)).toBe('Short text');
    expect(buildExcerpt('One two three four five six seven eight nine ten', 'missing', 10)).toContain('…');
    expect(
      buildExcerpt(
        'Prefixalpha beta gamma delta epsilon Sidney Jones zeta eta theta iota kappa lambda',
        'Sidney Jones',
        12
      )
    ).toContain('Sidney Jones');

    const place: Place = {
      id: 'pl-1',
      name: 'Springfield',
      full_name: 'Springfield, Illinois, USA',
      place_type: 'city',
      lat: 39.78,
      lng: -89.65,
    } as unknown as Place;
    const placesById = new Map<string, Place>([[place.id, place]]);
    const bundle = {
      people: [
        {
          id: 'p-living',
          full_name: 'Living',
          is_living: true,
          alt_names: [],
        },
        {
          id: 'p-1',
          full_name: 'Sidney Jones',
          is_living: false,
          alt_names: ['Sid Jones'],
          birth_year: 1875,
          death_year: 1945,
          primary_place_id: 'pl-1',
        },
      ],
      places: [place],
      events: [
        {
          id: 'ev-national',
          scope: 'national',
          title: 'Ignored national event',
          summary: 'Ignored',
          display_date: '1900',
          edtf_date: '1900',
          participants: [],
        },
        {
          id: 'ev-1',
          scope: 'personal',
          title: 'Sidney Jones homestead deed',
          summary: 'Recorded land grant in Springfield',
          display_date: '1899',
          edtf_date: '1899',
          place_id: 'pl-1',
          severity_rank: 5,
          participants: [
            { person_id: 'p-living', role: 'witness' },
            { person_id: 'p-1', role: 'principal' },
          ],
          alternate_dates: [{ edtf_date: '1898', note: 'ledger discrepancy' }],
          alternate_places: [{ place_name: 'Sangamon', note: 'county boundary' }],
          fact_conflicts: [{ claim: '160 acres', note: 'plat map differs' }],
        },
      ],
      sources: [],
      citations: [],
      media: [],
      stories: [],
      notes: [],
      links: [],
      groups: [],
      tags: [],
    } as unknown as ArchiveBundle;

    const readings: ReadingsBundle = {
      documents: {
        'src-1': {
          source_id: 'src-1',
          title: 'Jones Family Ledger',
          author: 'Alex Garcia',
          pages: [
            {
              page: 1,
              label: 'p. 1',
              text: 'Sidney Jones purchased 160 acres in Springfield during autumn 1899.',
            },
          ],
        },
      },
    } as unknown as ReadingsBundle;

    const res1 = searchArchive({ query: 'Sidney', bundle, placesById, readings });
    expect(res1.length).toBeGreaterThan(0);
    // Repeat search hits WeakMap cache
    const res2 = searchArchive({ query: 'Sangamon', bundle, placesById, readings });
    expect(res2.some((r) => r.kind === 'event')).toBe(true);
    const res3 = searchArchive({ query: 'Springfield', bundle, placesById, readings });
    expect(res3.some((r) => r.kind === 'place')).toBe(true);
    expect(searchArchive({ query: '   ', bundle, placesById, readings })).toEqual([]);
  });
});

describe('pluginSettings branch coverage', () => {
  it('covers schema validation, defaults extraction, field validation, and update branches', () => {
    expect(isSecretPluginSettingField({ type: 'secret' })).toBe(true);
    expect(isSecretPluginSettingField({ type: 'string', secret: true })).toBe(true);
    expect(isSecretPluginSettingField({ type: 'text', secret: true })).toBe(true);
    expect(isSecretPluginSettingField({ type: 'number' })).toBe(false);

    // Schema definition error branches
    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 'sec',
              title: 'Sec',
              fields: [{ key: 'tok', label: 'Token', type: 'string', secret: true, defaultValue: 'bad' }],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/must not declare a defaultValue/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            { id: 'dup', title: 'A', fields: [{ key: 'a', label: 'A', type: 'string' }] },
            { id: 'dup', title: 'B', fields: [{ key: 'b', label: 'B', type: 'string' }] },
          ],
        },
        'demo'
      )
    ).toThrow(/duplicate settings section id/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [
                { key: 'dupKey', label: 'A', type: 'string' },
                { key: 'dupKey', label: 'B', type: 'string' },
              ],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/duplicate setting field key/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [{ key: 'len', label: 'Len', type: 'string', minLength: 10, maxLength: 5 }],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/minLength .* greater than maxLength/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [{ key: 're', label: 'Re', type: 'url', pattern: '[invalid(' }],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/invalid regular expression pattern/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [{ key: 'num', label: 'Num', type: 'number', min: 10, max: 2 }],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/min .* greater than max/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [
                {
                  key: 'sel',
                  label: 'Sel',
                  type: 'select',
                  options: [
                    { value: 'a', label: 'A' },
                    { value: 'a', label: 'A2' },
                  ],
                },
              ],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/duplicate option value/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          sections: [
            {
              id: 's1',
              title: 'S1',
              fields: [
                {
                  key: 'sel',
                  label: 'Sel',
                  type: 'select',
                  defaultValue: 'missing',
                  options: [{ value: 'a', label: 'A' }],
                },
              ],
            },
          ],
        },
        'demo'
      )
    ).toThrow(/not in options/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          preserveKeys: ['invalid key!'],
          sections: [{ id: 's1', title: 'S1', fields: [{ key: 'a', label: 'A', type: 'string' }] }],
        },
        'demo'
      )
    ).toThrow(/not a valid setting key/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          preserveKeys: ['extra', 'extra'],
          sections: [{ id: 's1', title: 'S1', fields: [{ key: 'a', label: 'A', type: 'string' }] }],
        },
        'demo'
      )
    ).toThrow(/duplicate preserveKeys entry/);

    expect(() =>
      validatePluginSettingsSchemaDefinition(
        {
          preserveKeys: ['apiKey'],
          sections: [{ id: 's1', title: 'S1', fields: [{ key: 'apiKey', label: 'Key', type: 'secret' }] }],
        },
        'demo'
      )
    ).toThrow(/collides with a write-only secret field/);

    // Valid schema with all field types + preserveKeys
    const schema: PluginSettingsSchema = {
      title: 'Demo Plugin',
      description: 'Settings',
      preserveKeys: ['legacy_flag'],
      sections: [
        {
          id: 'general',
          title: 'General',
          description: 'Core options',
          fields: [
            { key: 'ro', label: 'ReadOnly', type: 'readonly', defaultValue: 'v1' },
            { key: 'flag', label: 'Flag', type: 'boolean', validate: (v) => (v ? null : 'Must enable') },
            {
              key: 'count',
              label: 'Count',
              type: 'number',
              required: true,
              integer: true,
              min: 1,
              max: 10,
              validate: (v) => (v === 7 ? 'No sevens' : null),
            },
            {
              key: 'optCount',
              label: 'Optional Count',
              type: 'number',
              validate: (v) => (v === null ? 'Custom null' : null),
            },
            {
              key: 'mode',
              label: 'Mode',
              type: 'select',
              required: true,
              options: [
                { value: 'fast', label: 'Fast' },
                { value: 'slow', label: 'Slow' },
              ],
            },
            {
              key: 'optMode',
              label: 'Optional Mode',
              type: 'select',
              options: [{ value: 'x', label: 'X' }],
              validate: () => null,
            },
            {
              key: 'endpoint',
              label: 'Endpoint',
              type: 'url',
              required: true,
              allowedProtocols: ['https:'],
              pattern: '^https://archive\\.example\\.com',
              patternMessage: 'Must target archive.example.com',
            },
            {
              key: 'optUrl',
              label: 'Opt URL',
              type: 'url',
              validate: (v) => (v === '' ? 'Empty url' : null),
            },
            {
              key: 'label',
              label: 'Label',
              type: 'string',
              required: true,
              minLength: 2,
              maxLength: 8,
              pattern: '^[a-z]+$',
              allowlist: ['alpha', 'beta'],
            },
            {
              key: 'notes',
              label: 'Notes',
              type: 'text',
              validate: () => null,
            },
            {
              key: 'apiKey',
              label: 'API Key',
              type: 'secret',
              required: true,
              minLength: 4,
              validate: (v) => (v === 'banned' ? 'Banned key' : null),
            },
            {
              key: 'optSecret',
              label: 'Opt Secret',
              type: 'string',
              secret: true,
            },
          ],
        },
      ],
    };

    const validated = validatePluginSettingsSchemaDefinition(schema, 'demo');
    expect(validated.sections).toHaveLength(1);
    const defaults = extractPluginSettingsDefaults(schema);
    expect(defaults.readonlyValues['ro']).toBe('v1');
    expect(defaults.secretKeys).toEqual(['apiKey', 'optSecret']);

    // Direct field validation error branches
    const fields = schema.sections[0]!.fields;
    const byKey = (k: string): PluginSettingField => fields.find((f) => f.key === k)!;
    expect(validatePluginSettingFieldValue(byKey('ro'), 'x', {})).toContain('read-only');
    expect(validatePluginSettingFieldValue(byKey('apiKey'), '   ', {})).toContain('cannot be empty');
    expect(validatePluginSettingFieldValue(byKey('apiKey'), 'ab', {})).toContain('at least 4');
    expect(validatePluginSettingFieldValue(byKey('apiKey'), 'banned', {})).toBe('Banned key');
    expect(validatePluginSettingFieldValue(byKey('apiKey'), 'valid-key', {})).toBeNull();
    expect(validatePluginSettingFieldValue(byKey('flag'), 'nope', {})).toContain('true or false');
    expect(validatePluginSettingFieldValue(byKey('flag'), false, {})).toBe('Must enable');
    expect(validatePluginSettingFieldValue(byKey('count'), null, {})).toContain('is required');
    expect(validatePluginSettingFieldValue(byKey('optCount'), null, {})).toBe('Custom null');
    expect(validatePluginSettingFieldValue(byKey('count'), 'bad', {})).toContain('valid number');
    expect(validatePluginSettingFieldValue(byKey('count'), 2.5, {})).toContain('whole number');
    expect(validatePluginSettingFieldValue(byKey('count'), 0, {})).toContain('at least 1');
    expect(validatePluginSettingFieldValue(byKey('count'), 99, {})).toContain('at most 10');
    expect(validatePluginSettingFieldValue(byKey('count'), 7, {})).toBe('No sevens');
    expect(validatePluginSettingFieldValue(byKey('mode'), '', {})).toContain('is required');
    expect(validatePluginSettingFieldValue(byKey('optMode'), null, {})).toBeNull();
    expect(validatePluginSettingFieldValue(byKey('mode'), 123, {})).toContain('valid option');
    expect(validatePluginSettingFieldValue(byKey('mode'), 'other', {})).toContain('supported options');
    expect(validatePluginSettingFieldValue(byKey('endpoint'), '', {})).toContain('is required');
    expect(validatePluginSettingFieldValue(byKey('optUrl'), '', {})).toBe('Empty url');
    expect(validatePluginSettingFieldValue(byKey('endpoint'), 123, {})).toContain('valid URL string');
    expect(validatePluginSettingFieldValue(byKey('endpoint'), 'not a url', {})).toContain('absolute URL');
    expect(validatePluginSettingFieldValue(byKey('endpoint'), 'http://archive.example.com', {})).toContain(
      'allowed protocol'
    );
    expect(validatePluginSettingFieldValue(byKey('endpoint'), 'https://other.example.com', {})).toBe(
      'Must target archive.example.com'
    );
    expect(validatePluginSettingFieldValue(byKey('label'), '', {})).toContain('is required');
    expect(validatePluginSettingFieldValue(byKey('notes'), null, {})).toBeNull();
    expect(validatePluginSettingFieldValue(byKey('label'), 42, {})).toContain('must be a string');
    expect(validatePluginSettingFieldValue(byKey('label'), 'a', {})).toContain('at least 2');
    expect(validatePluginSettingFieldValue(byKey('label'), 'toolongvalue', {})).toContain('at most 8');
    expect(validatePluginSettingFieldValue(byKey('label'), '1234', {})).toContain('required format');
    expect(validatePluginSettingFieldValue(byKey('label'), 'gamma', {})).toContain('allowed values');

    // validatePluginSettingsUpdate error + success paths
    const errRes = validatePluginSettingsUpdate({
      schema,
      currentValues: { legacy_flag: true, flag: true },
      currentSecrets: {},
      update: {
        values: {
          unknownKey: 'x',
          ro: 'x',
          apiKey: 'x',
        },
        secrets: {
          unknownSecret: { action: 'clear' },
          ro: { action: 'clear' },
          flag: { action: 'clear' },
          apiKey: { action: 'clear' },
          optSecret: { action: 'set', value: '   ' },
        },
      },
    });
    expect(errRes.ok).toBe(false);

    const okRes = validatePluginSettingsUpdate({
      schema,
      currentValues: { legacy_flag: true },
      currentSecrets: {},
      update: {
        values: {
          flag: true,
          count: 5,
          optCount: 2,
          mode: 'fast',
          endpoint: '  https://archive.example.com/api  ',
          optUrl: 'https://archive.example.com/opt',
          label: 'alpha',
          notes: 'hello',
        },
        secrets: {
          apiKey: { action: 'keep' },
          optSecret: { action: 'clear' },
        },
      },
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.nextValues['legacy_flag']).toBe(true);
      expect(okRes.nextValues['endpoint']).toBe('https://archive.example.com/api');
      expect(okRes.secretMutations).toEqual([{ key: 'optSecret', action: 'clear' }]);
    }
  });
});

describe('yamlCodec branch coverage', () => {
  it('covers preferred key order dedupe, special scalars, nested empty/non-empty structures, and fallback', () => {
    expect(getRankMap(undefined)).toBeUndefined();
    expect(getRankMap([])).toBeUndefined();

    // Duplicate entries in preferredKeyOrder + extra unsorted keys
    const order = ['id', 'id', 'name'];
    const y1 = emitCanonicalYaml(
      { zeta: 'plain', alpha: '123', id: 'p-1', name: 'Sidney Jones', omitted: undefined },
      { preferredKeyOrder: order }
    );
    expect(y1).toContain('id: p-1');
    expect(y1).toContain('alpha: "123"');

    // Scalars, empty arrays/objects, nested arrays, special characters, keywords, non-finite fallback
    expect(emitCanonicalYaml(null)).toBe('null\n');
    expect(emitCanonicalYaml(true)).toBe('true\n');
    expect(emitCanonicalYaml(false)).toBe('false\n');
    expect(emitCanonicalYaml(42)).toBe('42\n');
    expect(emitCanonicalYaml('true')).toBe('"true"\n');
    expect(emitCanonicalYaml('-leading')).toBe('"-leading"\n');
    expect(emitCanonicalYaml('has: colon')).toBe('"has: colon"\n');
    expect(emitCanonicalYaml([])).toBe('[]\n');
    expect(emitCanonicalYaml({})).toBe('{}\n');
    expect(emitCanonicalYaml({ only: undefined })).toBe('{}\n');
    expect(emitCanonicalYaml([[], ['nested'], { a: [], b: {}, c: { d: 1 } }])).toContain('- []');

    // Fallback to yaml library for -0, NaN, and non-plain objects (Date)
    expect(emitCanonicalYaml({ badNum: Number.NaN })).toContain('.nan');
    expect(emitCanonicalYaml({ negZero: -0 })).toContain('-0');
    expect(emitCanonicalYaml([Number.POSITIVE_INFINITY])).toContain('.inf');
    expect(emitCanonicalYaml({ when: new Date('2026-01-01T00:00:00.000Z') })).toContain('2026-01-01');
    expect(emitCanonicalYaml({ 'bad key': 'val', null: 'kw' })).toContain('"bad key": val');
  });
});
