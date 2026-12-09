import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiRecipeDetailResponse, UiRecipePhoto } from '../../lib/recipesModel.js';
import type { RecipesPluginRuntimeValue } from './RecipesContext.js';
import { useRecipePhotosManager } from './useRecipePhotosManager.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makePhoto(id: string, overrides: Partial<UiRecipePhoto> = {}): UiRecipePhoto {
  return {
    id,
    recipe_id: 'rec_1',
    url: `/media/${id}.jpg`,
    caption: `Caption ${id}`,
    card_side: 'front',
    sort_order: 0,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as UiRecipePhoto;
}

function makeDetail(
  photos: readonly UiRecipePhoto[] = [makePhoto('ph_1'), makePhoto('ph_2')]
): UiRecipeDetailResponse {
  return {
    recipe: {
      id: 'rec_1',
      slug: 'alder-apple-pie',
      title: 'Alder Apple Pie',
      cover_photo_id: photos[0]?.id ?? null,
      cover_photo_url: photos[0]?.url ?? null,
    },
    photos: [...photos],
    media_limits: { max_photo_mb: 10, max_photos_per_recipe: 12 },
  } as unknown as UiRecipeDetailResponse;
}

type ManagerApi = ReturnType<typeof useRecipePhotosManager>;

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  if (activeContainer) {
    activeContainer.remove();
    activeContainer = null;
  }
});

interface ManagerStateRef {
  manager: ManagerApi;
  detail: UiRecipeDetailResponse | null;
}

function ManagerHarness(props: {
  readonly client: RecipesPluginRuntimeValue['client'];
  readonly initialDetail: UiRecipeDetailResponse | null;
  readonly onPhotoDeleted: () => void;
  readonly stateRef: ManagerStateRef;
}) {
  const [detail, setDetail] = useState<UiRecipeDetailResponse | null>(props.initialDetail);
  props.stateRef.detail = detail;
  props.stateRef.manager = useRecipePhotosManager(props.client, detail, setDetail, props.onPhotoDeleted);
  return null;
}

function mountManager(
  client: RecipesPluginRuntimeValue['client'],
  initialDetail: UiRecipeDetailResponse | null,
  onPhotoDeleted = vi.fn()
) {
  const stateRef = { detail: initialDetail } as ManagerStateRef;

  activeContainer = document.createElement('div');
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);
  act(() => {
    activeRoot?.render(
      <ManagerHarness
        client={client}
        initialDetail={initialDetail}
        onPhotoDeleted={onPhotoDeleted}
        stateRef={stateRef}
      />
    );
  });

  return {
    get manager() {
      return stateRef.manager;
    },
    get detail() {
      return stateRef.detail;
    },
    onPhotoDeleted,
  };
}

