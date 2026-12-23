import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { computeOptimisticStarState } from '../lib/recipes/apiParsers.js';
import type { UiCreateRecipePayload, UiUpdateRecipePayload } from '../lib/recipes/apiSchemas.js';
import {
  buildRecipesListQueryString,
  filterStaticRecipes,
  normalizeCatalogSortMode,
  type RecipesListQueryParams,
} from '../lib/recipes/catalogFilter.js';
import {
  countActiveRecipeComments,
  groupRecipeCommentThreads,
  type UiRecipeComment,
} from '../lib/recipes/comments.js';
import {
  formatRecipeDuration,
  formatRecipeIngredientLine,
  formatTotalRecipeDuration,
  formatWithNonBreakingUnits,
  groupRecipeIngredients,
  RECIPE_SCALE_FACTORS,
  scaleRecipeIngredient,
  scaleRecipeQuantity,
  scaleRecipeServingsLabel,
} from '../lib/recipes/culinaryMath.js';
import {
  addDraftTag,
  moveDraftListItem,
  normalizeDraftTagInput,
  removeDraftTag,
} from '../lib/recipes/editorDraft.js';
import {
  UI_RECIPE_CARD_SIDES,
  UI_RECIPE_COURSES,
  UI_RECIPE_SORT_MODES,
  type UiRecipeCardSide,
  type UiRecipeCourse,
  type UiRecipeDetail,
  type UiRecipeIngredient,
  type UiRecipePhoto,
  type UiRecipeSortMode,
} from '../lib/recipes/schemas.js';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  type NetemFaultStep,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError } from './httpWiki/httpClient.js';
import { createHttpRecipesClient, createStaticRecipesClient } from './recipesClient.js';

const PASS5_SETTINGS = {
  ...HEGEL_NETEM_SETTINGS,
  testCases: 35,
} as const;

const API_BASE = 'https://archive.example';

const ALL_NETEM_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const HTTP_ERROR_STATUS_BY_FAULT: Readonly<Record<string, number>> = {
  http_401: 401,
  http_409: 409,
  http_429: 429,
  http_500: 500,
  http_502: 502,
  http_503: 503,
};

function isSuccessFault(kind: NetemFaultKind): boolean {
  return kind === 'ok' || kind === 'delay_reorder' || kind === 'duplicate_replay';
}

async function assertFaultHandled<T>(
  fault: NetemFaultStep,
  op: () => Promise<T>,
  onSuccess: (value: T) => void,
  options?: { readonly noContent?: boolean }
): Promise<void> {
  if (isSuccessFault(fault.kind) || (options?.noContent && fault.kind === 'corrupt_json')) {
    const result = await op();
    onSuccess(result);
    return;
  }

  let caught: unknown;
  try {
    await op();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();

  if (fault.kind === 'loss') {
    expect(caught).toBeInstanceOf(TypeError);
    return;
  }
  if (fault.kind === 'timeout') {
    expect(caught).toBeInstanceOf(DOMException);
    expect((caught as DOMException).name).toBe('AbortError');
    return;
  }
  if (fault.kind === 'corrupt_json') {
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).code).toBe('INVALID_API_RESPONSE');
    return;
  }
  const expectedStatus = HTTP_ERROR_STATUS_BY_FAULT[fault.kind];
  expect(expectedStatus).toBeDefined();
  expect(caught).toBeInstanceOf(ApiClientError);
  expect((caught as ApiClientError).status).toBe(expectedStatus);
}

const courseGen: gs.PrintableGenerator<UiRecipeCourse> = gs.sampledFrom([...UI_RECIPE_COURSES]);
const sortModeGen: gs.PrintableGenerator<UiRecipeSortMode> = gs.sampledFrom([...UI_RECIPE_SORT_MODES]);
const cardSideGen: gs.PrintableGenerator<UiRecipeCardSide> = gs.sampledFrom([...UI_RECIPE_CARD_SIDES]);

const tokenGen: gs.PrintableGenerator<string> = gs.sampledFrom([
  'apple',
  'pie',
  'Grandma',
  'Holiday',
  'stew',
  'bread',
  'cinnamon',
  'soup',
  'sourdough',
  'berry',
  'Sunday',
  'harvest',
]);

const slugGen: gs.PrintableGenerator<string> = gs
  .tuples(
    gs.sampledFrom(['apple', 'honey', 'grandma', 'sunday', 'autumn', 'berry', 'rye']),
    gs.sampledFrom(['pie', 'biscuits', 'stew', 'loaf', 'cake', 'soup', 'jam']),
    gs.integers({ minValue: 1, maxValue: 99 })
  )
  .map(([a, b, n]) => `${a}-${b}-${n}`);

const isoTimestampGen: gs.PrintableGenerator<string> = gs
  .tuples(
    gs.integers({ minValue: 2020, maxValue: 2026 }),
    gs.integers({ minValue: 1, maxValue: 12 }),
    gs.integers({ minValue: 1, maxValue: 28 }),
    gs.integers({ minValue: 0, maxValue: 23 })
  )
  .map(
    ([y, m, d, h]) =>
      `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`
  );

const ingredientGen: gs.PrintableGenerator<UiRecipeIngredient> = gs.record({
  id: gs.integers({ minValue: 1, maxValue: 999 }).map((n) => `ing_${n}`),
  quantity: gs.sampledFrom(['', '1', '2', '1/2', '3/4', '1 1/2', '½', '2¼', '2-3', 'to taste']),
  unit: gs.sampledFrom(['', 'cup', 'cups', 'tbsp', 'tsp', 'oz', 'lb']),
  item: gs.sampledFrom(['flour', 'sugar', 'butter', 'apples', 'salt', 'cinnamon', 'milk', 'eggs']),
  note: gs.sampledFrom(['', 'sifted', 'melted', 'finely chopped', 'room temp']),
  group: gs.sampledFrom(['', '  ', 'Crust', ' Crust ', 'Filling', 'Topping', 'Sauce']),
});

