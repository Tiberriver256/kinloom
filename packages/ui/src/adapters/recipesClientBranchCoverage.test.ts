import { describe, expect, it, vi } from 'vitest';
import type { UiRecipeDetail } from '../lib/recipes/schemas.js';
import { ApiClientError } from './httpWiki/httpClient.js';
import type { PluginApiClient } from './pluginApiClient.js';
import { createHttpRecipesClient, createStaticRecipesClient } from './recipesClient.js';

function makeRecipe(overrides: Partial<UiRecipeDetail> = {}): UiRecipeDetail {
  return {
    id: 'r1',
    slug: 'apple-pie',
    title: 'Apple Pie',
    category: 'desserts',
    summary: 'Classic family apple pie',
    body_md: 'Bake at 375F',
    ingredients: [{ id: 'ing-1', quantity: '6', unit: '', item: 'apples', note: '', group: '' }],
    instructions: ['Bake'],
    servings: '8',
    prep_time_minutes: 20,
    cook_time_minutes: 45,
    attributed_person_id: 'p1',
    attributed_person_name: 'Grandma',
    origin_year: 1952,
    tags: ['holiday'],
    cover_photo_url: '/api/media/pie.jpg',
    star_count: 3,
    comment_count: 1,
    viewer_has_starred: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    author_user_id: 'u1',
    author_display_name: 'Micah',
    ...overrides,
  } as unknown as UiRecipeDetail;
}

