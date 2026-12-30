/** @vitest-environment jsdom */
import type React from 'react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import type { UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { useRecipePhotosManager } from './useRecipePhotosManager.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePhoto(id: string, side: 'front' | 'back' = 'front'): UiRecipePhoto {
  return {
    id,
    recipe_id: 'rec_1',
    url: `/media/${id}.jpg`,
    mime_type: 'image/jpeg',
    size_bytes: 1024,
    width: 800,
    height: 600,
    orientation: 1,
    caption: `Caption ${id}`,
    card_side: side,
    sort_order: 0,
    uploaded_by_name: 'Alex',
    created_at: '2026-01-01T00:00:00Z',
  };
}

function makeDetail(photos: UiRecipePhoto[], maxPhotos = 2): UiRecipeDetailResponse {
  return {
    recipe: {
      id: 'rec_1',
      slug: 'apple-pie',
      title: 'Apple Pie',
      summary: 'Warm spiced pie',
      course: 'dessert',
      source_era: '1930s',
      prep_minutes: 20,
      cook_minutes: 45,
      servings: '8 slices',
      attributed_person_id: null,
      attributed_person: null,
      provenance_note: '',
      story_md: '',
      ingredients: [{ id: 'i1', quantity: '4', unit: 'cups', item: 'Apples', note: '', group: '' }],
      steps: [{ id: 's1', instruction: 'Bake', note: '' }],
      tags: [],
      cover_photo_id: photos[0]?.id ?? null,
      cover_photo_url: photos[0]?.url ?? null,
      version: 1,
      star_count: 0,
      viewer_has_starred: false,
      comment_count: 0,
      created_by_name: 'Alex',
      updated_by_name: 'Alex',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    photos,
    viewer_has_starred: false,
    permissions: {
      can_edit: true,
      can_delete: true,
      can_upload: true,
      can_star: true,
      can_comment: true,
    },
    media_limits: {
      max_photo_mb: 10,
      max_photos_per_recipe: maxPhotos,
    },
  };
}

interface PhotosManagerHarnessProps {
  readonly client: RecipesClient;
  readonly initialDetail: UiRecipeDetailResponse | null;
  readonly onPhotoDeleted: () => void;
  readonly stateRef: {
    manager: ReturnType<typeof useRecipePhotosManager> | null;
    detail: UiRecipeDetailResponse | null;
  };
}

const PhotosManagerHarness: React.FC<PhotosManagerHarnessProps> = ({
  client,
  initialDetail,
  onPhotoDeleted,
  stateRef,
}) => {
  const [detail, setDetail] = useState<UiRecipeDetailResponse | null>(initialDetail);
  const manager = useRecipePhotosManager(client, detail, setDetail, onPhotoDeleted);
  stateRef.manager = manager;
  stateRef.detail = detail;
  return null;
};

describe('useRecipePhotosManager branch coverage', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  function mountHook(
    client: RecipesClient,
    initialDetail: UiRecipeDetailResponse | null,
    onPhotoDeleted = vi.fn()
  ) {
    const stateRef: PhotosManagerHarnessProps['stateRef'] = {
      manager: null,
      detail: initialDetail,
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <PhotosManagerHarness
          client={client}
          initialDetail={initialDetail}
          onPhotoDeleted={onPhotoDeleted}
          stateRef={stateRef}
        />
      );
    });
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });
    return {
      get manager() {
        return stateRef.manager!;
      },
      get detail() {
        return stateRef.detail;
      },
    };
  }

  it('covers uploads (single, multi, partial failure, all failure, overflow skipped), cover, edit, reorder, delete, and guards', async () => {
    const p1 = makePhoto('p1', 'front');
    const p2 = makePhoto('p2', 'back');
    const p3 = makePhoto('p3', 'front');

    // 1. Null detail / missing client methods are safe no-ops
    const bareClient: RecipesClient = {
      listRecipes: vi.fn(async () => ({
        recipes: [],
        total: 0,
        limit: 24,
        offset: 0,
        facets: { courses: [], eras: [], tags: [], ancestors: [] },
      })),
      getRecipe: vi.fn(async () => null),
      listRecipesByPerson: vi.fn(async () => null),
    };
    const bare = mountHook(bareClient, null);
    expect(bare.manager.remainingPhotoSlots).toBe(0);
    await act(async () => {
      await bare.manager.handleUploadFiles([new File(['x'], 'a.jpg', { type: 'image/jpeg' })]);
      await bare.manager.handleSetCover(p1);
      await bare.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
      await bare.manager.handleMovePhoto(0, 1);
      await bare.manager.handleConfirmDeletePhoto('p1');
    });

    // 2. Full client exercising upload outcomes (partial failure + skipped overflow + single/multi success)
    let uploadCall = 0;
    const uploadMock = vi.fn(async () => {
      uploadCall += 1;
      if (uploadCall === 1) {
        return { photo: p2, cover_photo_id: 'p2', cover_photo_url: p2.url };
      }
      if (uploadCall === 2) {
        throw new Error('Too big');
      }
      if (uploadCall === 3) {
        throw 'raw upload error';
      }
      return { photo: p3, cover_photo_id: 'p1', cover_photo_url: null };
    });
    const updateMock = vi
      .fn()
      .mockResolvedValueOnce({ photo: p2, cover_photo_id: 'p2', cover_photo_url: undefined })
      .mockRejectedValueOnce(new Error('Cover err'))
      .mockRejectedValueOnce('raw cover err')
      .mockResolvedValueOnce({ photo: { ...p1, caption: 'Updated' }, cover_photo_id: 'p2' })
      .mockRejectedValueOnce(new Error('Edit err'))
      .mockRejectedValueOnce('raw edit err');
    const reorderMock = vi
      .fn()
      .mockResolvedValueOnce({ photos: [p2, p1] })
      .mockRejectedValueOnce(new Error('Reorder err'))
      .mockRejectedValueOnce('raw reorder err');
    const deleteMock = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Delete err'))
      .mockRejectedValueOnce('raw delete err');

    const fullClient: RecipesClient = {
      ...bareClient,
      uploadRecipePhoto: uploadMock,
      updateRecipePhoto: updateMock,
      reorderRecipePhotos: reorderMock,
      deleteRecipePhoto: deleteMock,
    };
    const onDeleted = vi.fn();
    const h = mountHook(fullClient, makeDetail([p1], 3), onDeleted);

    // Partial failure (1 ok + 1 Error) + 1 skipped file because maxPhotos = 3 and 1 already exists -> 2 slots
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['1'], 'one.jpg', { type: 'image/jpeg' }),
        new File(['2'], 'two.jpg', { type: 'image/jpeg' }),
        new File(['3'], 'three.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback?.tone).toBe('error');
    expect(h.manager.photoFeedback?.message).toContain('Uploaded 1 photo, but failed on: two.jpg: Too big');
    expect(h.manager.photoFeedback?.message).toContain(
      '1 file was skipped because the 3-photo limit was reached.'
    );

    // All-failure with non-Error + 2 skipped files
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['x'], 'bad.jpg', { type: 'image/jpeg' }),
        new File(['y'], 'skip1.jpg', { type: 'image/jpeg' }),
        new File(['z'], 'skip2.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback?.message).toContain('bad.jpg: Upload failed.');
    expect(h.manager.photoFeedback?.message).toContain('2 files were skipped');

    // Single success upload
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['ok'], 'ok.jpg', { type: 'image/jpeg' })]);
    });
    expect(h.manager.photoFeedback?.tone).toBe('success');
    expect(h.manager.photoFeedback?.message).toBe('Recipe card photo uploaded.');

    // Set cover: success, Error, non-Error
    await act(async () => {
      await h.manager.handleSetCover(p2);
    });
    expect(h.manager.photoFeedback?.message).toBe('Primary cover photo updated.');
    await act(async () => {
      await h.manager.handleSetCover(p2);
    });
    expect(h.manager.photoFeedback?.message).toBe('Cover err');
    await act(async () => {
      await h.manager.handleSetCover(p2);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to set cover photo.');

    // Save photo edit: success, Error, non-Error
    act(() => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'p1', caption: 'Updated', cardSide: 'back' });
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Photo details saved.');
    act(() => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'p1', caption: 'Fail', cardSide: 'front' });
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Edit err');
    act(() => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'p1', caption: 'Fail2', cardSide: 'front' });
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to save photo details.');

    // Reorder: out of bounds no-op, success, Error, non-Error
    await act(async () => {
      await h.manager.handleMovePhoto(0, -1);
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.detail?.photos[0]?.id).toBe('p2');
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Reorder err');
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to reorder recipe photos.');

    // Delete: delete current cover (falls back to next photo), delete non-cover, Error, non-Error
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('p2');
    });
    expect(h.detail?.recipe.cover_photo_id).toBe('p1');
    expect(onDeleted).toHaveBeenCalledTimes(1);
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('p3');
    });
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('p1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Delete err');
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('p1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to delete photo.');

    act(() => {
      h.manager.resetPhotoState();
    });
    expect(h.manager.photoFeedback).toBeNull();
  });
});