const recipeDetailGen: gs.PrintableGenerator<UiRecipeDetail> = gs
  .record({
    idNum: gs.integers({ minValue: 1, maxValue: 5000 }),
    slug: slugGen,
    titleWord1: tokenGen,
    titleWord2: tokenGen,
    summary: gs.oneOf(tokenGen, gs.text({ minSize: 0, maxSize: 24 })),
    provenance_note: gs.oneOf(tokenGen, gs.text({ minSize: 0, maxSize: 24 })),
    source_era: gs.sampledFrom(['', '1940s', '1952', '1970s']),
    prep_minutes: gs.oneOf(gs.none(), gs.integers({ minValue: 0, maxValue: 240 })),
    cook_minutes: gs.oneOf(gs.none(), gs.integers({ minValue: 0, maxValue: 360 })),
    servings: gs.sampledFrom(['', '4 servings', '8 slices', '12 cookies', '1/2 loaf']),
    course: courseGen,
    tags: gs.arrays(
      gs.sampledFrom(['holiday', 'Holiday', 'family', 'quick', 'winter', 'baking', 'heirloom']),
      {
        minSize: 0,
        maxSize: 4,
      }
    ),
    attributed_person_id: gs.oneOf(gs.none(), gs.sampledFrom(['p1', 'p2', 'p3'])),
    cover_photo_url: gs.oneOf(
      gs.none(),
      gs.sampledFrom(['/api/media/pie.jpg', '/api/media/loaf.png', 'https://cdn.example/dish.webp'])
    ),
    star_count: gs.integers({ minValue: 0, maxValue: 50 }),
    comment_count: gs.integers({ minValue: 0, maxValue: 20 }),
    viewer_has_starred: gs.booleans(),
    version: gs.integers({ minValue: 1, maxValue: 10 }),
    created_at: isoTimestampGen,
    updated_at: isoTimestampGen,
    ingredients: gs.arrays(ingredientGen, { minSize: 0, maxSize: 4 }),
  })
  .map((r) => ({
    id: `rec_${r.idNum}`,
    slug: r.slug,
    title: `${r.titleWord1} ${r.titleWord2}`,
    summary: r.summary,
    story_md: 'Passed down on a handwritten index card.',
    ingredients: r.ingredients,
    steps: [{ id: 'stp_1', instruction: 'Mix and bake until golden.', note: '' }],
    prep_minutes: r.prep_minutes,
    cook_minutes: r.cook_minutes,
    servings: r.servings,
    course: r.course,
    tags: r.tags,
    provenance_note: r.provenance_note,
    source_era: r.source_era,
    attributed_person_id: r.attributed_person_id,
    attributed_person: r.attributed_person_id
      ? { id: r.attributed_person_id, slug: `person-${r.attributed_person_id}`, full_name: 'Ancestor' }
      : null,
    cover_photo_id: r.cover_photo_url ? 'ph_cover' : null,
    cover_photo_url: r.cover_photo_url,
    star_count: r.star_count,
    comment_count: r.comment_count,
    viewer_has_starred: r.viewer_has_starred,
    version: r.version,
    created_by_name: 'Micah',
    updated_by_name: 'Micah',
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));

const recipePhotoGen: gs.PrintableGenerator<UiRecipePhoto> = gs.record({
  id: gs.integers({ minValue: 1, maxValue: 999 }).map((n) => `ph_${n}`),
  recipe_id: gs.just('rec_1'),
  url: gs.sampledFrom(['/api/media/card-front.jpg', '/api/media/dish.png', 'https://cdn.example/photo.webp']),
  mime_type: gs.sampledFrom(['image/jpeg', 'image/png', 'image/webp'] as const),
  size_bytes: gs.integers({ minValue: 128, maxValue: 4_000_000 }),
  width: gs.oneOf(gs.none(), gs.integers({ minValue: 100, maxValue: 4000 })),
  height: gs.oneOf(gs.none(), gs.integers({ minValue: 100, maxValue: 4000 })),
  orientation: gs.integers({ minValue: 1, maxValue: 8 }),
  caption: gs.sampledFrom(['', 'Card Front', 'Finished pie']),
  card_side: cardSideGen,
  sort_order: gs.integers({ minValue: 0, maxValue: 20 }),
  uploaded_by_name: gs.just('Micah'),
  created_at: isoTimestampGen,
});

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeCreatePayload(recipe: UiRecipeDetail): UiCreateRecipePayload {
  return {
    title: recipe.title,
    slug: recipe.slug,
    summary: recipe.summary,
    story_md: recipe.story_md,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
    prep_minutes: recipe.prep_minutes,
    cook_minutes: recipe.cook_minutes,
    servings: recipe.servings,
    course: recipe.course,
    tags: recipe.tags,
    provenance_note: recipe.provenance_note,
    source_era: recipe.source_era,
    attributed_person_id: recipe.attributed_person_id,
  };
}

function makeUpdatePayload(recipe: UiRecipeDetail): UiUpdateRecipePayload {
  return {
    ...makeCreatePayload(recipe),
    expected_version: recipe.version,
  };
}

describe('recipesClient under deterministic netem fault injection', () => {
  it('enforces CRUD fault taxonomy, URL resolution, and query clamping across all netem faults', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 6, maxSize: 6, allowedKinds: ALL_NETEM_FAULTS }));
      const recipe = tc.draw(recipeDetailGen);
      const photo = tc.draw(recipePhotoGen);
      const personId = tc.draw(gs.sampledFrom(['p1', 'p 2/special', 'ancestor-42']));
      const rawLimit = tc.draw(gs.integers({ minValue: -10, maxValue: 150 }));

      const seenUrls: string[] = [];
      const baseFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        seenUrls.push(`${method} ${url}`);

        if (method === 'GET' && url.includes('/by-person/')) {
          return makeJsonResponse({
            person_id: personId,
            recipes: [recipe],
            total: 1,
          });
        }
        if (method === 'GET' && url.includes(`/api/plugins/recipes/${encodeURIComponent(recipe.slug)}`)) {
          return makeJsonResponse({
            recipe,
            photos: [photo],
            viewer_has_starred: recipe.viewer_has_starred,
            permissions: {
              can_edit: true,
              can_delete: true,
              can_upload: true,
              can_star: true,
              can_comment: true,
            },
          });
        }
        if (method === 'GET' && url.includes('/api/plugins/recipes')) {
          return makeJsonResponse({
            recipes: [recipe],
            total: 1,
            limit: 40,
            offset: 0,
            facets: { courses: [recipe.course], tags: recipe.tags.map((t) => t.toLowerCase()) },
          });
        }
        if (method === 'POST' || method === 'PATCH') {
          return makeJsonResponse({ recipe });
        }
        if (method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        return makeJsonResponse({ error: 'NOT_FOUND', message: 'Not found' }, 404);
      };

      const netem = createHegelNetemFetch(baseFetch, schedule);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      const expectedCoverUrl =
        recipe.cover_photo_url === null
          ? null
          : /^https?:\/\//i.test(recipe.cover_photo_url)
            ? recipe.cover_photo_url
            : `${API_BASE}${recipe.cover_photo_url}`;
      const expectedPhotoUrl = /^https?:\/\//i.test(photo.url) ? photo.url : `${API_BASE}${photo.url}`;

      // 0: listRecipes
      await assertFaultHandled(
        schedule[0]!,
        () => client.listRecipes({ course: recipe.course, limit: rawLimit }),
        (res) => {
          expect(res).not.toBeNull();
          expect(res?.recipes[0]?.cover_photo_url).toBe(expectedCoverUrl);
        }
      );

      // 1: getRecipe
      await assertFaultHandled(
        schedule[1]!,
        () => client.getRecipe(recipe.slug),
        (res) => {
          expect(res).not.toBeNull();
          expect(res?.recipe.cover_photo_url).toBe(expectedCoverUrl);
          expect(res?.photos[0]?.url).toBe(expectedPhotoUrl);
        }
      );

      // 2: listRecipesByPerson
      await assertFaultHandled(
        schedule[2]!,
        () => client.listRecipesByPerson(personId, { limit: rawLimit }),
        (res) => {
          expect(res).not.toBeNull();
          expect(res?.recipes[0]?.cover_photo_url).toBe(expectedCoverUrl);
          const expectedClamped = Math.max(1, Math.min(100, Math.trunc(rawLimit)));
          const matchingUrl = seenUrls.find((entry) => entry.includes('/by-person/'));
          expect(matchingUrl).toContain(`limit=${expectedClamped}`);
        }
      );

      // 3: createRecipe
      await assertFaultHandled(
        schedule[3]!,
        () => client.createRecipe!(makeCreatePayload(recipe)),
        (res) => {
          expect(res.recipe.id).toBe(recipe.id);
          expect(res.recipe.cover_photo_url).toBe(expectedCoverUrl);
        }
      );

      // 4: updateRecipe
      await assertFaultHandled(
        schedule[4]!,
        () => client.updateRecipe!(recipe.slug, makeUpdatePayload(recipe)),
        (res) => {
          expect(res.recipe.id).toBe(recipe.id);
          expect(res.recipe.cover_photo_url).toBe(expectedCoverUrl);
        }
      );

      // 5: deleteRecipe (uses deleteNoContent: 200 corrupt_json resolves void)
      await assertFaultHandled(
        schedule[5]!,
        () => client.deleteRecipe!(recipe.slug),
        (res) => {
          expect(res).toBeUndefined();
        },
        { noContent: true }
      );

      expect(netem.callCount()).toBe(6);
    }, PASS5_SETTINGS);
  });

  it('returns null on 404 for read methods while throwing ApiClientError(404) for mutations', async () => {
    await hegel.testAsync(async (tc) => {
      const slug = tc.draw(slugGen);
      const recipe = tc.draw(recipeDetailGen);
      const okFault = tc.draw(netemFaultGen(['ok', 'delay_reorder']));
      const notFoundFetch = async (): Promise<Response> =>
        makeJsonResponse({ error: 'NOT_FOUND', message: 'Missing resource' }, 404);

      const netem = createHegelNetemFetch(notFoundFetch, [okFault]);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      expect(await client.listRecipes()).toBeNull();
      expect(await client.getRecipe(slug)).toBeNull();
      expect(await client.listRecipesByPerson('missing-person')).toBeNull();
      expect(await client.listRecipeComments!(slug)).toBeNull();

      await expect(client.updateRecipe!(slug, makeUpdatePayload(recipe))).rejects.toMatchObject({
        status: 404,
      });
      await expect(client.deleteRecipe!(slug)).rejects.toMatchObject({ status: 404 });
      await expect(client.starRecipe!(slug)).rejects.toMatchObject({ status: 404 });
      await expect(client.unstarRecipe!(slug)).rejects.toMatchObject({ status: 404 });
    }, PASS5_SETTINGS);
  });

  it('isolates concurrent delay_reorder getRecipe responses and honors AbortSignal cancellation', async () => {
    await hegel.testAsync(async (tc) => {
      const slugs = tc.draw(gs.arrays(slugGen, { minSize: 2, maxSize: 4 }).map((arr) => [...new Set(arr)]));
      if (slugs.length < 2) {
        return;
      }
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: slugs.length,
          maxSize: slugs.length,
          allowedKinds: ['ok', 'delay_reorder'],
        })
      );
      const template = tc.draw(recipeDetailGen);

      const baseFetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const slug = decodeURIComponent(url.split('/').pop() ?? '');
        return makeJsonResponse({
          recipe: { ...template, id: `id-${slug}`, slug, title: `Title ${slug}` },
          photos: [],
          viewer_has_starred: false,
          permissions: {
            can_edit: false,
            can_delete: false,
            can_upload: false,
            can_star: true,
            can_comment: true,
          },
        });
      };

      const netem = createHegelNetemFetch(baseFetch, schedule);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      const results = await Promise.all(slugs.map((slug) => client.getRecipe(slug)));
      for (const [idx, slug] of slugs.entries()) {
        expect(results[idx]?.recipe.slug).toBe(slug);
        expect(results[idx]?.recipe.id).toBe(`id-${slug}`);
      }

      // Pre-aborted signal must reject with AbortError
      const ac = new AbortController();
      ac.abort();
      await expect(client.getRecipe(slugs[0]!, { signal: ac.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
    }, PASS5_SETTINGS);
  });

  it('preserves idempotent star/unstar favorites state under netem faults and duplicate_replay', async () => {
    await hegel.testAsync(async (tc) => {
      const ops = tc.draw(gs.arrays(gs.sampledFrom(['star', 'unstar'] as const), { minSize: 1, maxSize: 6 }));
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: ops.length,
          maxSize: ops.length,
          allowedKinds: ALL_NETEM_FAULTS,
        })
      );
      const baseCount = tc.draw(gs.integers({ minValue: 0, maxValue: 25 }));
      let serverStarred = tc.draw(gs.booleans());
      let serverStarCount = baseCount + (serverStarred ? 1 : 0);

      const baseFetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST') {
          if (!serverStarred) {
            serverStarred = true;
            serverStarCount += 1;
          }
        } else if (method === 'DELETE') {
          if (serverStarred) {
            serverStarred = false;
            serverStarCount = Math.max(0, serverStarCount - 1);
          }
        }
        return makeJsonResponse({
          recipe_id: 'rec_1',
          star_count: serverStarCount,
          viewer_has_starred: serverStarred,
        });
      };

      const netem = createHegelNetemFetch(baseFetch, schedule);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      for (const [idx, op] of ops.entries()) {
        const fault = schedule[idx]!;
        await assertFaultHandled(
          fault,
          () => (op === 'star' ? client.starRecipe!('rec_1') : client.unstarRecipe!('rec_1')),
          (res) => {
            expect(res.recipe_id).toBe('rec_1');
            expect(res.viewer_has_starred).toBe(op === 'star');
            expect(res.star_count).toBeGreaterThanOrEqual(0);
            expect(res.star_count).toBe(baseCount + (op === 'star' ? 1 : 0));
          }
        );
      }
    }, PASS5_SETTINGS);
  });

  it('handles comment CRUD endpoints cleanly under netem fault schedules', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 4, maxSize: 4, allowedKinds: ALL_NETEM_FAULTS }));
      const bodyMd = tc.draw(gs.sampledFrom(['Great pie!', 'Added extra cinnamon.', 'Family favorite']));
      const parentId = tc.draw(gs.oneOf(gs.none(), gs.just('c_root')));
      const comment: UiRecipeComment = {
        id: 'c_1',
        parent_comment_id: parentId,
        depth: parentId ? 1 : 0,
        deleted: false,
        deleted_by_role: null,
        author_name: 'Micah',
        author_key: 'u_1',
        body_md: bodyMd,
        created_at: '2026-01-01T00:00:00Z',
        edited_at: null,
        can_edit: true,
        can_delete: true,
      };

      let capturedPostBody: Record<string, unknown> | null = null;
      const baseFetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET') {
          return makeJsonResponse({ recipe_id: 'rec_1', comments: [comment], comment_count: 1 });
        }
        if (method === 'POST') {
          capturedPostBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return makeJsonResponse({ comment, comment_count: 1 });
        }
        if (method === 'PATCH') {
          return makeJsonResponse({ comment: { ...comment, edited_at: '2026-01-02T00:00:00Z' } });
        }
        return new Response(null, { status: 204 });
      };

      const netem = createHegelNetemFetch(baseFetch, schedule);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      await assertFaultHandled(
        schedule[0]!,
        () => client.listRecipeComments!('rec_1'),
        (res) => {
          expect(res?.comments).toHaveLength(1);
        }
      );
      await assertFaultHandled(
        schedule[1]!,
        () => client.createRecipeComment!('rec_1', { body_md: bodyMd, parent_comment_id: parentId }),
        (res) => {
          expect(res.comment.body_md).toBe(bodyMd);
          expect(capturedPostBody).toEqual({ body_md: bodyMd, parent_comment_id: parentId ?? null });
        }
      );
      await assertFaultHandled(
        schedule[2]!,
        () => client.updateRecipeComment!('rec_1', 'c_1', { body_md: `${bodyMd} (edited)` }),
        (res) => {
          expect(res.comment.edited_at).toBe('2026-01-02T00:00:00Z');
        }
      );
      await assertFaultHandled(
        schedule[3]!,
        () => client.deleteRecipeComment!('rec_1', 'c_1'),
        (res) => {
          expect(res).toBeUndefined();
        },
        { noContent: true }
      );
    }, PASS5_SETTINGS);
  });

  it('validates media upload FormData fields, photo management, and URL resolution under netem faults', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 4, maxSize: 4, allowedKinds: ALL_NETEM_FAULTS }));
      const photo = tc.draw(recipePhotoGen);
      const caption = tc.draw(gs.oneOf(gs.none(), gs.sampledFrom(['', '   ', '  Front of card  ', 'Dish'])));
      const cardSide = tc.draw(gs.oneOf(gs.none(), cardSideGen));
      const setCover = tc.draw(gs.oneOf(gs.none(), gs.booleans()));
      const sortOrder = tc.draw(gs.oneOf(gs.none(), gs.integers({ minValue: 0, maxValue: 15 })));
      const filename = tc.draw(gs.sampledFrom(['card.jpg', 'recipe-page.png', 'dish.webp']));

      let receivedFormData: FormData | null = null;
      let receivedReorderBody: unknown = null;

      const baseFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST' && url.endsWith('/photos')) {
          receivedFormData = init?.body instanceof FormData ? init.body : null;
          return makeJsonResponse({ photo, cover_photo_id: setCover ? photo.id : null });
        }
        if (method === 'PATCH' && url.includes('/photos/')) {
          return makeJsonResponse({ photo, cover_photo_id: photo.id });
        }
        if (method === 'POST' && url.endsWith('/photos/reorder')) {
          receivedReorderBody = JSON.parse(String(init?.body ?? '{}'));
          return makeJsonResponse({ photos: [photo] });
        }
        if (method === 'DELETE' && url.includes('/photos/')) {
          return new Response(null, { status: 204 });
        }
        return makeJsonResponse({ error: 'NOT_FOUND', message: 'Not found' }, 404);
      };

      const netem = createHegelNetemFetch(baseFetch, schedule);
      const client = createHttpRecipesClient({ apiBaseUrl: API_BASE, fetchImpl: netem.fetch });

      const expectedPhotoUrl = /^https?:\/\//i.test(photo.url) ? photo.url : `${API_BASE}${photo.url}`;
      const file = new File(['binary-image-bytes'], filename, { type: photo.mime_type });

      // 0: uploadRecipePhoto
      await assertFaultHandled(
        schedule[0]!,
        () =>
          client.uploadRecipePhoto!('rec_1', {
            file,
            ...(caption !== null ? { caption } : {}),
            ...(cardSide !== null ? { card_side: cardSide } : {}),
            ...(setCover !== null ? { set_cover: setCover } : {}),
            ...(sortOrder !== null ? { sort_order: sortOrder } : {}),
          }),
        (res) => {
          expect(res.photo.url).toBe(expectedPhotoUrl);
          expect(receivedFormData).not.toBeNull();
          const uploadedFile = receivedFormData?.get('file');
          expect(uploadedFile).toBeInstanceOf(File);
          expect((uploadedFile as File).name).toBe(filename);

          const trimmedCaption = caption?.trim() ?? '';
          if (trimmedCaption.length > 0) {
            expect(receivedFormData?.get('caption')).toBe(trimmedCaption);
          } else {
            expect(receivedFormData?.has('caption')).toBe(false);
          }
          if (cardSide !== null) {
            expect(receivedFormData?.get('card_side')).toBe(cardSide);
          } else {
            expect(receivedFormData?.has('card_side')).toBe(false);
          }
          if (setCover === true) {
            expect(receivedFormData?.get('set_cover')).toBe('true');
          } else {
            expect(receivedFormData?.has('set_cover')).toBe(false);
          }
          if (sortOrder !== null) {
            expect(receivedFormData?.get('sort_order')).toBe(String(sortOrder));
          } else {
            expect(receivedFormData?.has('sort_order')).toBe(false);
          }
        }
      );

      // 1: updateRecipePhoto
      await assertFaultHandled(
        schedule[1]!,
        () => client.updateRecipePhoto!('rec_1', photo.id, { caption: 'Updated caption', set_cover: true }),
        (res) => {
          expect(res.photo.url).toBe(expectedPhotoUrl);
        }
      );

      // 2: reorderRecipePhotos
      await assertFaultHandled(
        schedule[2]!,
        () => client.reorderRecipePhotos!('rec_1', [photo.id]),
        (res) => {
          expect(res.photos).toHaveLength(1);
          expect(res.photos[0]?.url).toBe(expectedPhotoUrl);
          expect(receivedReorderBody).toEqual({ photo_ids: [photo.id] });
        }
      );

      // 3: deleteRecipePhoto
      await assertFaultHandled(
        schedule[3]!,
        () => client.deleteRecipePhoto!('rec_1', photo.id),
        (res) => {
          expect(res).toBeUndefined();
        },
        { noContent: true }
      );
    }, PASS5_SETTINGS);
  });
});

