export type RecipeCatalogSortMode = 'stars' | 'most_starred' | 'newest' | 'alpha';

export interface SortableRecipeRecord {
  readonly id: string;
  readonly title: string;
  readonly star_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * Pure comparator for ordering pre-filtered recipe catalog records consistently across
 * static UI catalogs and in-memory server repositories.
 */
export function compareRecipeCatalogEntries(
  a: SortableRecipeRecord,
  b: SortableRecipeRecord,
  sort: RecipeCatalogSortMode = 'newest'
): number {
  if (sort === 'stars' || sort === 'most_starred') {
    if (b.star_count !== a.star_count) {
      return b.star_count - a.star_count;
    }
    const updatedCmp = b.updated_at.localeCompare(a.updated_at);
    if (updatedCmp !== 0) {
      return updatedCmp;
    }
    const createdCmp = b.created_at.localeCompare(a.created_at);
    return createdCmp !== 0 ? createdCmp : a.id.localeCompare(b.id);
  }
  if (sort === 'alpha') {
    const titleCmp = a.title.toLowerCase().localeCompare(b.title.toLowerCase());
    if (titleCmp !== 0) {
      return titleCmp;
    }
    const createdCmp = b.created_at.localeCompare(a.created_at);
    return createdCmp !== 0 ? createdCmp : a.id.localeCompare(b.id);
  }
  const createdCmp = b.created_at.localeCompare(a.created_at);
  return createdCmp !== 0 ? createdCmp : a.id.localeCompare(b.id);
}
