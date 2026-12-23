import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { UiRecipeListResponse } from '../../lib/recipes/apiSchemas.js';
import type { UiRecipeComment } from '../../lib/recipes/comments.js';
import type { RecipeEditorDraft } from '../../lib/recipes/editorDraft.js';
import type { UiRecipeDetail, UiRecipePhoto, UiRecipeSummary } from '../../lib/recipes/schemas.js';
import {
  formatCulinaryIngredientLine,
  formatCulinaryIngredientParts,
  formatCulinaryServingsLabel,
  formatRecipePhotoAlt,
  inflectCulinaryUnit,
  parseCulinaryAmountForAgreement,
} from './culinaryFormat.js';
import {
  applyCatalogParamUpdates,
  applyConfirmedStarUpdate,
  applyOptimisticStarUpdate,
  countSecondaryFilters,
  filterRecipesByEra,
  hasInitialSecondaryFilters,
  mergeKnownEras,
  parseInitialCourse,
  rollbackStarUpdate,
} from './recipeCatalogHelpers.js';
import { isCommentSubmitShortcut, pruneDeletedCommentLocally } from './recipeCommentsHelpers.js';
import {
  buildEditorLightboxItems,
  classifyRecipeSubmitError,
  type EditorFieldRefs,
  focusInvalidEditorField,
} from './recipeEditorHelpers.js';

