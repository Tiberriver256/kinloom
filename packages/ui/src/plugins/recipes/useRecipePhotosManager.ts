import type React from 'react';
import { useState } from 'react';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import type { UiRecipeCardSide, UiRecipePhoto } from '../../lib/recipes/schemas.js';
import type { RecipesPluginRuntimeValue } from './RecipesContext.js';

export type PhotoCardActionState =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'editing';
      readonly photoId: string;
      readonly caption: string;
      readonly cardSide: UiRecipeCardSide;
    }
  | { readonly kind: 'confirm_delete'; readonly photoId: string };

export interface PhotoFeedbackBanner {
  readonly tone: 'success' | 'error';
  readonly message: string;
}

type UploadOutcome =
  | {
      readonly ok: true;
      readonly res: {
        readonly photo: UiRecipePhoto;
        readonly cover_photo_id: string | null;
        readonly cover_photo_url?: string | null | undefined;
      };
    }
  | { readonly ok: false; readonly error: string };

function summarizeUploadOutcomes(
  outcomes: readonly UploadOutcome[],
  skippedCount: number,
  maxPhotosPerRecipe: number
) {
  const uploadedPhotos: UiRecipePhoto[] = [];
  let latestCoverId: string | null | undefined;
  let latestCoverUrl: string | null | undefined;
  const failureMessages: string[] = [];

  for (const outcome of outcomes) {
    if (outcome.ok) {
      uploadedPhotos.push(outcome.res.photo);
      latestCoverId = outcome.res.cover_photo_id;
      if (outcome.res.cover_photo_url) {
        latestCoverUrl = outcome.res.cover_photo_url;
      }
    } else {
      failureMessages.push(outcome.error);
    }
  }

  const skippedSuffix =
    skippedCount > 0
      ? ` ${skippedCount} ${skippedCount === 1 ? 'file was' : 'files were'} skipped because the ${maxPhotosPerRecipe}-photo limit was reached.`
      : '';

  let feedback: PhotoFeedbackBanner | null = null;
  if (failureMessages.length > 0) {
    const count = uploadedPhotos.length;
    feedback = {
      tone: 'error',
      message: `${
        count > 0
          ? `Uploaded ${count} ${count === 1 ? 'photo' : 'photos'}, but failed on: ${failureMessages.join(' ')}`
          : failureMessages.join(' ')
      }${skippedSuffix}`,
    };
  } else if (uploadedPhotos.length > 0) {
    feedback = {
      tone: 'success',
      message: `${
        uploadedPhotos.length === 1
          ? 'Recipe card photo uploaded.'
          : `Uploaded ${uploadedPhotos.length} recipe card photos.`
      }${skippedSuffix}`,
    };
  }

  return { uploadedPhotos, latestCoverId, latestCoverUrl, feedback };
}

function applyDeletedPhotoToDetail(
  prev: UiRecipeDetailResponse | null,
  photoId: string
): UiRecipeDetailResponse | null {
  if (!prev) {
    return prev;
  }
  const remaining = prev.photos.filter((p) => p.id !== photoId);
  const nextCover =
    prev.recipe.cover_photo_id === photoId ? (remaining[0]?.id ?? null) : prev.recipe.cover_photo_id;
  const nextCoverPhoto = nextCover ? (remaining.find((p) => p.id === nextCover) ?? null) : null;
  return {
    ...prev,
    recipe: {
      ...prev.recipe,
      cover_photo_id: nextCover,
      cover_photo_url: nextCoverPhoto?.url ?? null,
    },
    photos: remaining,
  };
}

