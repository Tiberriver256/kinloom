import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiRecipeDetailResponse, UiRecipePhoto } from '../../lib/recipesModel.js';
import type { RecipesPluginRuntimeValue } from './RecipesContext.js';
import { useRecipePhotosManager } from './useRecipePhotosManager.js';

function makePhoto(id: string, overrides: Partial<UiRecipePhoto> = {}): UiRecipePhoto {
  return {
    id,
    recipe_id: 'rec_1',
    url: `/api/recipes/apple-pie/photos/${id}`,
    mime_type: 'image/jpeg',
    size_bytes: 1024,
    width: 800,
    height: 600,
    orientation: 1,
    caption: `Caption ${id}`,
    card_side: 'front',
    sort_order: 0,
    uploaded_by_name: 'Sidney Jones',
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeDetail(
  photos: readonly UiRecipePhoto[] = [makePhoto('ph_1'), makePhoto('ph_2')]
): UiRecipeDetailResponse {
  return {
    recipe: {
      id: 'rec_1',
      slug: 'apple-pie',
      title: 'Apple Pie',
      summary: 'Family apple pie recipe.',
      prep_minutes: 20,
      cook_minutes: 45,
      servings: '8',
      course: 'dessert',
      tags: ['holiday'],
      provenance_note: 'Sidney Jones',
      source_era: '1940',
      attributed_person_id: 'per_1',
      attributed_person: null,
      story_md: 'Family recipe.',
      ingredients: [{ id: 'ing_1', quantity: '4', unit: 'cups', item: 'Apples', note: '', group: '' }],
      steps: [{ id: 'stp_1', instruction: 'Bake', note: '' }],
      cover_photo_id: photos[0]?.id ?? null,
      cover_photo_url: photos[0]?.url ?? null,
      star_count: 1,
      comment_count: 0,
      viewer_has_starred: false,
      version: 1,
      created_by_name: 'Sidney Jones',
      updated_by_name: 'Sidney Jones',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    photos: [...photos],
    viewer_has_starred: false,
    permissions: {
      can_edit: true,
      can_delete: true,
      can_upload: true,
      can_star: true,
      can_comment: true,
    },
    media_limits: {
      max_photo_mb: 8,
      max_photos_per_recipe: 4,
    },
  };
}

function RecipePhotosHarness({
  initialDetail,
  client,
  onPhotoDeleted,
  onSnapshot,
}: {
  readonly initialDetail: UiRecipeDetailResponse | null;
  readonly client: RecipesPluginRuntimeValue['client'];
  readonly onPhotoDeleted: () => void;
  readonly onSnapshot: (
    detail: UiRecipeDetailResponse | null,
    manager: ReturnType<typeof useRecipePhotosManager>
  ) => void;
}) {
  const [detail, setDetail] = useState<UiRecipeDetailResponse | null>(initialDetail);
  const manager = useRecipePhotosManager(client, detail, setDetail, onPhotoDeleted);
  useLayoutEffect(() => {
    onSnapshot(detail, manager);
  });
  return null;
}

describe('useRecipePhotosManager branch coverage', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function mountHarness(
    initialDetail: UiRecipeDetailResponse | null,
    clientOverrides: Partial<RecipesPluginRuntimeValue['client']> = {},
    onPhotoDeleted: () => void = vi.fn()
  ) {
    let latestManager!: ReturnType<typeof useRecipePhotosManager>;
    let latestDetail: UiRecipeDetailResponse | null = initialDetail;
    const client = {
      listRecipes: vi.fn(),
      getRecipe: vi.fn(),
      ...clientOverrides,
    } as unknown as RecipesPluginRuntimeValue['client'];

    act(() => {
      root.render(
        <RecipePhotosHarness
          initialDetail={initialDetail}
          client={client}
          onPhotoDeleted={onPhotoDeleted}
          onSnapshot={(d, m) => {
            latestDetail = d;
            latestManager = m;
          }}
        />
      );
    });

    return {
      get manager() {
        return latestManager;
      },
      get detail() {
        return latestDetail;
      },
      onPhotoDeleted,
    };
  }

  it('guards no-op paths when detail is null or client handlers are missing', async () => {
    const h = mountHarness(null);
    expect(h.manager.maxPhotoMb).toBe(10);
    expect(h.manager.maxPhotosPerRecipe).toBe(12);
    expect(h.manager.remainingPhotoSlots).toBe(0);

    await act(async () => {
      await h.manager.handleUploadFiles([new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
      await h.manager.handleSetCover(makePhoto('ph_1'));
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
      await h.manager.handleMovePhoto(0, 1);
      await h.manager.handleConfirmDeletePhoto('ph_1');
      h.manager.resetPhotoState();
    });

    expect(h.manager.photoFeedback).toBeNull();
  });

  it('handles single, multi, partial-failure, and total-failure photo uploads', async () => {
    const uploadRecipePhoto = vi
      .fn()
      // 1. Single upload success
      .mockResolvedValueOnce({
        photo: makePhoto('ph_3'),
        cover_photo_id: 'ph_3',
        cover_photo_url: '/api/recipes/apple-pie/photos/ph_3',
      })
      // 2. Multi upload: 1 success + 1 Error failure + 1 non-Error failure
      .mockResolvedValueOnce({
        photo: makePhoto('ph_4'),
        cover_photo_id: 'ph_4',
      })
      .mockRejectedValueOnce(new Error('Too large'))
      // 3. Total failure
      .mockRejectedValueOnce('string-error');

    const h = mountHarness(makeDetail([makePhoto('ph_1')]), { uploadRecipePhoto });

    // Empty files array is a no-op
    await act(async () => {
      await h.manager.handleUploadFiles([]);
    });
    expect(uploadRecipePhoto).not.toHaveBeenCalled();

    // Single upload success
    await act(async () => {
      h.manager.setUploadCaption(' Front card ');
      h.manager.setUploadSetCover(true);
    });
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['1'], 'front.jpg', { type: 'image/jpeg' })]);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'success', message: 'Recipe card photo uploaded.' });
    expect(h.detail?.photos.length).toBe(2);

    // Partial failure (1 uploaded, 1 failed)
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['2'], 'back.jpg', { type: 'image/jpeg' }),
        new File(['3'], 'huge.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback?.tone).toBe('error');
    expect(h.manager.photoFeedback?.message).toContain(
      'Uploaded 1 photo, but failed on: huge.jpg: Too large'
    );

    // Total failure with non-Error rejection
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['4'], 'bad.jpg', { type: 'image/jpeg' })]);
    });
    expect(h.manager.photoFeedback?.tone).toBe('error');
    expect(h.manager.photoFeedback?.message).toContain('bad.jpg: Upload failed.');
  });

  it('handles multi-photo success message, setCover, saveEdit, reorder, and delete (success + error)', async () => {
    const uploadRecipePhoto = vi
      .fn()
      .mockResolvedValueOnce({ photo: makePhoto('ph_3'), cover_photo_id: 'ph_1' })
      .mockResolvedValueOnce({ photo: makePhoto('ph_4'), cover_photo_id: 'ph_1' });

    const updateRecipePhoto = vi
      .fn()
      // setCover success
      .mockResolvedValueOnce({
        photo: makePhoto('ph_2'),
        cover_photo_id: 'ph_2',
        cover_photo_url: null,
      })
      // setCover error (Error + non-Error)
      .mockRejectedValueOnce(new Error('Forbidden'))
      .mockRejectedValueOnce('unknown')
      // saveEdit success
      .mockResolvedValueOnce({
        photo: makePhoto('ph_1', { caption: 'Updated', card_side: 'back' }),
        cover_photo_id: 'ph_2',
      })
      // saveEdit error (Error + non-Error)
      .mockRejectedValueOnce(new Error('Save failed'))
      .mockRejectedValueOnce('unknown');

    const reorderRecipePhotos = vi
      .fn()
      .mockResolvedValueOnce({ photos: [makePhoto('ph_2'), makePhoto('ph_1')] })
      .mockRejectedValueOnce(new Error('Reorder failed'))
      .mockRejectedValueOnce('unknown');

    const deleteRecipePhoto = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('Delete failed'))
      .mockRejectedValueOnce('unknown');

    const onPhotoDeleted = vi.fn();
    const h = mountHarness(
      makeDetail([makePhoto('ph_1'), makePhoto('ph_2')]),
      { uploadRecipePhoto, updateRecipePhoto, reorderRecipePhotos, deleteRecipePhoto },
      onPhotoDeleted
    );

    // Multi upload success
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['a'], 'a.jpg', { type: 'image/jpeg' }),
        new File(['b'], 'b.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'success', message: 'Uploaded 2 recipe card photos.' });

    // Set cover: success, Error, non-Error
    await act(async () => {
      await h.manager.handleSetCover(makePhoto('ph_2'));
    });
    expect(h.manager.photoFeedback?.tone).toBe('success');
    await act(async () => {
      await h.manager.handleSetCover(makePhoto('ph_2'));
    });
    expect(h.manager.photoFeedback?.message).toBe('Forbidden');
    await act(async () => {
      await h.manager.handleSetCover(makePhoto('ph_2'));
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to set cover photo.');

    // Save edit when idle is no-op
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    // Save edit: success, Error, non-Error
    await act(async () => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'ph_1', caption: ' Updated ', cardSide: 'back' });
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Photo details saved.');
    await act(async () => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'ph_1', caption: 'x', cardSide: 'front' });
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Save failed');
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to save photo details.');

    // Reorder: out-of-bounds no-op, success, Error, non-Error
    await act(async () => {
      await h.manager.handleMovePhoto(0, -1);
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.detail?.photos[0]?.id).toBe('ph_2');
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Reorder failed');
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to reorder recipe photos.');

    // Delete: success (deletes current cover ph_2 -> promotes ph_1), Error, non-Error
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_2');
    });
    expect(onPhotoDeleted).toHaveBeenCalledTimes(1);
    expect(h.detail?.recipe.cover_photo_id).toBe('ph_1');
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Delete failed');
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to delete photo.');
  });
});
