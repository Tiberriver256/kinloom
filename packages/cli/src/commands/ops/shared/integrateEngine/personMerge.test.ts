import { type RawPerson, RawPersonSchema } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { CliValidationError } from '../../../../errors.js';
import { mergeRecordExtensions } from './entityUpsert.js';
import {
  formatZodIssues,
  mergePersonFields,
  PERSON_DIRECT_FIELDS,
  upsertPeopleRecords,
} from './personMerge.js';

function makePerson(overrides: Partial<RawPerson> = {}): RawPerson {
  return RawPersonSchema.parse({
    id: 'p-sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: ['Sid Jones'],
    sex: 'U',
    is_living: false,
    birth_edtf: '1880',
    death_edtf: '1950',
    ...overrides,
  });
}

describe('shared/integrateEngine/personMerge', () => {
  it('exports the 15 canonical direct person fields', () => {
    expect(PERSON_DIRECT_FIELDS).toHaveLength(15);
    expect(PERSON_DIRECT_FIELDS).toContain('full_name');
    expect(PERSON_DIRECT_FIELDS).toContain('has_primary_source');
  });

  it('formats Zod issues with field paths and root fallback', () => {
    const parsed = RawPersonSchema.safeParse({ id: 'p-1' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const formatted = formatZodIssues(parsed.error);
      expect(formatted).toContain('slug:');
      expect(formatted).toContain('full_name:');
    }

    const rootParsed = RawPersonSchema.safeParse('not-an-object');
    expect(rootParsed.success).toBe(false);
    if (!rootParsed.success) {
      expect(formatZodIssues(rootParsed.error)).toContain('root:');
    }
  });

  it('merges direct fields, deduplicates alt_names, and delegates extensions merging', () => {
    const existing = makePerson({
      extensions: { notes: 'old', sources: [{ source_id: 's1' }] },
    });
    const rawObj = {
      id: 'p-sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney A. Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: ['Sid Jones', 'S. Jones'],
      extensions: { extra: 'new', sources: [{ source_id: 's2' }] },
    };
    const parsedIncoming = RawPersonSchema.parse(rawObj);

    const shallowMerged = mergePersonFields(existing, rawObj, parsedIncoming, mergeRecordExtensions);
    expect(shallowMerged.full_name).toBe('Sidney A. Jones');
    expect(shallowMerged.birth_edtf).toBe('1880');
    expect(shallowMerged.alt_names).toEqual(['Sid Jones', 'S. Jones']);
    expect(shallowMerged.extensions).toEqual({
      notes: 'old',
      extra: 'new',
      sources: [{ source_id: 's2' }],
    });

    const customMerged = mergePersonFields(existing, rawObj, parsedIncoming, (prev, inc) => ({
      ...(prev ?? {}),
      ...(inc ?? {}),
      sources: [
        ...((prev?.['sources'] as unknown[] | undefined) ?? []),
        ...((inc?.['sources'] as unknown[] | undefined) ?? []),
      ],
    }));
    expect(customMerged.extensions?.['sources']).toEqual([{ source_id: 's1' }, { source_id: 's2' }]);
  });

  it('upserts added, updated, and unchanged people and updates slugToId on slug rename', () => {
    const existing = makePerson({ id: 'p-1', slug: 'sidney-jones', full_name: 'Sidney Jones' });
    const unchanged = makePerson({
      id: 'p-2',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      given_name: 'Wei',
      surname: 'Zhang',
    });
    const mutations: Array<{ id: string; change: 'added' | 'updated' }> = [];

    const result = upsertPeopleRecords({
      existingPeople: [existing, unchanged],
      incomingPeople: [
        {
          id: 'p-1',
          slug: 'sidney-a-jones',
          full_name: 'Sidney A. Jones',
          given_name: 'Sidney',
          surname: 'Jones',
        },
        {
          id: 'p-2',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Wei',
          surname: 'Zhang',
        },
        {
          id: 'p-3',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          birth_edtf: '1890',
          death_edtf: '1965',
        },
      ],
      mergeExtensions: mergeRecordExtensions,
      onMutatedPerson: (candidate, _prev, change) => {
        mutations.push({ id: candidate.id, change });
      },
    });

    expect(result.counts).toEqual({ added: 1, updated: 1, unchanged: 1 });
    expect(result.slugToId.has('sidney-jones')).toBe(false);
    expect(result.slugToId.get('sidney-a-jones')).toBe('p-1');
    expect(result.slugToId.get('alex-garcia')).toBe('p-3');
    expect(mutations).toEqual([
      { id: 'p-1', change: 'updated' },
      { id: 'p-3', change: 'added' },
    ]);
  });

  it('validates object type, safe IDs, duplicate IDs, schema, full_name, slug, and slug collisions', () => {
    const existing = makePerson({ id: 'p-1', slug: 'sidney-jones' });

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [existing],
        incomingPeople: ['bad'],
        mergeExtensions: mergeRecordExtensions,
        objectDescription: 'a JSON object',
      })
    ).toThrow('patch.people[0] must be a JSON object.');

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [existing],
        incomingPeople: [
          {
            id: 'bad id!',
            slug: 'valid-slug',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
          },
        ],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow("patch.people[0] has invalid id 'bad id!'.");

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [],
        incomingPeople: [
          {
            id: 'p-dup',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
          },
          {
            id: 'p-dup',
            slug: 'alex-garcia-2',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
          },
        ],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow("Duplicate person id 'p-dup' in patch.people.");

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [],
        incomingPeople: [{ id: 'p-bad-schema', slug: 'alex-garcia', full_name: 'Alex Garcia' }],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow(/Invalid person in patch\.people\[0\]:/);

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [],
        incomingPeople: [
          { id: 'p-2', slug: 'alex-garcia', full_name: '   ', given_name: 'Alex', surname: 'Garcia' },
        ],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow("patch.people[0] ('p-2') must have a non-empty full_name.");

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [],
        incomingPeople: [
          { id: 'p-2', slug: 'Bad Slug', full_name: 'Alex Garcia', given_name: 'Alex', surname: 'Garcia' },
        ],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow("patch.people[0] ('p-2') has invalid slug 'Bad Slug'.");

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [existing],
        incomingPeople: [
          {
            id: 'p-2',
            slug: 'sidney-jones',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
          },
        ],
        mergeExtensions: mergeRecordExtensions,
      })
    ).toThrow("Slug collision: patch.people[0] ('p-2') reuses slug 'sidney-jones' already owned by 'p-1'.");
  });

  it('invokes living-person policy hooks in deterministic order', () => {
    const existing = makePerson({ id: 'p-1', slug: 'sidney-jones' });
    const order: string[] = [];
    const onRawEntry = vi.fn(() => order.push('raw'));
    const onParsedIncoming = vi.fn(() => order.push('parsed'));
    const onBeforeMergeExisting = vi.fn(() => order.push('beforeMerge'));
    const onValidateCandidate = vi.fn(() => order.push('validateCandidate'));

    upsertPeopleRecords({
      existingPeople: [existing],
      incomingPeople: [
        {
          id: 'p-1',
          slug: 'sidney-jones',
          full_name: 'Sidney Updated',
          given_name: 'Sidney',
          surname: 'Jones',
        },
      ],
      mergeExtensions: mergeRecordExtensions,
      onRawEntry,
      onParsedIncoming,
      onBeforeMergeExisting,
      onValidateCandidate,
    });

    expect(order).toEqual(['raw', 'parsed', 'beforeMerge', 'validateCandidate']);

    expect(() =>
      upsertPeopleRecords({
        existingPeople: [existing],
        incomingPeople: [
          {
            id: 'p-1',
            slug: 'sidney-jones',
            full_name: 'Sidney Updated',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: true,
          },
        ],
        mergeExtensions: mergeRecordExtensions,
        onRawEntry: () => {
          throw new CliValidationError('PRIVACY REFUSAL: strict');
        },
      })
    ).toThrow('PRIVACY REFUSAL: strict');
  });
});