describe('recipesModel pure invariants', () => {
  it('enforces filtering soundness, search normalization, facet completeness, and pagination invariants', () => {
    hegel.test((tc) => {
      const recipes = tc.draw(gs.arrays(recipeDetailGen, { minSize: 0, maxSize: 12 }));
      const q = tc.draw(gs.oneOf(gs.just(''), tokenGen, gs.text({ minSize: 0, maxSize: 10 })));
      const course = tc.draw(gs.oneOf(gs.none(), courseGen));
      const tag = tc.draw(gs.oneOf(gs.none(), gs.sampledFrom(['holiday', 'Holiday', 'family', 'baking'])));
      const favorites = tc.draw(gs.booleans());
      const attributedPersonId = tc.draw(gs.oneOf(gs.none(), gs.sampledFrom(['p1', 'p2'])));
      const sort = tc.draw(sortModeGen);
      const limit = tc.draw(gs.integers({ minValue: -5, maxValue: 120 }));
      const offset = tc.draw(gs.integers({ minValue: -3, maxValue: 15 }));

      const snapshotBefore = JSON.stringify(recipes);
      const params: RecipesListQueryParams = {
        q,
        ...(course ? { course } : {}),
        ...(tag ? { tag } : {}),
        favorites,
        ...(attributedPersonId ? { attributed_person_id: attributedPersonId } : {}),
        sort,
        limit,
        offset,
      };

      const res = filterStaticRecipes(recipes, params);

      // Non-mutating
      expect(JSON.stringify(recipes)).toBe(snapshotBefore);

      // Clamped pagination bounds
      const expectedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
      const expectedOffset = Math.max(0, Math.trunc(offset));
      expect(res.limit).toBe(expectedLimit);
      expect(res.offset).toBe(expectedOffset);
      expect(res.recipes.length).toBe(Math.max(0, Math.min(expectedLimit, res.total - expectedOffset)));

      // Filter soundness on every returned recipe
      const normalizedNeedle = q.trim().toLowerCase();
      const normalizedTag = tag?.trim().toLowerCase() ?? '';
      for (const item of res.recipes) {
        if (course) {
          expect(item.course).toBe(course);
        }
        if (normalizedTag) {
          expect(item.tags.some((t) => t.toLowerCase() === normalizedTag)).toBe(true);
        }
        if (attributedPersonId) {
          expect(item.attributed_person_id).toBe(attributedPersonId);
        }
        if (favorites) {
          expect(item.viewer_has_starred).toBe(true);
        }
        if (normalizedNeedle) {
          const hit =
            item.title.toLowerCase().includes(normalizedNeedle) ||
            item.summary.toLowerCase().includes(normalizedNeedle) ||
            item.provenance_note.toLowerCase().includes(normalizedNeedle) ||
            item.tags.some((t) => t.toLowerCase().includes(normalizedNeedle));
          expect(hit).toBe(true);
        }
      }

      // Facets are deduplicated, sorted, and reflect the entire input catalog
      expect(new Set(res.facets.courses).size).toBe(res.facets.courses.length);
      expect(new Set(res.facets.tags).size).toBe(res.facets.tags.length);
      expect(res.facets.courses).toEqual([...res.facets.courses].toSorted((a, b) => a.localeCompare(b)));
      expect(res.facets.tags).toEqual([...res.facets.tags].toSorted((a, b) => a.localeCompare(b)));
      for (const r of recipes) {
        expect(res.facets.courses).toContain(r.course);
        for (const t of r.tags) {
          expect(res.facets.tags).toContain(t.toLowerCase());
        }
      }

      // Search & tag normalization invariance (case + whitespace)
      const normalizedVariant = filterStaticRecipes(recipes, {
        ...params,
        q: `  ${q.toUpperCase()}  `,
        ...(tag ? { tag: `  ${tag.toUpperCase()}  ` } : {}),
      });
      expect(normalizedVariant.total).toBe(res.total);
      expect(normalizedVariant.recipes.map((r) => r.id)).toEqual(res.recipes.map((r) => r.id));

      // Filter monotonicity: removing all filters cannot decrease total
      const unfiltered = filterStaticRecipes(recipes, { sort });
      expect(res.total).toBeLessThanOrEqual(unfiltered.total);

      // Pagination completeness: chunking with limit=3 reconstructs the full sorted set
      const full = filterStaticRecipes(recipes, { ...params, limit: 100, offset: 0 });
      const pagedIds: string[] = [];
      for (let off = 0; off < full.total; off += 3) {
        const page = filterStaticRecipes(recipes, { ...params, limit: 3, offset: off });
        pagedIds.push(...page.recipes.map((r) => r.id));
      }
      expect(pagedIds).toEqual(full.recipes.map((r) => r.id));
    }, PASS5_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: filterStaticRecipes (packages/ui/src/lib/recipesModel.ts:570)
  // checks `if (params.attributed_person_id && recipe.attributed_person_id !== params.attributed_person_id)`
  // without trimming `params.attributed_person_id`, diverging from `buildRecipesListQueryString`
  // (packages/ui/src/lib/recipesModel.ts:521-523) which trims `attributed_person_id` and omits
  // whitespace-only values. Passing whitespace-only `' '` or padded `' p1 '` causes static mode
  // to return 0 recipes instead of matching server query semantics.
  it('treats whitespace-only or padded attributed_person_id consistently with buildRecipesListQueryString', () => {
    hegel.test((tc) => {
      const recipes = tc.draw(gs.arrays(recipeDetailGen, { minSize: 1, maxSize: 6 }));
      const paddedWhitespace = tc.draw(gs.sampledFrom([' ', '   ', '\t']));
      const qs = buildRecipesListQueryString({ attributed_person_id: paddedWhitespace });
      expect(qs).toBe('');
      const filtered = filterStaticRecipes(recipes, { attributed_person_id: paddedWhitespace });
      expect(filtered.total).toBe(recipes.length);
    }, PASS5_SETTINGS);
  });

  it('enforces sorting total-order invariants and catalog sort normalization', () => {
    hegel.test((tc) => {
      const recipes = tc.draw(gs.arrays(recipeDetailGen, { minSize: 0, maxSize: 12 }));

      // 'stars' and 'most_starred' are identical
      const byStars = filterStaticRecipes(recipes, { sort: 'stars', limit: 100 });
      const byMostStarred = filterStaticRecipes(recipes, { sort: 'most_starred', limit: 100 });
      expect(byStars.recipes.map((r) => r.id)).toEqual(byMostStarred.recipes.map((r) => r.id));

      for (let i = 1; i < byStars.recipes.length; i += 1) {
        const prev = byStars.recipes[i - 1]!;
        const curr = byStars.recipes[i]!;
        expect(prev.star_count).toBeGreaterThanOrEqual(curr.star_count);
        if (prev.star_count === curr.star_count) {
          const updatedCmp = curr.updated_at.localeCompare(prev.updated_at);
          expect(updatedCmp).toBeLessThanOrEqual(0);
          if (updatedCmp === 0) {
            const createdCmp = curr.created_at.localeCompare(prev.created_at);
            expect(createdCmp).toBeLessThanOrEqual(0);
            if (createdCmp === 0) {
              expect(prev.id.localeCompare(curr.id)).toBeLessThanOrEqual(0);
            }
          }
        }
      }

      // 'alpha' ordering
      const byAlpha = filterStaticRecipes(recipes, { sort: 'alpha', limit: 100 });
      for (let i = 1; i < byAlpha.recipes.length; i += 1) {
        const prev = byAlpha.recipes[i - 1]!;
        const curr = byAlpha.recipes[i]!;
        const titleCmp = prev.title.toLowerCase().localeCompare(curr.title.toLowerCase());
        expect(titleCmp).toBeLessThanOrEqual(0);
        if (titleCmp === 0) {
          const createdCmp = curr.created_at.localeCompare(prev.created_at);
          expect(createdCmp).toBeLessThanOrEqual(0);
          if (createdCmp === 0) {
            expect(prev.id.localeCompare(curr.id)).toBeLessThanOrEqual(0);
          }
        }
      }

      // 'newest' ordering
      const byNewest = filterStaticRecipes(recipes, { sort: 'newest', limit: 100 });
      for (let i = 1; i < byNewest.recipes.length; i += 1) {
        const prev = byNewest.recipes[i - 1]!;
        const curr = byNewest.recipes[i]!;
        const createdCmp = curr.created_at.localeCompare(prev.created_at);
        expect(createdCmp).toBeLessThanOrEqual(0);
        if (createdCmp === 0) {
          expect(prev.id.localeCompare(curr.id)).toBeLessThanOrEqual(0);
        }
      }

      // normalizeCatalogSortMode always returns a valid catalog sort option
      const rawSort = tc.draw(
        gs.oneOf(gs.none(), gs.sampledFrom(['stars', 'most_starred', 'newest', 'alpha', 'invalid', '']))
      );
      const normalized = normalizeCatalogSortMode(rawSort);
      expect(['most_starred', 'newest', 'alpha']).toContain(normalized);
      if (rawSort === 'newest' || rawSort === 'alpha' || rawSort === 'most_starred') {
        expect(normalized).toBe(rawSort);
      } else {
        expect(normalized).toBe('most_starred');
      }
    }, PASS5_SETTINGS);
  });

  it('normalizes buildRecipesListQueryString parameters cleanly and safely', () => {
    hegel.test((tc) => {
      const q = tc.draw(gs.oneOf(gs.just(''), gs.just('   '), gs.text({ minSize: 1, maxSize: 15 })));
      const tag = tc.draw(
        gs.oneOf(gs.just(''), gs.just('  '), gs.sampledFrom([' Holiday ', 'BAKING', 'pie']))
      );
      const course = tc.draw(gs.oneOf(gs.none(), courseGen));
      const favorites = tc.draw(gs.booleans());
      const sort = tc.draw(gs.oneOf(gs.none(), sortModeGen));
      const limit = tc.draw(gs.oneOf(gs.none(), gs.integers({ minValue: -20, maxValue: 250 })));
      const offset = tc.draw(gs.oneOf(gs.none(), gs.integers({ minValue: -10, maxValue: 500 })));

      const qs = buildRecipesListQueryString({
        q,
        tag,
        ...(course ? { course } : {}),
        favorites,
        ...(sort ? { sort } : {}),
        ...(limit !== null ? { limit } : {}),
        ...(offset !== null ? { offset } : {}),
      });

      expect(qs === '' || qs.startsWith('?')).toBe(true);
      const parsed = new URLSearchParams(qs);

      if (q.trim().length > 0) {
        expect(parsed.get('q')).toBe(q.trim());
      } else {
        expect(parsed.has('q')).toBe(false);
      }

      if (tag.trim().length > 0) {
        expect(parsed.get('tag')).toBe(tag.trim().toLowerCase());
      } else {
        expect(parsed.has('tag')).toBe(false);
      }

      if (favorites) {
        expect(parsed.get('favorites')).toBe('1');
      } else {
        expect(parsed.has('favorites')).toBe(false);
      }

      if (limit !== null) {
        expect(Number(parsed.get('limit'))).toBe(Math.max(1, Math.min(100, Math.trunc(limit))));
      } else {
        expect(parsed.has('limit')).toBe(false);
      }

      if (offset !== null && offset > 0) {
        expect(Number(parsed.get('offset'))).toBe(Math.trunc(offset));
      } else {
        expect(parsed.has('offset')).toBe(false);
      }
    }, PASS5_SETTINGS);
  });

  it('upholds ingredient and servings scaling invariants across culinary formats and factors', () => {
    hegel.test((tc) => {
      const whole = tc.draw(gs.integers({ minValue: 1, maxValue: 20 }));
      const factor = tc.draw(gs.sampledFrom([...RECIPE_SCALE_FACTORS]));
      const nonPositiveFactor = tc.draw(gs.sampledFrom([0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY]));
      const ingredient = tc.draw(ingredientGen);

      // Identity at factor = 1 and non-positive/non-finite factors
      expect(scaleRecipeQuantity(`  ${whole}  `, 1)).toBe(String(whole));
      expect(scaleRecipeQuantity(`  ${whole}  `, nonPositiveFactor)).toBe(String(whole));
      expect(scaleRecipeIngredient(ingredient, 1)).toBe(ingredient);

      // Integer scaling by integer factors is exact
      if (Number.isInteger(factor)) {
        expect(scaleRecipeQuantity(String(whole), factor)).toBe(String(whole * factor));
      }

      // Range scaling preserves separator and scales both bounds when factor !== 1
      const sep = tc.draw(gs.sampledFrom(['-', '–'] as const));
      const right = whole + tc.draw(gs.integers({ minValue: 1, maxValue: 10 }));
      if (Number.isInteger(factor) && factor !== 1) {
        expect(scaleRecipeQuantity(`${whole} ${sep} ${right}`, factor)).toBe(
          `${whole * factor}${sep}${right * factor}`
        );
      }

      // Division-by-zero fractions never produce NaN or Infinity
      const zeroDenom = tc.draw(gs.sampledFrom(['1/0', '2 3/0', '0/0']));
      const zeroDenomResult = scaleRecipeQuantity(zeroDenom, factor);
      expect(zeroDenomResult).toBe(zeroDenom);
      expect(zeroDenomResult).not.toContain('NaN');
      expect(zeroDenomResult).not.toContain('Infinity');

      // Non-numeric culinary quantities are preserved verbatim (trimmed)
      const nonNumeric = tc.draw(gs.sampledFrom(['to taste', 'pinch', 'a handful', 'as needed']));
      expect(scaleRecipeQuantity(` ${nonNumeric} `, factor)).toBe(nonNumeric);

      // scaleRecipeIngredient preserves all other fields
      const scaledIng = scaleRecipeIngredient(ingredient, factor);
      expect(scaledIng.id).toBe(ingredient.id);
      expect(scaledIng.unit).toBe(ingredient.unit);
      expect(scaledIng.item).toBe(ingredient.item);
      expect(scaledIng.note).toBe(ingredient.note);
      expect(scaledIng.group).toBe(ingredient.group);
      expect(scaledIng.quantity).not.toContain('NaN');
      expect(scaledIng.quantity).not.toContain('Infinity');

      // scaleRecipeServingsLabel scales leading integer with non-breaking space
      const unitWord = tc.draw(gs.sampledFrom(['servings', 'slices', 'cookies', 'loaves']));
      if (Number.isInteger(factor)) {
        expect(scaleRecipeServingsLabel(`${whole} ${unitWord}`, factor)).toBe(
          `${whole * factor}\u00A0${unitWord}`
        );
      }
      expect(scaleRecipeServingsLabel('Serves a crowd', factor)).toBe('Serves a crowd');
    }, PASS5_SETTINGS);
  });

  it('preserves category/ingredient grouping, comment threading, optimistic stars, and tag/duration invariants', () => {
    hegel.test((tc) => {
      // 1. groupRecipeIngredients partition & order conservation
      const ingredients = tc.draw(gs.arrays(ingredientGen, { minSize: 0, maxSize: 15 }));
      const grouped = groupRecipeIngredients(ingredients);
      const flattened = grouped.flatMap((g) => g.items);
      expect(flattened.length).toBe(ingredients.length);
      expect(new Set(grouped.map((g) => g.group)).size).toBe(grouped.length);
      for (const group of grouped) {
        expect(group.items.length).toBeGreaterThan(0);
        for (const item of group.items) {
          expect(item.group.trim()).toBe(group.group);
          expect(formatRecipeIngredientLine(item)).toContain(item.item.trim());
        }
      }

      // 2. computeOptimisticStarState idempotency and non-negativity
      const starCount = tc.draw(gs.integers({ minValue: 0, maxValue: 50 }));
      const viewerStarred = tc.draw(gs.booleans());
      const targetStarred = tc.draw(gs.booleans());
      const once = computeOptimisticStarState(
        { star_count: starCount, viewer_has_starred: viewerStarred },
        targetStarred
      );
      const twice = computeOptimisticStarState(once, targetStarred);
      expect(twice).toEqual(once);
      expect(once.star_count).toBeGreaterThanOrEqual(0);
      expect(once.viewer_has_starred).toBe(targetStarred);

      // 3. groupRecipeCommentThreads & countActiveRecipeComments conservation
      const commentCount = tc.draw(gs.integers({ minValue: 0, maxValue: 10 }));
      const comments: UiRecipeComment[] = [];
      for (let i = 0; i < commentCount; i += 1) {
        const isReply = i > 0 && tc.draw(gs.booleans());
        const deleted = tc.draw(gs.booleans());
        comments.push({
          id: `c_${i}`,
          parent_comment_id: isReply ? 'c_0' : null,
          depth: isReply ? 1 : 0,
          deleted,
          deleted_by_role: deleted ? 'author' : null,
          author_name: 'Micah',
          author_key: 'u_1',
          body_md: `Comment ${i}`,
          created_at: '2026-01-01T00:00:00Z',
          edited_at: null,
          can_edit: true,
          can_delete: true,
        });
      }
      const threads = groupRecipeCommentThreads(comments);
      const totalThreaded = threads.reduce((acc, t) => acc + 1 + t.replies.length, 0);
      expect(totalThreaded).toBe(comments.length);
      expect(countActiveRecipeComments(comments)).toBe(comments.filter((c) => !c.deleted).length);

      // 4. Draft tag normalization, dedupe, cap at 20, and removal
      const rawTag = tc.draw(gs.sampledFrom(['#Holiday', '  Family-Recipe ', '###', 'bad!tag', 'quick']));
      const parsedTag = normalizeDraftTagInput(rawTag);
      if (parsedTag.ok) {
        expect(parsedTag.tag).toBe(parsedTag.tag?.toLowerCase());
        const added = addDraftTag([], rawTag);
        expect(added.tags).toEqual([parsedTag.tag]);
        const addedAgain = addDraftTag(added.tags, rawTag);
        expect(addedAgain.tags).toEqual([parsedTag.tag]);
        expect(removeDraftTag(added.tags, parsedTag.tag!)).toEqual([]);
      }

      // 5. moveDraftListItem preserves length and multiset
      const list = tc.draw(gs.arrays(gs.integers({ minValue: 1, maxValue: 50 }), { minSize: 0, maxSize: 8 }));
      const idx = tc.draw(gs.integers({ minValue: -1, maxValue: 9 }));
      const delta = tc.draw(gs.sampledFrom([-1, 1] as const));
      const moved = moveDraftListItem(list, idx, delta);
      expect(moved.length).toBe(list.length);
      expect([...moved].toSorted((a, b) => a - b)).toEqual([...list].toSorted((a, b) => a - b));

      // 6. Duration formatting and non-breaking unit spacing
      const prep = tc.draw(gs.oneOf(gs.none(), gs.integers({ minValue: -5, maxValue: 300 })));
      const cook = tc.draw(gs.oneOf(gs.none(), gs.integers({ minValue: -5, maxValue: 300 })));
      const formattedPrep = formatRecipeDuration(prep);
      if (prep === null || prep < 0) {
        expect(formattedPrep).toBeNull();
      } else {
        expect(formattedPrep).not.toBeNull();
      }
      if (prep === null && cook === null) {
        expect(formatTotalRecipeDuration(prep, cook)).toBeNull();
      }
      const nbsp = formatWithNonBreakingUnits('45 min');
      expect(nbsp).toBe('45\u00A0min');
    }, PASS5_SETTINGS);
  });

  it('matches createStaticRecipesClient behavior with filterStaticRecipes across arbitrary catalogs', async () => {
    await hegel.testAsync(async (tc) => {
      const recipes = tc.draw(gs.arrays(recipeDetailGen, { minSize: 0, maxSize: 8 }));
      const course = tc.draw(gs.oneOf(gs.none(), courseGen));
      const favorites = tc.draw(gs.booleans());
      const client = createStaticRecipesClient({ recipes });

      const listRes = await client.listRecipes({
        ...(course ? { course } : {}),
        favorites,
      });
      const expected = filterStaticRecipes(recipes, {
        ...(course ? { course } : {}),
        favorites,
      });
      expect(listRes).toEqual(expected);

      if (recipes.length > 0) {
        const target = recipes[0]!;
        const bySlug = await client.getRecipe(target.slug);
        expect(bySlug?.recipe.slug).toBe(target.slug);
        const byId = await client.getRecipe(target.id);
        expect(byId?.recipe.id).toBe(target.id);
      }
      expect(await client.getRecipe('definitely-nonexistent-slug')).toBeNull();
    }, PASS5_SETTINGS);
  });
});
