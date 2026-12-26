import { describe, expect, it } from 'vitest';
import { KinloomHttpError } from '../../errors.js';
import type { RecipesRepository } from './recipesRepository.js';
import { CreateRecipeInputSchema, UpdateRecipeInputSchema } from './schemas.js';

export type RecipesRepositoryFactory = () => Promise<{
  readonly repo: RecipesRepository;
  readonly dispose?: () => Promise<void>;
}>;

/**
 * Shared behavioral contract test suite executed identically against
 * InMemoryRecipesRepository (@kinloom/server) and Miniflare D1 SqlRecipesRepository (@kinloom/worker).
 */
export function runRecipesRepositoryContractSuite(
  adapterName: string,
  createRepo: RecipesRepositoryFactory
): void {
  describe(`RecipesRepository Contract Suite: ${adapterName}`, () => {
    it('supports recipe CRUD, active slug collision/reuse after soft delete, and optimistic version locking', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        const baseInput = CreateRecipeInputSchema.parse({
          title: 'Cardamom Farmhouse Rolls',
          summary: 'Soft yeast rolls baked for winter mornings.',
          story_md: 'Passed down on a handwritten index card.',
          ingredients: [
            { id: 'ing-1', quantity: '2', unit: 'cups', item: 'all-purpose flour' },
            { id: 'ing-2', quantity: '1', unit: 'tsp', item: 'ground cardamom', group: 'Spices' },
          ],
          steps: [
            { id: 'step-1', instruction: 'Warm the milk and bloom the yeast.' },
            { id: 'step-2', instruction: 'Knead until elastic and let rise 1 hour.' },
          ],
          prep_minutes: 30,
          cook_minutes: 20,
          servings: '12 rolls',
          course: 'bread',
          tags: ['Holiday', 'Yeast Bread', 'holiday'],
          provenance_note: 'Copied from the 1948 kitchen tin.',
          source_era: '1940s',
          attributed_person_id: 'per_ancestor_1',
        });

        const first = await repo.createRecipe({
          id: 'rec_1',
          data: baseInput,
          actor,
          nowIso: '2026-11-27T10:00:00.000Z',
        });
        expect(first.slug).toBe('cardamom-farmhouse-rolls');
        expect(first.version).toBe(1);
        expect(first.tags).toEqual(['holiday', 'yeast bread']);
        expect(await repo.countActiveRecipes()).toBe(1);

        // Auto-generated slug suffixes on collision
        const second = await repo.createRecipe({
          id: 'rec_2',
          data: { ...baseInput, slug: undefined },
          actor,
          nowIso: '2026-11-27T10:05:00.000Z',
        });
        expect(second.slug).toBe('cardamom-farmhouse-rolls-2');

        // Explicit duplicate slug fails with 409 RECIPE_SLUG_CONFLICT
        await expect(
          repo.createRecipe({
            id: 'rec_dup',
            data: { ...baseInput, slug: 'cardamom-farmhouse-rolls' },
            actor,
            nowIso: '2026-11-27T10:06:00.000Z',
          })
        ).rejects.toMatchObject({ status: 409, code: 'RECIPE_SLUG_CONFLICT' });

        // Lookup by ID, slug, or slugOrId
        expect((await repo.getRecipeById('rec_1'))?.title).toBe('Cardamom Farmhouse Rolls');
        expect((await repo.getRecipeBySlug('cardamom-farmhouse-rolls-2'))?.id).toBe('rec_2');
        expect((await repo.getRecipeBySlugOrId('cardamom-farmhouse-rolls'))?.id).toBe('rec_1');
        expect((await repo.getRecipeBySlugOrId('rec_2'))?.slug).toBe('cardamom-farmhouse-rolls-2');
        expect(await repo.getRecipeBySlugOrId('missing-id')).toBeNull();

        // Update with matching expected_version bumps version to 2
        const updateOk = await repo.updateRecipe({
          id: 'rec_1',
          data: UpdateRecipeInputSchema.parse({
            ...baseInput,
            title: 'Spiced Cardamom Farmhouse Rolls',
            expected_version: 1,
          }),
          actor: { id: 'jonah@archive.example.test', name: 'Jonah Alder' },
          nowIso: '2026-11-27T11:00:00.000Z',
        });
        expect(updateOk.kind).toBe('updated');
        if (updateOk.kind === 'updated') {
          expect(updateOk.recipe.version).toBe(2);
          expect(updateOk.recipe.title).toBe('Spiced Cardamom Farmhouse Rolls');
          expect(updateOk.recipe.updated_by_name).toBe('Jonah Alder');
        }

        // Stale version update returns structured optimistic conflict
        const conflict = await repo.updateRecipe({
          id: 'rec_1',
          data: UpdateRecipeInputSchema.parse({
            ...baseInput,
            title: 'Stale Overwrite',
            expected_version: 1,
          }),
          actor,
          nowIso: '2026-11-27T11:05:00.000Z',
        });
        expect(conflict.kind).toBe('conflict');
        if (conflict.kind === 'conflict') {
          expect(conflict.expected_version).toBe(1);
          expect(conflict.server_version).toBe(2);
          expect(conflict.server_recipe.title).toBe('Spiced Cardamom Farmhouse Rolls');
        }

        // Slug conflict on update
        const slugConflict = await repo.updateRecipe({
          id: 'rec_1',
          data: UpdateRecipeInputSchema.parse({
            ...baseInput,
            slug: 'cardamom-farmhouse-rolls-2',
            expected_version: 2,
          }),
          actor,
          nowIso: '2026-11-27T11:06:00.000Z',
        });
        expect(slugConflict).toEqual({
          kind: 'slug_conflict',
          slug: 'cardamom-farmhouse-rolls-2',
        });

        // Soft delete allows reusing the deleted recipe's slug
        expect(await repo.softDeleteRecipe('rec_1', '2026-11-27T12:00:00.000Z', actor)).toBe(true);
        expect(await repo.softDeleteRecipe('rec_1', '2026-11-27T12:01:00.000Z', actor)).toBe(false);
        expect(await repo.getRecipeById('rec_1')).toBeNull();
        expect(await repo.countActiveRecipes()).toBe(1);

        expect(
          await repo.updateRecipe({
            id: 'rec_1',
            data: UpdateRecipeInputSchema.parse({ ...baseInput, expected_version: 2 }),
            actor,
            nowIso: '2026-11-27T12:02:00.000Z',
          })
        ).toEqual({ kind: 'not_found' });

        const reused = await repo.createRecipe({
          id: 'rec_3',
          data: { ...baseInput, slug: 'cardamom-farmhouse-rolls' },
          actor,
          nowIso: '2026-11-27T12:05:00.000Z',
        });
        expect(reused.slug).toBe('cardamom-farmhouse-rolls');
        expect(await repo.countActiveRecipes()).toBe(2);
      } finally {
        await dispose?.();
      }
    });

    it('filters, searches, sorts, paginates, computes facets, and enforces living-person read redaction', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        await repo.createRecipe({
          id: 'rec_a',
          data: CreateRecipeInputSchema.parse({
            title: 'Zucchini Harvest Bread',
            summary: 'Moist loaf with walnuts.',
            course: 'bread',
            tags: ['autumn', 'baking'],
            source_era: 'c. 1852',
            attributed_person_id: 'per_deceased_1',
          }),
          actor,
          nowIso: '2026-11-27T08:00:00.000Z',
        });
        await repo.createRecipe({
          id: 'rec_b',
          data: CreateRecipeInputSchema.parse({
            title: 'Apple Orchard Pie',
            summary: 'Crisp pastry crust.',
            course: 'dessert',
            tags: ['autumn', 'pie'],
            provenance_note: 'From the cedar cookbook.',
            source_era: '1930s',
            attributed_person_id: 'per_reclassified_living',
          }),
          actor,
          nowIso: '2026-11-27T09:00:00.000Z',
        });
        await repo.createRecipe({
          id: 'rec_c',
          data: CreateRecipeInputSchema.parse({
            title: 'Barley Vegetable Soup',
            summary: 'Simmered in cast iron.',
            course: 'soup_salad',
            tags: ['winter'],
            source_era: 'c. 1885',
            attributed_person_id: 'per_deceased_1',
          }),
          actor,
          nowIso: '2026-11-27T10:00:00.000Z',
        });

        // Star rec_a twice by two actors, rec_c once
        await repo.starRecipe('rec_a', 'usr_alpha', '2026-11-27T10:10:00.000Z');
        await repo.starRecipe('rec_a', 'usr_beta', '2026-11-27T10:11:00.000Z');
        await repo.starRecipe('rec_c', 'usr_alpha', '2026-11-27T10:12:00.000Z');

        // Default sort: newest first + facets
        const newest = await repo.listRecipes({
          viewer_actor_key: 'usr_alpha',
          exclude_living_person_ids: new Set(['per_reclassified_living']),
        });
        expect(newest.total).toBe(3);
        expect(newest.items.map((i) => i.recipe.id)).toEqual(['rec_c', 'rec_b', 'rec_a']);
        expect(newest.items.map((i) => i.viewer_has_starred)).toEqual([true, false, true]);
        // Reclassified living person is redacted to null on read
        expect(newest.items[1]?.recipe.attributed_person_id).toBeNull();
        expect(newest.facets).toEqual({
          courses: ['bread', 'dessert', 'soup_salad'],
          tags: ['autumn', 'baking', 'pie', 'winter'],
        });

        // Querying directly by a living person ID returns empty
        const livingLookup = await repo.listRecipes({
          attributed_person_id: 'per_reclassified_living',
          exclude_living_person_ids: new Set(['per_reclassified_living']),
        });
        expect(livingLookup.items).toEqual([]);
        expect(livingLookup.total).toBe(0);

        // Sort by stars and most_starred (tie-broken by updated_at DESC)
        const byStars = await repo.listRecipes({ sort: 'stars' });
        expect(byStars.items.map((i) => i.recipe.id)).toEqual(['rec_a', 'rec_c', 'rec_b']);

        const byMostStarred = await repo.listRecipes({ sort: 'most_starred' });
        expect(byMostStarred.items.map((i) => i.recipe.id)).toEqual(['rec_a', 'rec_c', 'rec_b']);

        // Update rec_b so its updated_at is newer than rec_c, then tie their star_count at 1
        await repo.updateRecipe({
          id: 'rec_b',
          data: UpdateRecipeInputSchema.parse({
            title: 'Apple Orchard Pie',
            summary: 'Crisp pastry crust, refreshed notes.',
            course: 'dessert',
            tags: ['autumn', 'pie'],
            provenance_note: 'From the cedar cookbook.',
            source_era: '1930s',
            attributed_person_id: 'per_reclassified_living',
            expected_version: 1,
          }),
          actor,
          nowIso: '2026-11-27T11:30:00.000Z',
        });
        await repo.starRecipe('rec_b', 'usr_beta', '2026-11-27T11:35:00.000Z');
        const byMostStarredTie = await repo.listRecipes({ sort: 'most_starred' });
        expect(byMostStarredTie.items.map((i) => i.recipe.id)).toEqual(['rec_a', 'rec_b', 'rec_c']);
        await repo.unstarRecipe('rec_b', 'usr_beta');

        // Sort alphabetically
        const byAlpha = await repo.listRecipes({ sort: 'alpha', limit: 2, offset: 1 });
        expect(byAlpha.total).toBe(3);
        expect(byAlpha.items.map((i) => i.recipe.id)).toEqual(['rec_c', 'rec_a']);

        // Filter by course, era, tag, ancestor, favorites, and search query
        const byCourse = await repo.listRecipes({ course: 'bread' });
        expect(byCourse.items.map((i) => i.recipe.id)).toEqual(['rec_a']);

        const byEra = await repo.listRecipes({ era: 'C. 1852' });
        expect(byEra.items.map((i) => i.recipe.id)).toEqual(['rec_a']);

        const byTag = await repo.listRecipes({ tag: 'autumn' });
        expect(byTag.items.map((i) => i.recipe.id)).toEqual(['rec_b', 'rec_a']);

        const byAncestor = await repo.listRecipes({ attributed_person_id: 'per_deceased_1' });
        expect(byAncestor.items.map((i) => i.recipe.id)).toEqual(['rec_c', 'rec_a']);

        const byFav = await repo.listRecipes({ favorites_for_actor_key: 'usr_beta' });
        expect(byFav.items.map((i) => i.recipe.id)).toEqual(['rec_a']);

        const bySearch = await repo.listRecipes({ q: 'cedar' });
        expect(bySearch.items.map((i) => i.recipe.id)).toEqual(['rec_b']);

        const byEraSearch = await repo.listRecipes({ q: '1885' });
        expect(byEraSearch.items.map((i) => i.recipe.id)).toEqual(['rec_c']);

        // JSON syntax characters must not match tags_json spuriously
        const byQuote = await repo.listRecipes({ q: '"' });
        expect(byQuote.items).toEqual([]);
        expect(byQuote.total).toBe(0);

        // Paginated search with viewer_actor_key preserves sort order and star status
        const byAutumnPaginated = await repo.listRecipes({
          q: 'autumn',
          sort: 'alpha',
          limit: 1,
          offset: 1,
          viewer_actor_key: 'usr_alpha',
        });
        expect(byAutumnPaginated.total).toBe(2);
        expect(byAutumnPaginated.items.map((i) => i.recipe.id)).toEqual(['rec_a']);
        expect(byAutumnPaginated.items[0]?.viewer_has_starred).toBe(true);

        // getCatalogFacets() matches listRecipes().facets directly
        expect(await repo.getCatalogFacets()).toEqual({
          courses: ['bread', 'dessert', 'soup_salad'],
          tags: ['autumn', 'baking', 'pie', 'winter'],
        });

        // include_facets: false skips facet population while keeping items and total accurate
        const withoutFacets = await repo.listRecipes({
          attributed_person_id: 'per_deceased_1',
          include_facets: false,
        });
        expect(withoutFacets.total).toBe(2);
        expect(withoutFacets.items.map((i) => i.recipe.id)).toEqual(['rec_c', 'rec_a']);
        expect(withoutFacets.facets).toEqual({ courses: [], tags: [] });

        const livingWithoutFacets = await repo.listRecipes({
          attributed_person_id: 'per_reclassified_living',
          exclude_living_person_ids: new Set(['per_reclassified_living']),
          include_facets: false,
        });
        expect(livingWithoutFacets).toEqual({
          items: [],
          total: 0,
          facets: { courses: [], tags: [] },
        });
      } finally {
        await dispose?.();
      }
    });

    it('manages ordered photos, cover reassignment on delete, and atomic reorder', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        await repo.createRecipe({
          id: 'rec_photo',
          data: CreateRecipeInputSchema.parse({ title: 'Sourdough Starter Notes' }),
          actor,
          nowIso: '2026-11-27T08:00:00.000Z',
        });

        const firstPhoto = await repo.addPhoto({
          id: 'pho_1',
          recipe_id: 'rec_photo',
          r2_key: 'plugins/recipes/rec_photo/pho_1.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 12345,
          sha256: '1'.repeat(64),
          width: 1200,
          height: 800,
          orientation: 1,
          caption: 'Front of card',
          card_side: 'front',
          uploaded_by: actor,
          nowIso: '2026-11-27T08:01:00.000Z',
        });
        expect(firstPhoto?.cover_photo_id).toBe('pho_1');
        expect(firstPhoto?.photo.sort_order).toBe(0);

        const secondPhoto = await repo.addPhoto({
          id: 'pho_2',
          recipe_id: 'rec_photo',
          r2_key: 'plugins/recipes/rec_photo/pho_2.png',
          mime_type: 'image/png',
          size_bytes: 23456,
          sha256: '2'.repeat(64),
          width: 1200,
          height: 800,
          orientation: 1,
          caption: 'Back of card',
          card_side: 'back',
          uploaded_by: actor,
          nowIso: '2026-11-27T08:02:00.000Z',
        });
        expect(secondPhoto?.cover_photo_id).toBe('pho_1');
        expect(secondPhoto?.photo.sort_order).toBe(1);

        // Update caption and set second photo as cover
        const updated = await repo.updatePhoto({
          recipe_id: 'rec_photo',
          photo_id: 'pho_2',
          caption: 'Back with handwritten margins',
          set_cover: true,
          nowIso: '2026-11-27T08:03:00.000Z',
        });
        expect(updated?.cover_photo_id).toBe('pho_2');
        expect(updated?.photo.caption).toBe('Back with handwritten margins');

        // Reorder puts pho_2 before pho_1
        const reordered = await repo.reorderPhotos(
          'rec_photo',
          ['pho_2', 'pho_1'],
          '2026-11-27T08:04:00.000Z'
        );
        expect(reordered?.map((p) => p.id)).toEqual(['pho_2', 'pho_1']);

        // Soft-deleting the cover photo automatically promotes the next active photo
        const deletedCover = await repo.softDeletePhoto('rec_photo', 'pho_2', '2026-11-27T08:05:00.000Z');
        expect(deletedCover).toEqual({
          deleted: true,
          r2_key: 'plugins/recipes/rec_photo/pho_2.png',
          cover_photo_id: 'pho_1',
        });
        expect(await repo.getPhotoById('pho_2')).toBeNull();

        // Soft-deleting the last photo clears cover_photo_id to null
        const deletedLast = await repo.softDeletePhoto('rec_photo', 'pho_1', '2026-11-27T08:06:00.000Z');
        expect(deletedLast?.cover_photo_id).toBeNull();
        expect(await repo.listPhotosForRecipe('rec_photo')).toEqual([]);

        // Missing recipe or photo operations return null / empty cleanly
        expect(await repo.listPhotosForRecipe('missing')).toEqual([]);
        expect(await repo.getPhotoById('missing')).toBeNull();
        expect(
          await repo.updatePhoto({
            recipe_id: 'missing',
            photo_id: 'pho_1',
            caption: 'None',
            nowIso: '2026-11-27T08:06:30.000Z',
          })
        ).toBeNull();
        expect(
          await repo.updatePhoto({
            recipe_id: 'rec_photo',
            photo_id: 'missing',
            caption: 'None',
            nowIso: '2026-11-27T08:06:30.000Z',
          })
        ).toBeNull();
        expect(await repo.reorderPhotos('missing', ['pho_1'], '2026-11-27T08:06:30.000Z')).toBeNull();
        expect(await repo.softDeletePhoto('missing', 'pho_1', '2026-11-27T08:06:30.000Z')).toBeNull();
        expect(await repo.softDeletePhoto('rec_photo', 'missing', '2026-11-27T08:06:30.000Z')).toBeNull();

        // Missing recipe returns null cleanly
        expect(
          await repo.addPhoto({
            id: 'pho_missing',
            recipe_id: 'missing',
            r2_key: 'plugins/recipes/missing/pho.jpg',
            mime_type: 'image/jpeg',
            size_bytes: 100,
            sha256: '3'.repeat(64),
            width: null,
            height: null,
            orientation: 1,
            caption: '',
            card_side: 'front',
            uploaded_by: actor,
            nowIso: '2026-11-27T08:07:00.000Z',
          })
        ).toBeNull();
      } finally {
        await dispose?.();
      }
    });

    it('keeps star/unstar strictly idempotent and enforces 2-level comments with tombstone thread integrity', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        await repo.createRecipe({
          id: 'rec_social',
          data: CreateRecipeInputSchema.parse({ title: 'Oatmeal Molasses Cookies' }),
          actor,
          nowIso: '2026-11-27T08:00:00.000Z',
        });

        // Idempotent star twice
        expect(await repo.starRecipe('rec_social', 'usr_1', '2026-11-27T08:01:00.000Z')).toEqual({
          kind: 'ok',
          recipe_id: 'rec_social',
          star_count: 1,
          viewer_has_starred: true,
        });
        expect(await repo.starRecipe('rec_social', 'usr_1', '2026-11-27T08:02:00.000Z')).toEqual({
          kind: 'ok',
          recipe_id: 'rec_social',
          star_count: 1,
          viewer_has_starred: true,
        });
        expect(await repo.hasActorStarred('rec_social', 'usr_1')).toBe(true);

        // Idempotent unstar twice
        expect(await repo.unstarRecipe('rec_social', 'usr_1')).toEqual({
          kind: 'ok',
          recipe_id: 'rec_social',
          star_count: 0,
          viewer_has_starred: false,
        });
        expect(await repo.unstarRecipe('rec_social', 'usr_1')).toEqual({
          kind: 'ok',
          recipe_id: 'rec_social',
          star_count: 0,
          viewer_has_starred: false,
        });
        expect(await repo.starRecipe('missing', 'usr_1', '2026-11-27T08:03:00.000Z')).toEqual({
          kind: 'not_found',
        });
        expect(await repo.unstarRecipe('missing', 'usr_1')).toEqual({ kind: 'not_found' });

        // Top-level comment (depth 0)
        const c1 = await repo.addComment({
          id: 'cmt_1',
          recipe_id: 'rec_social',
          parent_comment_id: null,
          author_id: 'clara@archive.example.test',
          author_key: 'usr_clara',
          author_name: 'Clara Alder',
          body_md: 'Use dark molasses for best chew.',
          nowIso: '2026-11-27T09:00:00.000Z',
        });
        expect(c1.kind).toBe('created');
        if (c1.kind === 'created') {
          expect(c1.comment.depth).toBe(0);
          expect(c1.comment_count).toBe(1);
        }

        // Direct reply (depth 1)
        const c2 = await repo.addComment({
          id: 'cmt_2',
          recipe_id: 'rec_social',
          parent_comment_id: 'cmt_1',
          author_id: 'jonah@archive.example.test',
          author_key: 'usr_jonah',
          author_name: 'Jonah Alder',
          body_md: 'Confirmed, baked 11 minutes at 350F.',
          nowIso: '2026-11-27T09:05:00.000Z',
        });
        expect(c2.kind).toBe('created');
        if (c2.kind === 'created') {
          expect(c2.comment.depth).toBe(1);
          expect(c2.comment_count).toBe(2);
        }

        // Replying to a depth-1 comment is rejected with max_depth_exceeded
        const c3 = await repo.addComment({
          id: 'cmt_3',
          recipe_id: 'rec_social',
          parent_comment_id: 'cmt_2',
          author_id: 'clara@archive.example.test',
          author_key: 'usr_clara',
          author_name: 'Clara Alder',
          body_md: 'Too deep',
          nowIso: '2026-11-27T09:06:00.000Z',
        });
        expect(c3).toEqual({ kind: 'max_depth_exceeded' });

        // Missing parent or missing recipe
        expect(
          await repo.addComment({
            id: 'cmt_bad_parent',
            recipe_id: 'rec_social',
            parent_comment_id: 'nonexistent',
            author_id: 'clara@archive.example.test',
            author_key: 'usr_clara',
            author_name: 'Clara Alder',
            body_md: 'Orphan',
            nowIso: '2026-11-27T09:07:00.000Z',
          })
        ).toEqual({ kind: 'parent_not_found' });

        expect(
          await repo.addComment({
            id: 'cmt_bad_recipe',
            recipe_id: 'missing',
            parent_comment_id: null,
            author_id: 'clara@archive.example.test',
            author_key: 'usr_clara',
            author_name: 'Clara Alder',
            body_md: 'Missing recipe',
            nowIso: '2026-11-27T09:07:00.000Z',
          })
        ).toEqual({ kind: 'recipe_not_found' });

        // Edit comment
        const edited = await repo.updateComment({
          recipe_id: 'rec_social',
          comment_id: 'cmt_2',
          body_md: 'Confirmed, baked 10 minutes at 350F.',
          edited_at: '2026-11-27T09:10:00.000Z',
        });
        expect(edited.kind).toBe('updated');
        if (edited.kind === 'updated') {
          expect(edited.comment.body_md).toBe('Confirmed, baked 10 minutes at 350F.');
          expect(edited.comment.edited_at).toBe('2026-11-27T09:10:00.000Z');
        }

        // Soft-deleting root cmt_1 while active reply cmt_2 exists preserves cmt_1 as tombstone
        const delRoot = await repo.softDeleteComment({
          recipe_id: 'rec_social',
          comment_id: 'cmt_1',
          deleted_at: '2026-11-27T09:15:00.000Z',
          deleted_by_role: 'author',
        });
        expect(delRoot).toEqual({ kind: 'deleted', comment_count: 1 });

        const withTombstone = await repo.listCommentsForRecipe('rec_social');
        expect(withTombstone.map((c) => [c.id, c.deleted_at !== null, c.deleted_by_role])).toEqual([
          ['cmt_1', true, 'author'],
          ['cmt_2', false, null],
        ]);

        // Once the last active reply cmt_2 is also deleted, both cmt_1 and cmt_2 disappear completely
        const delReply = await repo.softDeleteComment({
          recipe_id: 'rec_social',
          comment_id: 'cmt_2',
          deleted_at: '2026-11-27T09:20:00.000Z',
          deleted_by_role: 'admin',
        });
        expect(delReply).toEqual({ kind: 'deleted', comment_count: 0 });
        expect(await repo.listCommentsForRecipe('rec_social')).toEqual([]);
        expect((await repo.getRecipeById('rec_social'))?.comment_count).toBe(0);

        // Missing recipe/comment edge cases
        expect(await repo.listCommentsForRecipe('missing')).toEqual([]);
        expect(await repo.getCommentById('rec_social', 'missing')).toBeNull();
        expect(
          await repo.updateComment({
            recipe_id: 'rec_social',
            comment_id: 'missing',
            body_md: 'Nope',
            edited_at: '2026-11-27T09:21:00.000Z',
          })
        ).toEqual({ kind: 'not_found' });
        expect(
          await repo.softDeleteComment({
            recipe_id: 'rec_social',
            comment_id: 'missing',
            deleted_at: '2026-11-27T09:21:00.000Z',
            deleted_by_role: 'author',
          })
        ).toEqual({ kind: 'not_found' });
        expect([...(await repo.getStarredRecipeIds('usr_1', []))]).toEqual([]);
      } finally {
        await dispose?.();
      }
    });

    it('rejects duplicate explicit slug errors as KinloomHttpError', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        await repo.createRecipe({
          id: 'rec_slug_1',
          data: CreateRecipeInputSchema.parse({ title: 'Rye Loaf', slug: 'rye-loaf' }),
          actor,
          nowIso: '2026-11-27T08:00:00.000Z',
        });
        await expect(
          repo.createRecipe({
            id: 'rec_slug_2',
            data: CreateRecipeInputSchema.parse({ title: 'Rye Loaf Two', slug: 'rye-loaf' }),
            actor,
            nowIso: '2026-11-27T08:01:00.000Z',
          })
        ).rejects.toBeInstanceOf(KinloomHttpError);
      } finally {
        await dispose?.();
      }
    });

    it('chunks IN-clause queries safely above 120 IDs, preserves soft-delete and sort parity, and short-circuits empty matches', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        const totalSeeded = 130;
        const allIds: string[] = [];
        const seedBatchSize = 10;
        for (let start = 0; start < totalSeeded; start += seedBatchSize) {
          const batchIndices: number[] = [];
          for (let idx = start; idx < Math.min(start + seedBatchSize, totalSeeded); idx += 1) {
            const id = `rec_bulk_${String(idx).padStart(3, '0')}`;
            allIds.push(id);
            batchIndices.push(idx);
          }
          await Promise.all(
            batchIndices.map(async (idx) => {
              const padded = String(idx).padStart(3, '0');
              const id = `rec_bulk_${padded}`;
              const nowIso = new Date(Date.UTC(2026, 10, 1, 0, idx, 0)).toISOString();
              await repo.createRecipe({
                id,
                data: CreateRecipeInputSchema.parse({
                  title: `Bulk Chunk Soup ${padded}`,
                  slug: `bulk-chunk-soup-${padded}`,
                  summary: 'Batch pagination and D1 parameter limit test',
                  course: idx % 2 === 0 ? 'soup_salad' : 'bread',
                  tags: ['bulk-chunk'],
                }),
                actor,
                nowIso,
              });
              if (idx % 3 === 0) {
                await repo.starRecipe(id, 'usr_bulk', nowIso);
              }
            })
          );
        }
        // Soft-delete one recipe and confirm it disappears from search, counts, and hydration
        await repo.softDeleteRecipe('rec_bulk_000', '2026-11-28T00:00:00.000Z', actor);

        // > 120 IDs passed to getStarredRecipeIds must chunk below D1's 100-param limit
        const starred = await repo.getStarredRecipeIds('usr_bulk', allIds);
        expect(starred.size).toBe(44); // idx 0, 3, 6, ..., 129 (star row remains for rec_bulk_000)
        expect(starred.has('rec_bulk_003')).toBe(true);
        expect(starred.has('rec_bulk_129')).toBe(true);
        expect(starred.has('rec_bulk_001')).toBe(false);

        // Empty array short-circuits cleanly without invalid IN () SQL
        expect((await repo.getStarredRecipeIds('usr_bulk', [])).size).toBe(0);

        // Search > 120 matches with limit=100 exercises multi-chunk hydration + viewer star join + deterministic sort
        const page1 = await repo.listRecipes({
          q: 'Bulk Chunk Soup',
          sort: 'alpha',
          limit: 100,
          offset: 0,
          viewer_actor_key: 'usr_bulk',
        });
        expect(page1.total).toBe(129);
        expect(page1.items).toHaveLength(100);
        expect(page1.items[0]?.recipe.id).toBe('rec_bulk_001');
        expect(page1.items[0]?.viewer_has_starred).toBe(false);
        expect(page1.items[2]?.recipe.id).toBe('rec_bulk_003');
        expect(page1.items[2]?.viewer_has_starred).toBe(true);
        expect(page1.items[99]?.recipe.id).toBe('rec_bulk_100');

        const page2 = await repo.listRecipes({
          q: 'Bulk Chunk Soup',
          sort: 'alpha',
          limit: 100,
          offset: 100,
          viewer_actor_key: 'usr_bulk',
        });
        expect(page2.total).toBe(129);
        expect(page2.items).toHaveLength(29);
        expect(page2.items[0]?.recipe.id).toBe('rec_bulk_101');
        expect(page2.items[28]?.recipe.id).toBe('rec_bulk_129');
        expect(page2.items[28]?.viewer_has_starred).toBe(true);

        // Zero-match search short-circuits hydration cleanly
        const emptySearch = await repo.listRecipes({
          q: 'no-such-bulk-recipe-xyz',
          viewer_actor_key: 'usr_bulk',
        });
        expect(emptySearch.total).toBe(0);
        expect(emptySearch.items).toEqual([]);
      } finally {
        await dispose?.();
      }
    }, 30_000);

    it('lists active sitemap entries sorted by slug, excludes soft-deleted recipes, and reflects updates', async () => {
      const { repo, dispose } = await createRepo();
      try {
        const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
        expect(await repo.listActiveSitemapEntries()).toEqual([]);

        const b = await repo.createRecipe({
          id: 'rec_sm_b',
          data: CreateRecipeInputSchema.parse({ title: 'Zesty Lemon Bars', slug: 'zesty-lemon-bars' }),
          actor,
          nowIso: '2026-11-27T10:00:00.000Z',
        });
        const a = await repo.createRecipe({
          id: 'rec_sm_a',
          data: CreateRecipeInputSchema.parse({ title: 'Apple Crisp', slug: 'apple-crisp' }),
          actor,
          nowIso: '2026-11-27T10:01:00.000Z',
        });

        expect(await repo.listActiveSitemapEntries()).toEqual([
          {
            slug: 'apple-crisp',
            title: 'Apple Crisp',
            attributed_person_id: null,
            updated_at: '2026-11-27T10:01:00.000Z',
            version: 1,
          },
          {
            slug: 'zesty-lemon-bars',
            title: 'Zesty Lemon Bars',
            attributed_person_id: null,
            updated_at: '2026-11-27T10:00:00.000Z',
            version: 1,
          },
        ]);

        await repo.updateRecipe({
          id: a.id,
          data: {
            ...CreateRecipeInputSchema.parse({
              title: 'Apple Crisp',
              slug: 'apple-crisp',
              summary: 'Updated',
            }),
            expected_version: 1,
          },
          actor,
          nowIso: '2026-11-27T11:00:00.000Z',
        });
        await repo.softDeleteRecipe(b.id, '2026-11-27T11:05:00.000Z', actor);

        expect(await repo.listActiveSitemapEntries()).toEqual([
          {
            slug: 'apple-crisp',
            title: 'Apple Crisp',
            attributed_person_id: null,
            updated_at: '2026-11-27T11:00:00.000Z',
            version: 2,
          },
        ]);
      } finally {
        await dispose?.();
      }
    });

    it('batches active photos and comments across multiple recipes via listPhotosForRecipes and listCommentsForRecipes', async () => {
      const { repo, dispose } = await createRepo();
      const actor = { id: 'usr_batch', name: 'Batch Tester' };
      try {
        expect((await repo.listPhotosForRecipes([])).size).toBe(0);
        expect((await repo.listCommentsForRecipes([])).size).toBe(0);

        await repo.createRecipe({
          id: 'rec_b1',
          data: CreateRecipeInputSchema.parse({ title: 'Batch One' }),
          actor,
          nowIso: '2026-11-27T10:00:00.000Z',
        });
        await repo.createRecipe({
          id: 'rec_b2',
          data: CreateRecipeInputSchema.parse({ title: 'Batch Two' }),
          actor,
          nowIso: '2026-11-27T10:01:00.000Z',
        });

        await repo.addPhoto({
          id: 'pho_b1_1',
          recipe_id: 'rec_b1',
          r2_key: 'plugins/recipes/rec_b1/1.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1200,
          sha256: 'a'.repeat(64),
          width: 400,
          height: 300,
          orientation: 1,
          caption: 'First',
          card_side: 'front',
          sort_order: 0,
          uploaded_by: actor,
          nowIso: '2026-11-27T10:02:00.000Z',
        });
        await repo.addPhoto({
          id: 'pho_b2_1',
          recipe_id: 'rec_b2',
          r2_key: 'plugins/recipes/rec_b2/1.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1200,
          sha256: 'b'.repeat(64),
          width: 400,
          height: 300,
          orientation: 1,
          caption: 'Second',
          card_side: 'front',
          sort_order: 0,
          uploaded_by: actor,
          nowIso: '2026-11-27T10:03:00.000Z',
        });
        await repo.addComment({
          id: 'cmt_b1_1',
          recipe_id: 'rec_b1',
          parent_comment_id: null,
          author_id: actor.id,
          author_key: `user:${actor.id}`,
          author_name: actor.name,
          body_md: 'Note 1',
          nowIso: '2026-11-27T10:04:00.000Z',
        });
        await repo.addComment({
          id: 'cmt_b2_1',
          recipe_id: 'rec_b2',
          parent_comment_id: null,
          author_id: actor.id,
          author_key: `user:${actor.id}`,
          author_name: actor.name,
          body_md: 'Note 2',
          nowIso: '2026-11-27T10:05:00.000Z',
        });

        // Soft-delete rec_b2's comment and verify it is excluded from batched results
        await repo.softDeleteComment({
          recipe_id: 'rec_b2',
          comment_id: 'cmt_b2_1',
          deleted_at: '2026-11-27T10:06:00.000Z',
          deleted_by_role: 'author',
        });

        const photosMap = await repo.listPhotosForRecipes(['rec_b1', 'rec_b2', 'rec_missing']);
        expect(photosMap.get('rec_b1')?.map((p) => p.id)).toEqual(['pho_b1_1']);
        expect(photosMap.get('rec_b2')?.map((p) => p.id)).toEqual(['pho_b2_1']);
        expect(photosMap.has('rec_missing')).toBe(false);

        const commentsMap = await repo.listCommentsForRecipes(['rec_b1', 'rec_b2', 'rec_missing']);
        expect(commentsMap.get('rec_b1')?.map((c) => c.id)).toEqual(['cmt_b1_1']);
        expect(commentsMap.has('rec_b2')).toBe(false);
        expect(commentsMap.has('rec_missing')).toBe(false);
      } finally {
        await dispose?.();
      }
    });
  });
}