describe('useRecipePhotosManager', () => {
  it('handles guards when detail or client handlers are missing', async () => {
    const h = mountManager({} as RecipesPluginRuntimeValue['client'], null);
    expect(h.manager.remainingPhotoSlots).toBe(0);
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['a'], 'a.jpg', { type: 'image/jpeg' })]);
      await h.manager.handleSetCover(makePhoto('ph_1'));
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
      await h.manager.handleMovePhoto(0, 1);
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.manager.photoFeedback).toBeNull();
  });

  it('uploads single, multiple, partial-failure, and all-failure photo batches', async () => {
    const uploadRecipePhoto = vi.fn();
    const client = { uploadRecipePhoto } as unknown as RecipesPluginRuntimeValue['client'];
    const h = mountManager(client, makeDetail([]));

    // Empty files array is a no-op
    await act(async () => {
      await h.manager.handleUploadFiles([]);
    });
    expect(uploadRecipePhoto).not.toHaveBeenCalled();

    // Single file success with cover_photo_url
    uploadRecipePhoto.mockResolvedValueOnce({
      photo: makePhoto('ph_u1'),
      cover_photo_id: 'ph_u1',
      cover_photo_url: '/media/ph_u1.jpg',
    });
    act(() => {
      h.manager.setUploadCaption('  Handwritten card  ');
      h.manager.setUploadCardSide('back');
      h.manager.setUploadSetCover(true);
    });
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['x'], 'one.jpg', { type: 'image/jpeg' })]);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'success', message: 'Recipe card photo uploaded.' });
    expect(h.detail?.photos).toHaveLength(1);
    expect(h.detail?.recipe.cover_photo_id).toBe('ph_u1');

    // Multi-file success (2 files)
    uploadRecipePhoto
      .mockResolvedValueOnce({ photo: makePhoto('ph_u2'), cover_photo_id: 'ph_u1' })
      .mockResolvedValueOnce({ photo: makePhoto('ph_u3'), cover_photo_id: 'ph_u1' });
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['x'], 'two.jpg', { type: 'image/jpeg' }),
        new File(['y'], 'three.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback).toEqual({
      tone: 'success',
      message: 'Uploaded 2 recipe card photos.',
    });

    // Partial success (1 ok + 1 Error failure)
    uploadRecipePhoto
      .mockResolvedValueOnce({ photo: makePhoto('ph_u4'), cover_photo_id: 'ph_u1' })
      .mockRejectedValueOnce(new Error('Too large'));
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['x'], 'four.jpg', { type: 'image/jpeg' }),
        new File(['y'], 'five.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback?.tone).toBe('error');
    expect(h.manager.photoFeedback?.message).toContain(
      'Uploaded 1 photo, but failed on: five.jpg: Too large'
    );

    // Partial success (2 ok + 1 non-Error failure)
    uploadRecipePhoto
      .mockResolvedValueOnce({ photo: makePhoto('ph_u5'), cover_photo_id: 'ph_u1' })
      .mockResolvedValueOnce({ photo: makePhoto('ph_u6'), cover_photo_id: 'ph_u1' })
      .mockRejectedValueOnce('raw-error');
    await act(async () => {
      await h.manager.handleUploadFiles([
        new File(['x'], 'six.jpg', { type: 'image/jpeg' }),
        new File(['y'], 'seven.jpg', { type: 'image/jpeg' }),
        new File(['z'], 'eight.jpg', { type: 'image/jpeg' }),
      ]);
    });
    expect(h.manager.photoFeedback?.message).toContain(
      'Uploaded 2 photos, but failed on: eight.jpg: Upload failed.'
    );

    // All fail
    uploadRecipePhoto.mockRejectedValueOnce(new Error('Disk full'));
    await act(async () => {
      await h.manager.handleUploadFiles([new File(['x'], 'nine.jpg', { type: 'image/jpeg' })]);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'error', message: 'nine.jpg: Disk full' });

    act(() => {
      h.manager.resetPhotoState();
    });
    expect(h.manager.photoFeedback).toBeNull();
    expect(h.manager.photoAction).toEqual({ kind: 'idle' });
  });

  it('handles setCover, savePhotoEdit, movePhoto, and confirmDeletePhoto success and error branches', async () => {
    const updateRecipePhoto = vi.fn();
    const reorderRecipePhotos = vi.fn();
    const deleteRecipePhoto = vi.fn();
    const client = {
      updateRecipePhoto,
      reorderRecipePhotos,
      deleteRecipePhoto,
    } as unknown as RecipesPluginRuntimeValue['client'];
    const p1 = makePhoto('ph_1');
    const p2 = makePhoto('ph_2');
    const h = mountManager(client, makeDetail([p1, p2]));

    // handleSetCover success (without cover_photo_url fallback to res.photo.url) & errors
    updateRecipePhoto.mockResolvedValueOnce({ photo: p2, cover_photo_id: 'ph_2' });
    await act(async () => {
      await h.manager.handleSetCover(p2);
    });
    expect(h.detail?.recipe.cover_photo_id).toBe('ph_2');
    expect(h.manager.photoFeedback?.tone).toBe('success');

    updateRecipePhoto.mockRejectedValueOnce(new Error('Cover err'));
    await act(async () => {
      await h.manager.handleSetCover(p1);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'error', message: 'Cover err' });

    updateRecipePhoto.mockRejectedValueOnce('non-error');
    await act(async () => {
      await h.manager.handleSetCover(p1);
    });
    expect(h.manager.photoFeedback).toEqual({ tone: 'error', message: 'Unable to set cover photo.' });

    // handleSavePhotoEdit: idle guard, success, Error, non-Error
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    act(() => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'ph_1', caption: ' Updated ', cardSide: 'back' });
    });
    updateRecipePhoto.mockResolvedValueOnce({
      photo: makePhoto('ph_1', { caption: 'Updated', card_side: 'back' }),
    });
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoAction).toEqual({ kind: 'idle' });
    expect(h.manager.photoFeedback?.message).toBe('Photo details saved.');

    act(() => {
      h.manager.setPhotoAction({ kind: 'editing', photoId: 'ph_1', caption: 'Bad', cardSide: 'front' });
    });
    updateRecipePhoto.mockRejectedValueOnce(new Error('Edit failed'));
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Edit failed');

    updateRecipePhoto.mockRejectedValueOnce('non-error');
    await act(async () => {
      await h.manager.handleSavePhotoEdit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to save photo details.');

    // handleMovePhoto: out-of-bounds guards, success, Error, non-Error
    await act(async () => {
      await h.manager.handleMovePhoto(0, -1);
      await h.manager.handleMovePhoto(1, 1);
    });
    expect(reorderRecipePhotos).not.toHaveBeenCalled();

    reorderRecipePhotos.mockResolvedValueOnce({ photos: [p2, p1] });
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.detail?.photos.map((p) => p.id)).toEqual(['ph_2', 'ph_1']);

    reorderRecipePhotos.mockRejectedValueOnce(new Error('Reorder failed'));
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Reorder failed');

    reorderRecipePhotos.mockRejectedValueOnce('non-error');
    await act(async () => {
      await h.manager.handleMovePhoto(0, 1);
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to reorder recipe photos.');

    // handleConfirmDeletePhoto: Error, non-Error, delete non-cover, delete cover (promotes next -> null)
    deleteRecipePhoto.mockRejectedValueOnce(new Error('Delete failed'));
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Delete failed');

    deleteRecipePhoto.mockRejectedValueOnce('non-error');
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.manager.photoFeedback?.message).toBe('Unable to delete photo.');

    // Delete non-cover ph_1 (cover is ph_2)
    deleteRecipePhoto.mockResolvedValueOnce(undefined);
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_1');
    });
    expect(h.detail?.recipe.cover_photo_id).toBe('ph_2');
    expect(h.onPhotoDeleted).toHaveBeenCalledTimes(1);

    // Delete cover ph_2 (last photo -> cover becomes null)
    deleteRecipePhoto.mockResolvedValueOnce(undefined);
    await act(async () => {
      await h.manager.handleConfirmDeletePhoto('ph_2');
    });
    expect(h.detail?.recipe.cover_photo_id).toBeNull();
    expect(h.detail?.recipe.cover_photo_url).toBeNull();
    expect(h.onPhotoDeleted).toHaveBeenCalledTimes(2);
  });
});