export function useRecipePhotosManager(
  client: RecipesPluginRuntimeValue['client'],
  detail: UiRecipeDetailResponse | null,
  setDetail: React.Dispatch<React.SetStateAction<UiRecipeDetailResponse | null>>,
  onPhotoDeleted: () => void
) {
  const [uploadCaption, setUploadCaption] = useState<string>('');
  const [uploadCardSide, setUploadCardSide] = useState<UiRecipeCardSide>('front');
  const [uploadSetCover, setUploadSetCover] = useState<boolean>(false);
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [photoBusyId, setPhotoBusyId] = useState<string | null>(null);
  const [photoAction, setPhotoAction] = useState<PhotoCardActionState>({ kind: 'idle' });
  const [photoFeedback, setPhotoFeedback] = useState<PhotoFeedbackBanner | null>(null);

  const maxPhotoMb = detail?.media_limits?.max_photo_mb ?? 10;
  const maxPhotosPerRecipe = detail?.media_limits?.max_photos_per_recipe ?? 12;
  const remainingPhotoSlots = detail ? Math.max(0, maxPhotosPerRecipe - detail.photos.length) : 0;

  const resetPhotoState = (): void => {
    setPhotoAction({ kind: 'idle' });
    setPhotoFeedback(null);
  };

  const handleUploadFiles = async (files: readonly File[]): Promise<void> => {
    if (!detail || !client.uploadRecipePhoto || files.length === 0) {
      return;
    }
    const uploadPhoto = client.uploadRecipePhoto;
    const targetSlug = detail.recipe.slug;
    const filesToUpload = files.slice(0, Math.max(1, remainingPhotoSlots));
    const skippedCount = Math.max(0, files.length - filesToUpload.length);
    setUploading(true);
    setPhotoFeedback(null);
    setUploadProgress(
      filesToUpload.length > 1
        ? `Uploading ${filesToUpload.length} photos…`
        : `Uploading ${filesToUpload[0]?.name ?? 'photo'}…`
    );

    try {
      const outcomes: UploadOutcome[] = await Promise.all(
        filesToUpload.map(async (file, i) => {
          try {
            const res = await uploadPhoto(targetSlug, {
              file,
              caption: uploadCaption.trim(),
              card_side: uploadCardSide,
              set_cover: i === 0 && uploadSetCover,
            });
            return { ok: true as const, res };
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Upload failed.';
            return { ok: false as const, error: `${file.name}: ${msg}` };
          }
        })
      );

      const summary = summarizeUploadOutcomes(outcomes, skippedCount, maxPhotosPerRecipe);
      if (summary.uploadedPhotos.length > 0) {
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                recipe: {
                  ...prev.recipe,
                  cover_photo_id:
                    summary.latestCoverId !== undefined ? summary.latestCoverId : prev.recipe.cover_photo_id,
                  cover_photo_url: summary.latestCoverUrl ?? prev.recipe.cover_photo_url,
                },
                photos: [...prev.photos, ...summary.uploadedPhotos],
              }
            : prev
        );
        setUploadCaption('');
        setUploadSetCover(false);
      }
      if (summary.feedback) {
        setPhotoFeedback(summary.feedback);
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleSetCover = async (photo: UiRecipePhoto): Promise<void> => {
    if (!detail || !client.updateRecipePhoto) {
      return;
    }
    setPhotoBusyId(photo.id);
    setPhotoFeedback(null);
    try {
      const res = await client.updateRecipePhoto(detail.recipe.slug, photo.id, { set_cover: true });
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              recipe: {
                ...prev.recipe,
                cover_photo_id: res.cover_photo_id,
                cover_photo_url: res.cover_photo_url ?? res.photo.url,
              },
              photos: prev.photos.map((p) => (p.id === res.photo.id ? res.photo : p)),
            }
          : prev
      );
      setPhotoFeedback({ tone: 'success', message: 'Primary cover photo updated.' });
    } catch (err: unknown) {
      setPhotoFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to set cover photo.',
      });
    } finally {
      setPhotoBusyId(null);
    }
  };

  const handleSavePhotoEdit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!detail || !client.updateRecipePhoto || photoAction.kind !== 'editing') {
      return;
    }
    const { photoId, caption, cardSide } = photoAction;
    setPhotoBusyId(photoId);
    setPhotoFeedback(null);
    try {
      const res = await client.updateRecipePhoto(detail.recipe.slug, photoId, {
        caption: caption.trim(),
        card_side: cardSide,
      });
      setDetail((prev) =>
        prev ? { ...prev, photos: prev.photos.map((p) => (p.id === res.photo.id ? res.photo : p)) } : prev
      );
      setPhotoAction({ kind: 'idle' });
      setPhotoFeedback({ tone: 'success', message: 'Photo details saved.' });
    } catch (err: unknown) {
      setPhotoFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to save photo details.',
      });
    } finally {
      setPhotoBusyId(null);
    }
  };

  const handleMovePhoto = async (index: number, delta: -1 | 1): Promise<void> => {
    if (!detail || !client.reorderRecipePhotos) {
      return;
    }
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= detail.photos.length) {
      return;
    }
    const reorderedIds = detail.photos.map((p) => p.id);
    const [moved] = reorderedIds.splice(index, 1);
    if (!moved) {
      return;
    }
    reorderedIds.splice(nextIndex, 0, moved);
    setPhotoBusyId(moved);
    setPhotoFeedback(null);
    try {
      const res = await client.reorderRecipePhotos(detail.recipe.slug, reorderedIds);
      setDetail((prev) => (prev ? { ...prev, photos: [...res.photos] } : prev));
    } catch (err: unknown) {
      setPhotoFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to reorder recipe photos.',
      });
    } finally {
      setPhotoBusyId(null);
    }
  };

  const handleConfirmDeletePhoto = async (photoId: string): Promise<void> => {
    if (!detail || !client.deleteRecipePhoto) {
      return;
    }
    setPhotoBusyId(photoId);
    setPhotoFeedback(null);
    try {
      await client.deleteRecipePhoto(detail.recipe.slug, photoId);
      setDetail((prev) => applyDeletedPhotoToDetail(prev, photoId));
      onPhotoDeleted();
      setPhotoAction({ kind: 'idle' });
      setPhotoFeedback({ tone: 'success', message: 'Recipe card photo deleted.' });
    } catch (err: unknown) {
      setPhotoFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to delete photo.',
      });
    } finally {
      setPhotoBusyId(null);
    }
  };

  return {
    uploadCaption,
    uploadCardSide,
    uploadSetCover,
    uploading,
    uploadProgress,
    photoBusyId,
    photoAction,
    photoFeedback,
    maxPhotoMb,
    maxPhotosPerRecipe,
    remainingPhotoSlots,
    setUploadCaption,
    setUploadCardSide,
    setUploadSetCover,
    setPhotoAction,
    setPhotoFeedback,
    resetPhotoState,
    handleUploadFiles,
    handleSetCover,
    handleSavePhotoEdit,
    handleMovePhoto,
    handleConfirmDeletePhoto,
  };
}