function makeSummary(id: string, era: string, starCount = 2): UiRecipeSummary {
  return {
    id,
    slug: id,
    title: `Recipe ${id}`,
    summary: 'Family dish',
    course: 'dessert',
    provenance_note: '',
    source_era: era,
    servings: '8 servings',
    prep_minutes: 15,
    cook_minutes: 30,
    tags: [],
    attributed_person_id: null,
    attributed_person: null,
    cover_photo_id: null,
    cover_photo_url: null,
    star_count: starCount,
    viewer_has_starred: true,
    comment_count: 0,
    version: 1,
    created_by_name: 'Sidney Jones',
    updated_by_name: 'Sidney Jones',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

function makeDetail(id: string): UiRecipeDetail {
  return {
    ...makeSummary(id, '1920s'),
    story_md: 'Baked on Sundays.',
    ingredients: [{ id: 'ing_1', quantity: '2', unit: 'cup', item: 'flour', note: '', group: '' }],
    steps: [{ id: 'step_1', instruction: 'Bake at 350F.', note: '' }],
  };
}

describe('culinaryFormat', () => {
  it('parses amounts, inflects units with capitalization, formats ingredients, scales servings, and builds photo alt text', () => {
    expect(parseCulinaryAmountForAgreement('  ')).toBeNull();
    expect(parseCulinaryAmountForAgreement('½')).toBe(0.5);
    expect(parseCulinaryAmountForAgreement('1½')).toBe(1.5);
    expect(parseCulinaryAmountForAgreement('2 1/4')).toBe(2.25);
    expect(parseCulinaryAmountForAgreement('2 1/0')).toBeNull();
    expect(parseCulinaryAmountForAgreement('3/4')).toBe(0.75);
    expect(parseCulinaryAmountForAgreement('3/0')).toBeNull();
    expect(parseCulinaryAmountForAgreement('4.5')).toBe(4.5);
    expect(parseCulinaryAmountForAgreement('4-5')).toBe(5);
    expect(parseCulinaryAmountForAgreement('1–1½')).toBe(1.5);
    expect(parseCulinaryAmountForAgreement('pinch-ish')).toBeNull();

    expect(inflectCulinaryUnit('  ', '2')).toBe('');
    expect(inflectCulinaryUnit('cup', '0')).toBe('cup');
    expect(inflectCulinaryUnit('cup', 'some')).toBe('cup');
    expect(inflectCulinaryUnit('cups', '1')).toBe('cup');
    expect(inflectCulinaryUnit('loaf', '2')).toBe('loaves');
    expect(inflectCulinaryUnit('Cup', '3')).toBe('Cups');
    expect(inflectCulinaryUnit('CUP', '3')).toBe('CUPS');
    expect(inflectCulinaryUnit('tbsp', '3')).toBe('tbsp');

    expect(
      formatCulinaryIngredientParts({
        id: 'i1',
        quantity: '2',
        unit: 'cup',
        item: 'flour',
        note: 'sifted',
        group: '',
      })
    ).toEqual({ measure: '2 cups', rest: 'flour, sifted' });
    expect(
      formatCulinaryIngredientLine({
        id: 'i2',
        quantity: '',
        unit: '',
        item: 'salt to taste',
        note: '',
        group: '',
      })
    ).toBe('salt to taste');
    expect(
      formatCulinaryIngredientLine({
        id: 'i3',
        quantity: '1',
        unit: 'loaf',
        item: 'rye bread',
        note: '',
        group: '',
      })
    ).toBe('1 loaf rye bread');

    expect(formatCulinaryServingsLabel('   ', 2)).toBe('');
    expect(formatCulinaryServingsLabel('2 loaves', 0.5)).toBe('1\u00A0loaf');
    expect(formatCulinaryServingsLabel('1 cake', 1)).toBe('1\u00A0cake');
    expect(formatCulinaryServingsLabel('Makes one pan', 2)).toBe('Makes one pan');

    expect(formatRecipePhotoAlt('  ', 'front')).toBe('Family recipe recipe card, front side');
    expect(formatRecipePhotoAlt('Apple Pie', 'back')).toBe('Apple Pie recipe card, back side');
    expect(formatRecipePhotoAlt('Apple Pie', 'page')).toBe('Apple Pie cookbook page');
    expect(formatRecipePhotoAlt('Apple Pie', 'dish')).toBe('Prepared Apple Pie');
    expect(formatRecipePhotoAlt('Apple Pie', 'other')).toBe('Apple Pie recipe archive item');
    expect(formatRecipePhotoAlt('Apple Pie', 'dish', 'Prepared Apple Pie.')).toBe('');
    expect(formatRecipePhotoAlt('Apple Pie', 'dish', 'Fresh from the oven')).toBe('Prepared Apple Pie');
  });
});

describe('recipeCatalogHelpers', () => {
  it('handles URL filter parsing, counting, updates, era merging/filtering, and optimistic/rollback star updates', () => {
    expect(parseInitialCourse(null)).toBe('');
    expect(parseInitialCourse('invalid-course')).toBe('');
    expect(parseInitialCourse('dessert')).toBe('dessert');

    expect(hasInitialSecondaryFilters(new URLSearchParams())).toBe(false);
    expect(hasInitialSecondaryFilters(new URLSearchParams('sort=most_starred'))).toBe(false);
    expect(hasInitialSecondaryFilters(new URLSearchParams('sort=newest'))).toBe(true);
    expect(hasInitialSecondaryFilters(new URLSearchParams('era=1920s'))).toBe(true);

    expect(countSecondaryFilters('', ' ', '', '', 'most_starred')).toBe(0);
    expect(countSecondaryFilters('dessert', '1920s', 'baking', 'per_1', 'newest')).toBe(5);

    const updated = applyCatalogParamUpdates(
      new URLSearchParams('q=old&course=bread&era=1910s&tag=x&ancestor=p1&sort=newest'),
      {
        q: '  pie ',
        course: '',
        era: ' 1930s ',
        tag: 'holiday',
        ancestor: '',
        sort: 'most_starred',
      }
    );
    expect(updated.toString()).toBe('q=pie&era=1930s&tag=holiday');

    const r1 = makeSummary('r1', '1920s');
    const r2 = makeSummary('r2', '  ');
    const r3 = makeSummary('r3', '1910s');
    expect(mergeKnownEras(['1930s'], [r1, r2, r3])).toEqual(['1910s', '1920s', '1930s']);

    expect(filterRecipesByEra([r1, r3], '', 50, 0)).toEqual({ recipes: [r1, r3], total: 50 });
    expect(filterRecipesByEra([r1, r3], '1920s', 50, 0)).toEqual({ recipes: [r1], total: 1 });

    // Null state passthroughs
    expect(
      applyOptimisticStarUpdate(null, 'r1', { star_count: 3, viewer_has_starred: true }, false)
    ).toBeNull();
    expect(applyConfirmedStarUpdate(null, 'r1', { star_count: 3, viewer_has_starred: true })).toBeNull();
    expect(rollbackStarUpdate(null, r1, { star_count: 2, viewer_has_starred: true }, true, 0)).toBeNull();

    const list: UiRecipeListResponse = {
      recipes: [r1, r3],
      total: 2,
      limit: 24,
      offset: 0,
      facets: { courses: ['dessert'], tags: [] },
    };
    const optimisticUpdated = applyOptimisticStarUpdate(
      list,
      'r1',
      { star_count: 3, viewer_has_starred: true },
      false
    );
    expect(optimisticUpdated?.recipes[0]?.star_count).toBe(3);

    const removed = applyOptimisticStarUpdate(list, 'r1', { star_count: 1, viewer_has_starred: false }, true);
    expect(removed?.recipes.map((r) => r.id)).toEqual(['r3']);
    expect(removed?.total).toBe(1);

    // Rollback inserts removed recipe at original index, or returns unchanged if already present
    const rolledBack = rollbackStarUpdate(removed, r1, { star_count: 2, viewer_has_starred: true }, true, 0);
    expect(rolledBack?.recipes.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(rolledBack?.total).toBe(2);

    const rolledBackAlreadyPresent = rollbackStarUpdate(
      list,
      r1,
      { star_count: 2, viewer_has_starred: true },
      true,
      0
    );
    expect(rolledBackAlreadyPresent).toBe(list);

    const rolledBackAppend = rollbackStarUpdate(
      removed,
      r1,
      { star_count: 2, viewer_has_starred: true },
      true,
      -1
    );
    expect(rolledBackAppend?.recipes.map((r) => r.id)).toEqual(['r3', 'r1']);

    const rolledBackInPlace = rollbackStarUpdate(
      optimisticUpdated,
      r1,
      { star_count: 2, viewer_has_starred: true },
      false,
      0
    );
    expect(rolledBackInPlace?.recipes[0]?.star_count).toBe(2);
  });
});

describe('recipeCommentsHelpers', () => {
  function makeComment(overrides: Partial<UiRecipeComment> & { id: string }): UiRecipeComment {
    return {
      parent_comment_id: null,
      depth: 0,
      author_key: 'user:alex',
      author_name: 'Alex Garcia',
      body_md: 'Great crust!',
      created_at: '2026-12-01T00:00:00.000Z',
      edited_at: null,
      deleted: false,
      deleted_by_role: null,
      can_edit: true,
      can_delete: true,
      ...overrides,
    };
  }

  it('detects Ctrl/Cmd+Enter submit shortcuts and prunes deleted comments and orphaned tombstones', () => {
    const mkEvt = (opts: { metaKey?: boolean; ctrlKey?: boolean; key: string; isComposing?: boolean }) =>
      ({
        metaKey: Boolean(opts.metaKey),
        ctrlKey: Boolean(opts.ctrlKey),
        key: opts.key,
        nativeEvent: { isComposing: Boolean(opts.isComposing) },
      }) as unknown as React.KeyboardEvent<HTMLTextAreaElement>;

    expect(isCommentSubmitShortcut(mkEvt({ ctrlKey: true, key: 'Enter' }))).toBe(true);
    expect(isCommentSubmitShortcut(mkEvt({ metaKey: true, key: 'Enter', isComposing: true }))).toBe(false);
    expect(isCommentSubmitShortcut(mkEvt({ key: 'Enter' }))).toBe(false);

    // Deleting a top-level comment without active children removes it completely
    const solo = makeComment({ id: 'c_solo' });
    const other = makeComment({ id: 'c_other' });
    expect(pruneDeletedCommentLocally([solo, other], solo).map((c) => c.id)).toEqual(['c_other']);

    // Deleting a top-level comment WITH an active reply turns it into a tombstone (author vs admin role)
    const parentAuthor = makeComment({ id: 'c_parent', can_edit: true });
    const reply = makeComment({ id: 'c_reply', parent_comment_id: 'c_parent', depth: 1 });
    const tombstoned = pruneDeletedCommentLocally([parentAuthor, reply], parentAuthor);
    expect(tombstoned[0]?.deleted).toBe(true);
    expect(tombstoned[0]?.deleted_by_role).toBe('author');

    const parentAdmin = makeComment({ id: 'c_parent_admin', can_edit: false });
    const reply2 = makeComment({ id: 'c_reply_2', parent_comment_id: 'c_parent_admin', depth: 1 });
    const tombstonedAdmin = pruneDeletedCommentLocally([parentAdmin, reply2], parentAdmin);
    expect(tombstonedAdmin[0]?.deleted_by_role).toBe('admin');

    // Deleting the last active reply under a tombstoned parent prunes both reply and tombstone
    expect(pruneDeletedCommentLocally(tombstoned, reply)).toEqual([]);

    // Deleting one of two active replies under a tombstoned parent keeps the tombstone and remaining reply
    const replyB = makeComment({ id: 'c_reply_b', parent_comment_id: 'c_parent', depth: 1 });
    const stillHasSibling = pruneDeletedCommentLocally([...tombstoned, replyB], reply);
    expect(stillHasSibling.map((c) => c.id)).toEqual(['c_parent', 'c_reply_b']);
  });
});

describe('recipeEditorHelpers', () => {
  it('builds editor lightbox items, focuses the first invalid field, and classifies submit errors', () => {
    const photos: UiRecipePhoto[] = [
      {
        id: 'ph_1',
        recipe_id: 'rec_1',
        url: '/api/media/ph_1',
        mime_type: 'image/jpeg',
        size_bytes: 12000,
        orientation: 1,
        card_side: 'front',
        caption: '',
        width: 800,
        height: 600,
        sort_order: 0,
        uploaded_by_name: 'Sidney Jones',
        created_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'ph_2',
        recipe_id: 'rec_1',
        url: '/api/media/ph_2',
        mime_type: 'image/png',
        size_bytes: 8000,
        orientation: 1,
        card_side: 'dish',
        caption: 'Served warm',
        width: null,
        height: null,
        sort_order: 1,
        uploaded_by_name: 'Alex Garcia',
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ];
    const items = buildEditorLightboxItems(photos, '');
    expect(items[0]?.meta).toContain('800×600');
    expect(items[1]?.caption).toBe('Served warm');
    expect(items[1]?.meta).not.toContain('×');

    const draft: RecipeEditorDraft = {
      title: '',
      slug: '',
      summary: '',
      course: 'dessert',
      servings: '',
      prep_minutes: '',
      cook_minutes: '',
      provenance_note: '',
      source_era: '',
      story_md: '',
      tags: [],
      attributed_person_id: null,
      ingredients: [{ id: 'ing_0', quantity: '', unit: '', item: '', note: '', group: '' }],
      steps: [{ id: 'step_0', instruction: '', note: '' }],
    };

    const focusSpies = {
      title: vi.fn(),
      slug: vi.fn(),
      prep: vi.fn(),
      cook: vi.fn(),
      ing: vi.fn(),
      step: vi.fn(),
    };
    const refs: EditorFieldRefs = {
      titleInputRef: { current: { focus: focusSpies.title } as unknown as HTMLInputElement },
      slugInputRef: { current: { focus: focusSpies.slug } as unknown as HTMLInputElement },
      prepInputRef: { current: { focus: focusSpies.prep } as unknown as HTMLInputElement },
      cookInputRef: { current: { focus: focusSpies.cook } as unknown as HTMLInputElement },
      ingredientItemRefs: {
        current: new Map([['ing_0', { focus: focusSpies.ing } as unknown as HTMLInputElement]]),
      },
      stepTextareaRefs: {
        current: new Map([['step_0', { focus: focusSpies.step } as unknown as HTMLTextAreaElement]]),
      },
    };

    focusInvalidEditorField({ title: 'Required' }, draft, refs);
    focusInvalidEditorField({ slug: 'Invalid' }, draft, refs);
    focusInvalidEditorField({ prep_minutes: 'Invalid' }, draft, refs);
    focusInvalidEditorField({ cook_minutes: 'Invalid' }, draft, refs);
    focusInvalidEditorField({ 'ingredients.0.item': 'Required' }, draft, refs);
    focusInvalidEditorField({ 'ingredients.9.item': 'Missing row' }, draft, refs);
    focusInvalidEditorField({ 'steps.0.instruction': 'Required' }, draft, refs);
    focusInvalidEditorField({ 'steps.9.instruction': 'Missing row' }, draft, refs);
    focusInvalidEditorField({ unknown_key: 'Ignored' }, draft, refs);
    focusInvalidEditorField({}, draft, refs);

    expect(focusSpies.title).toHaveBeenCalledTimes(1);
    expect(focusSpies.slug).toHaveBeenCalledTimes(1);
    expect(focusSpies.prep).toHaveBeenCalledTimes(1);
    expect(focusSpies.cook).toHaveBeenCalledTimes(1);
    expect(focusSpies.ing).toHaveBeenCalledTimes(1);
    expect(focusSpies.step).toHaveBeenCalledTimes(1);

    // classifyRecipeSubmitError branches
    expect(classifyRecipeSubmitError(new Error('Network down'))).toEqual({
      kind: 'form',
      message: 'Network down',
    });
    expect(classifyRecipeSubmitError('weird')).toEqual({
      kind: 'form',
      message: 'Unable to save this recipe right now.',
    });
    expect(
      classifyRecipeSubmitError({
        status: 409,
        code: 'RECIPE_SLUG_CONFLICT',
        message: 'Slug already exists',
      })
    ).toEqual({ kind: 'slug', message: 'Slug already exists' });
    expect(
      classifyRecipeSubmitError({
        status: 409,
        code: 'RECIPE_VERSION_CONFLICT',
        message: 'Version conflict',
        details: {
          expected_version: 2,
          server_version: 3,
          server_updated_at: '2026-12-01T00:00:00.000Z',
          server_updated_by_name: 'Steward',
          server_recipe: makeDetail('rec_conflict'),
        },
      })
    ).toMatchObject({ kind: 'conflict' });
    expect(
      classifyRecipeSubmitError({
        status: 409,
        code: 'RECIPE_VERSION_CONFLICT',
        message: 'Malformed conflict details',
        details: {},
      })
    ).toEqual({ kind: 'form', message: 'Malformed conflict details' });
    expect(
      classifyRecipeSubmitError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Fix fields',
        details: [{ path: 'title', message: 'Title is required' }],
      })
    ).toEqual({
      kind: 'fields',
      fieldErrors: { title: 'Title is required' },
      message: 'Fix fields',
    });
    expect(
      classifyRecipeSubmitError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Generic 400',
        details: {},
      })
    ).toEqual({ kind: 'form', message: 'Generic 400' });
    expect(
      classifyRecipeSubmitError({
        status: 500,
        code: 'INTERNAL_ERROR',
      })
    ).toEqual({ kind: 'form', message: 'Unable to save this recipe right now.' });
  });
});