describe('recipesClient behavioral branch coverage', () => {
  it('handles 404 returns as null and rethrows non-404 errors across read methods', async () => {
    const requestJson = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Missing'))
      .mockRejectedValueOnce(new ApiClientError(500, 'SERVER', 'Boom'))
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Missing'))
      .mockRejectedValueOnce(new ApiClientError(500, 'SERVER', 'Boom'))
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Missing'))
      .mockRejectedValueOnce(new ApiClientError(500, 'SERVER', 'Boom'))
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Missing'))
      .mockRejectedValueOnce(new ApiClientError(500, 'SERVER', 'Boom'));

    const apiClient: PluginApiClient = {
      resolveUrl: (u) => `https://archive.example${u}`,
      requestJson: requestJson as unknown as PluginApiClient['requestJson'],
      uploadMultipart: vi.fn(),
      deleteNoContent: vi.fn().mockResolvedValue(undefined),
    };

    const client = createHttpRecipesClient({ apiClient });
    const ac = new AbortController();

    expect(await client.listRecipes({}, { signal: ac.signal })).toBeNull();
    await expect(client.listRecipes()).rejects.toThrow(/Boom/);

    expect(await client.getRecipe('apple-pie', { signal: ac.signal })).toBeNull();
    await expect(client.getRecipe('apple-pie')).rejects.toThrow(/Boom/);

    expect(await client.listRecipesByPerson('p1', { limit: 5, signal: ac.signal })).toBeNull();
    await expect(client.listRecipesByPerson('p1')).rejects.toThrow(/Boom/);

    expect(await client.listRecipeComments?.('apple-pie', { signal: ac.signal })).toBeNull();
    await expect(client.listRecipeComments?.('apple-pie')).rejects.toThrow(/Boom/);
  });

  it('exercises photo upload FormData fields, mutations, star/unstar, comments, and URL resolution', async () => {
    const photo = {
      id: 'ph1',
      recipe_id: 'r1',
      url: '/api/media/card.jpg',
      caption: 'Front',
      card_side: 'front' as const,
      sort_order: 1,
      is_cover: true,
      created_at: '2026-01-01T00:00:00Z',
    };
    const recipe = makeRecipe({ cover_photo_url: 'https://cdn.example/pie.jpg' });

    const requestJson = vi.fn(async (path: string) => {
      if (path.endsWith('/star')) {
        return { recipe_id: 'r1', star_count: 4, viewer_has_starred: true };
      }
      if (path.endsWith('/photos/reorder')) {
        return { photos: [photo] };
      }
      if (path.includes('/photos/')) {
        return { photo };
      }
      if (path.includes('/comments')) {
        return {
          comment: {
            id: 'c1',
            recipe_id: 'r1',
            parent_comment_id: null,
            author_user_id: 'u1',
            author_display_name: 'Micah',
            body_md: 'Delicious',
            is_deleted: false,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            can_edit: true,
            can_delete: true,
          },
          comment_count: 1,
        };
      }
      return { recipe };
    });

    const uploadMultipart = vi.fn().mockResolvedValue({ photo });
    const deleteNoContent = vi.fn().mockResolvedValue(undefined);
    const apiClient: PluginApiClient = {
      resolveUrl: (u) => `https://archive.example${u}`,
      requestJson: requestJson as unknown as PluginApiClient['requestJson'],
      uploadMultipart,
      deleteNoContent,
    };

    const client = createHttpRecipesClient({ apiClient });
    const ac = new AbortController();

    const created = await client.createRecipe?.({ title: 'Apple Pie', body_md: 'Bake' } as never, {
      signal: ac.signal,
    });
    expect(created?.recipe.cover_photo_url).toBe('https://cdn.example/pie.jpg');

    await client.updateRecipe?.('apple-pie', { title: 'Updated' } as never, { signal: ac.signal });
    await client.deleteRecipe?.('apple-pie', { signal: ac.signal });

    const file = new File(['img'], 'card.jpg', { type: 'image/jpeg' });
    const uploaded = await client.uploadRecipePhoto?.(
      'apple-pie',
      { file, caption: ' Front ', card_side: 'front', set_cover: true, sort_order: 1 },
      { signal: ac.signal }
    );
    expect(uploaded?.photo.url).toBe('https://archive.example/api/media/card.jpg');

    await client.updateRecipePhoto?.('apple-pie', 'ph1', { caption: 'Updated' }, { signal: ac.signal });
    const reordered = await client.reorderRecipePhotos?.('apple-pie', ['ph1'], { signal: ac.signal });
    expect(reordered?.photos[0]?.url).toBe('https://archive.example/api/media/card.jpg');
    await client.deleteRecipePhoto?.('apple-pie', 'ph1', { signal: ac.signal });

    await client.starRecipe?.('apple-pie', { signal: ac.signal });
    await client.unstarRecipe?.('apple-pie', { signal: ac.signal });
    await client.createRecipeComment?.('apple-pie', { body_md: 'Yum' }, { signal: ac.signal });
    await client.updateRecipeComment?.('apple-pie', 'c1', { body_md: 'Yum!' }, { signal: ac.signal });
    await client.deleteRecipeComment?.('apple-pie', 'c1', { signal: ac.signal });
    expect(deleteNoContent).toHaveBeenCalledTimes(3);
  });

  it('supports static recipes client queries for found and missing recipes', async () => {
    const client = createStaticRecipesClient({
      recipes: [makeRecipe()],
    });
    const list = await client.listRecipes();
    expect(list?.recipes).toHaveLength(1);
    expect(await client.getRecipe('missing')).toBeNull();
    expect((await client.getRecipe('apple-pie'))?.recipe.id).toBe('r1');
    expect((await client.listRecipesByPerson('p1'))?.total).toBe(1);
    expect(await client.listRecipeComments?.('missing')).toBeNull();
    expect((await client.listRecipeComments?.('r1'))?.comment_count).toBe(0);

    const trimmed = await client.exportCookbook?.({
      scope: 'all',
      format: 'json',
      group_by: 'course',
      include_photos: true,
      include_stories: true,
      title: '---Alder Family Cookbook---',
    });
    expect(trimmed?.filename).toBe('alder-family-cookbook.json');

    const fallback = await client.exportCookbook?.({
      scope: 'all',
      format: 'json',
      group_by: 'course',
      include_photos: true,
      include_stories: true,
      title: '---!!!---',
    });
    expect(fallback?.filename).toBe('family-cookbook.json');

    const repeatedDashes = await client.exportCookbook?.({
      scope: 'all',
      format: 'json',
      group_by: 'course',
      include_photos: true,
      include_stories: true,
      title: `a${'-'.repeat(20_000)}b`,
    });
    expect(repeatedDashes?.filename).toBe('a-b.json');

    const favStatic = await client.exportCookbook?.({
      scope: 'favorites',
      format: 'epub',
      group_by: 'ancestor',
      include_photos: false,
      include_stories: false,
    });
    expect(favStatic?.filename).toBe('family-cookbook.json');

    const filteredStatic = await client.exportCookbook?.({
      scope: 'filtered',
      format: 'pdf',
      group_by: 'course',
      include_photos: true,
      include_stories: true,
      filters: { q: 'apple', course: 'dessert', era: '1950s', tag: 'holiday', attributed_person_id: 'p1' },
    });
    expect(filteredStatic?.filename).toBe('family-cookbook.json');
  });

  it('exercises HTTP exportCookbook and createHttpPluginApiClient.requestBlob success, fallback, and error paths', async () => {
    const { createHttpPluginApiClient } = await import('./pluginApiClient.js');

    // 1. Missing requestBlob on custom apiClient throws 501 NOT_SUPPORTED
    const noBlobApi: PluginApiClient = {
      resolveUrl: (u) => `https://archive.example${u}`,
      requestJson: vi.fn() as unknown as PluginApiClient['requestJson'],
      uploadMultipart: vi.fn(),
      deleteNoContent: vi.fn(),
    };
    const unsupportedClient = createHttpRecipesClient({ apiClient: noBlobApi });
    await expect(
      unsupportedClient.exportCookbook?.({
        scope: 'all',
        format: 'pdf',
        group_by: 'course',
        include_photos: true,
        include_stories: true,
      })
    ).rejects.toThrow(/not supported/i);

    // 2. Real createHttpPluginApiClient.requestBlob with disposition, count, and truncated headers
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-disposition': 'attachment; filename="alder-table.pdf"',
            'x-kinloom-cookbook-recipe-count': '4',
            'x-kinloom-cookbook-truncated': 'true',
            'x-kinloom-cookbook-engine': 'pure-ts-folio',
            'x-kinloom-cookbook-embedded-photos': '3',
            'x-kinloom-cookbook-skipped-photos': '1',
          },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x7b, 0x7d]), {
          status: 200,
          headers: {},
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      );

    const apiClient = createHttpPluginApiClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });
    const httpClient = createHttpRecipesClient({ apiClient });
    const ac = new AbortController();

    const pdfRes = await httpClient.exportCookbook?.(
      {
        scope: 'all',
        format: 'pdf',
        group_by: 'course',
        include_photos: true,
        include_stories: true,
        title: 'Alder Table',
      },
      { signal: ac.signal }
    );
    expect(pdfRes?.filename).toBe('alder-table.pdf');
    expect(pdfRes?.recipeCount).toBe(4);
    expect(pdfRes?.truncated).toBe(true);
    expect(pdfRes?.engine).toBe('pure-ts-folio');
    expect(pdfRes?.embeddedPhotosCount).toBe(3);
    expect(pdfRes?.skippedPhotosCount).toBe(1);

    // Fallback filename and null recipeCount when headers omitted
    const jsonRes = await httpClient.exportCookbook?.({
      scope: 'all',
      format: 'json',
      group_by: 'course',
      include_photos: false,
      include_stories: false,
    });
    expect(jsonRes?.filename).toBe('family-cookbook.json');
    expect(jsonRes?.recipeCount).toBeNull();
    expect(jsonRes?.truncated).toBe(false);

    // Non-OK status throws ApiClientError
    await expect(
      httpClient.exportCookbook?.({
        scope: 'all',
        format: 'epub',
        group_by: 'ancestor',
        include_photos: true,
        include_stories: true,
      })
    ).rejects.toThrow(/Sign in required/);
  });
});
