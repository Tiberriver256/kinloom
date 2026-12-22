import { describe, expect, it } from 'vitest';
import { compareRecipeCatalogEntries, type SortableRecipeRecord } from './recipeSorting.js';

function makeRecord(overrides: Partial<SortableRecipeRecord> & { id: string }): SortableRecipeRecord {
  return {
    title: `Recipe ${overrides.id}`,
    star_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('compareRecipeCatalogEntries', () => {
  it('orders by newest created_at descending with id ascending tie-break by default', () => {
    const older = makeRecord({ id: 'rec_a', created_at: '2026-01-01T00:00:00.000Z' });
    const newerB = makeRecord({ id: 'rec_b', created_at: '2026-02-01T00:00:00.000Z' });
    const newerA = makeRecord({ id: 'rec_a2', created_at: '2026-02-01T00:00:00.000Z' });

    const defaultSorted = [older, newerB, newerA].toSorted((a, b) => compareRecipeCatalogEntries(a, b));
    expect(defaultSorted.map((r) => r.id)).toEqual(['rec_a2', 'rec_b', 'rec_a']);

    const explicitSorted = [older, newerB, newerA].toSorted((a, b) =>
      compareRecipeCatalogEntries(a, b, 'newest')
    );
    expect(explicitSorted.map((r) => r.id)).toEqual(['rec_a2', 'rec_b', 'rec_a']);
  });

  it('orders by stars and most_starred with updated_at desc, created_at desc, and id asc tie-breakers', () => {
    const topStars = makeRecord({
      id: 'rec_top',
      star_count: 10,
      updated_at: '2026-01-01T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const tieUpdatedNewer = makeRecord({
      id: 'rec_upd_new',
      star_count: 5,
      updated_at: '2026-03-01T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const tieCreatedNewer = makeRecord({
      id: 'rec_crt_new',
      star_count: 5,
      updated_at: '2026-02-01T00:00:00.000Z',
      created_at: '2026-02-01T00:00:00.000Z',
    });
    const tieIdA = makeRecord({
      id: 'rec_id_a',
      star_count: 5,
      updated_at: '2026-02-01T00:00:00.000Z',
      created_at: '2026-01-15T00:00:00.000Z',
    });
    const tieIdB = makeRecord({
      id: 'rec_id_b',
      star_count: 5,
      updated_at: '2026-02-01T00:00:00.000Z',
      created_at: '2026-01-15T00:00:00.000Z',
    });

    const input = [tieIdB, tieCreatedNewer, tieIdA, topStars, tieUpdatedNewer];
    const expected = ['rec_top', 'rec_upd_new', 'rec_crt_new', 'rec_id_a', 'rec_id_b'];

    expect(input.toSorted((a, b) => compareRecipeCatalogEntries(a, b, 'stars')).map((r) => r.id)).toEqual(
      expected
    );
    expect(
      input.toSorted((a, b) => compareRecipeCatalogEntries(a, b, 'most_starred')).map((r) => r.id)
    ).toEqual(expected);
  });

  it('orders alphabetically case-insensitively with created_at desc and id asc tie-breakers', () => {
    const appleNew = makeRecord({
      id: 'rec_b',
      title: 'apple Pie',
      created_at: '2026-03-01T00:00:00.000Z',
    });
    const appleOldA = makeRecord({
      id: 'rec_a',
      title: 'Apple Pie',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const appleOldC = makeRecord({
      id: 'rec_c',
      title: 'APPLE PIE',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    const bread = makeRecord({
      id: 'rec_bread',
      title: 'Bread',
      created_at: '2026-04-01T00:00:00.000Z',
    });

    const sorted = [bread, appleOldC, appleOldA, appleNew].toSorted((a, b) =>
      compareRecipeCatalogEntries(a, b, 'alpha')
    );
    expect(sorted.map((r) => r.id)).toEqual(['rec_b', 'rec_a', 'rec_c', 'rec_bread']);
  });
});
