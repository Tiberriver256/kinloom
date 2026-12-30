import type { KinloomServerPorts } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { loadRecentRecipesForDigest } from './digestFeed.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import type { RecipesRepository } from './recipesRepository.js';
import { CreateRecipeInputSchema } from './schemas.js';

describe('loadRecentRecipesForDigest', () => {
  it('returns an empty array when neither recipesRepository nor pluginDatabaseFactory is provided', async () => {
    const result = await loadRecentRecipesForDigest({
      windowStart: '2026-04-01T00:00:00.000Z',
      windowEnd: '2026-04-08T00:00:00.000Z',
    });
    expect(result).toEqual([]);
  });

  it('filters out deleted recipes and recipes outside the digest window', async () => {
    const repo = new InMemoryRecipesRepository();
    const actor = { id: 'editor@example.org', name: 'Alex Garcia' };

    await repo.createRecipe({
      id: 'rec_in_window',
      data: CreateRecipeInputSchema.parse({
        title: 'Sunday Sourdough',
        summary: 'Slow-fermented country loaf.',
        course: 'bread',
        source_era: '1970s',
        attributed_person_id: 'per_ancestor_1',
        ingredients: [{ id: 'ing_1', item: '500g flour' }],
        steps: [{ id: 'step_1', instruction: 'Bake at 450F' }],
      }),
      actor,
      nowIso: '2026-04-03T12:00:00.000Z',
    });

    await repo.createRecipe({
      id: 'rec_too_old',
      data: CreateRecipeInputSchema.parse({
        title: 'Winter Stew',
        summary: 'Outside the weekly window.',
        course: 'main',
        ingredients: [{ id: 'ing_2', item: 'Carrots' }],
        steps: [{ id: 'step_2', instruction: 'Simmer' }],
      }),
      actor,
      nowIso: '2026-03-15T12:00:00.000Z',
    });

    await repo.createRecipe({
      id: 'rec_deleted',
      data: CreateRecipeInputSchema.parse({
        title: 'Deleted Pie',
        summary: 'Soft-deleted recipe.',
        course: 'dessert',
        ingredients: [{ id: 'ing_3', item: 'Apples' }],
        steps: [{ id: 'step_3', instruction: 'Bake' }],
      }),
      actor,
      nowIso: '2026-04-04T12:00:00.000Z',
    });
    await repo.softDeleteRecipe('rec_deleted', '2026-04-05T00:00:00.000Z', actor);

    const result = await loadRecentRecipesForDigest({
      recipesRepository: repo,
      windowStart: '2026-04-01T00:00:00.000Z',
      windowEnd: '2026-04-08T00:00:00.000Z',
    });

    expect(result).toEqual([
      {
        id: 'rec_in_window',
        slug: 'sunday-sourdough',
        title: 'Sunday Sourdough',
        summary: 'Slow-fermented country loaf.',
        course: 'bread',
        source_era: '1970s',
        attributed_person_id: 'per_ancestor_1',
        created_at: '2026-04-03T12:00:00.000Z',
      },
    ]);
  });

  it('swallows missing-recipes-table errors and returns an empty array when using pluginDatabaseFactory', async () => {
    const missingTableErr = new Error('D1_ERROR: no such table: plugin_recipes_items');
    const pluginDatabaseFactory: NonNullable<KinloomServerPorts['pluginDatabaseFactory']> = {
      adapterKind: 'd1',
      forPlugin: vi.fn().mockReturnValue({
        query: vi.fn().mockRejectedValue(missingTableErr),
        all: vi.fn().mockRejectedValue(missingTableErr),
        first: vi.fn().mockRejectedValue(missingTableErr),
        run: vi.fn().mockRejectedValue(missingTableErr),
        batch: vi.fn().mockRejectedValue(missingTableErr),
      }),
    };

    const result = await loadRecentRecipesForDigest({
      pluginDatabaseFactory,
      windowStart: '2026-04-01T00:00:00.000Z',
      windowEnd: '2026-04-08T00:00:00.000Z',
    });

    expect(result).toEqual([]);
    expect(pluginDatabaseFactory.forPlugin).toHaveBeenCalledWith('kinloom-recipes', 'recipes');
  });

  it('rethrows unexpected repository errors', async () => {
    const failingRepo = {
      listRecipes: vi.fn().mockRejectedValue(new Error('database connection timeout')),
    } as unknown as RecipesRepository;

    await expect(
      loadRecentRecipesForDigest({
        recipesRepository: failingRepo,
        windowStart: '2026-04-01T00:00:00.000Z',
        windowEnd: '2026-04-08T00:00:00.000Z',
      })
    ).rejects.toThrow('database connection timeout');
  });
});
