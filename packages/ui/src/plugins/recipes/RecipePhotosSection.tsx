import type React from 'react';
import { useId } from 'react';
import { ArchivalFileDropzone } from '../../components/ArchivalFileDropzone.js';
import { ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { ArchivalImage } from '../../components/Atoms.js';
import { Select } from '../../components/Select.js';
import { cx } from '../../lib/cx.js';
import {
  UI_RECIPE_CARD_SIDE_LABELS,
  UI_RECIPE_CARD_SIDES,
  type UiRecipeCardSide,
  type UiRecipePhoto,
} from '../../lib/recipes/schemas.js';
import { formatRecipePhotoAlt } from './culinaryFormat.js';
import recipeStyles from './Recipes.module.css';
import type { PhotoCardActionState, PhotoFeedbackBanner } from './useRecipePhotosManager.js';

interface RecipePhotoControlsProps {
  readonly photo: UiRecipePhoto;
  readonly index: number;
  readonly totalPhotos: number;
  readonly isCover: boolean;
  readonly isBusy: boolean;
  readonly photoAction: PhotoCardActionState;
  readonly onSetAction: (next: PhotoCardActionState) => void;
  readonly onSaveEdit: (event: React.FormEvent) => void;
  readonly onSetCover: (photo: UiRecipePhoto) => void;
  readonly onMovePhoto: (index: number, delta: -1 | 1) => void;
  readonly onConfirmDelete: (photoId: string) => void;
}

const RecipePhotoControls: React.FC<RecipePhotoControlsProps> = ({
  photo,
  index,
  totalPhotos,
  isCover,
  isBusy,
  photoAction,
  onSetAction,
  onSaveEdit,
  onSetCover,
  onMovePhoto,
  onConfirmDelete,
}) => {
  const isEditing = photoAction.kind === 'editing' && photoAction.photoId === photo.id;
  const isConfirmingDelete = photoAction.kind === 'confirm_delete' && photoAction.photoId === photo.id;

  if (isEditing) {
    return (
      <div className={cx(recipeStyles, 'recipe-photo-controls recipe-print-hide')}>
        <form className={cx(recipeStyles, 'recipe-photo-edit-form')} onSubmit={onSaveEdit}>
          <input
            type="text"
            aria-label="Photo caption"
            maxLength={240}
            value={photoAction.caption}
            placeholder="Caption (e.g., Front of handwritten card)"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) =>
              onSetAction({
                kind: 'editing',
                photoId: photo.id,
                caption: e.target.value,
                cardSide: photoAction.cardSide,
              })
            }
          />
          <Select
            aria-label="Card side"
            value={photoAction.cardSide}
            onChange={(e) =>
              onSetAction({
                kind: 'editing',
                photoId: photo.id,
                caption: photoAction.caption,
                cardSide: e.target.value as UiRecipeCardSide,
              })
            }
          >
            {UI_RECIPE_CARD_SIDES.map((side) => (
              <option key={side} value={side}>
                {UI_RECIPE_CARD_SIDE_LABELS[side]}
              </option>
            ))}
          </Select>
          <div className={cx(recipeStyles, 'recipe-photo-action-row')}>
            <button type="submit" disabled={isBusy} className={cx(recipeStyles, 'recipe-photo-mini-btn')}>
              Save
            </button>
            <button
              type="button"
              disabled={isBusy}
              className={cx(recipeStyles, 'recipe-photo-mini-btn')}
              onClick={() => onSetAction({ kind: 'idle' })}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (isConfirmingDelete) {
    return (
      <div className={cx(recipeStyles, 'recipe-photo-controls recipe-print-hide')}>
        <p className={cx(recipeStyles, 'recipe-editor-hint')}>
          {isCover && totalPhotos > 1
            ? 'Permanently delete cover photo? The next photo becomes cover.'
            : 'Permanently delete this image?'}
        </p>
        <div className={cx(recipeStyles, 'recipe-photo-action-row')}>
          <button
            type="button"
            disabled={isBusy}
            className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
            onClick={() => onConfirmDelete(photo.id)}
          >
            Delete Photo
          </button>
          <button
            type="button"
            disabled={isBusy}
            className={cx(recipeStyles, 'recipe-photo-mini-btn')}
            onClick={() => onSetAction({ kind: 'idle' })}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={cx(recipeStyles, 'recipe-photo-controls recipe-print-hide')}>
      <div className={cx(recipeStyles, 'recipe-photo-action-row')}>
        {!isCover && (
          <button
            type="button"
            disabled={isBusy}
            className={cx(recipeStyles, 'recipe-photo-mini-btn')}
            onClick={() => onSetCover(photo)}
          >
            Set Cover
          </button>
        )}
        {totalPhotos > 1 && (
          <>
            <button
              type="button"
              disabled={isBusy || index === 0}
              aria-label={`Move photo ${index + 1} earlier`}
              className={cx(recipeStyles, 'recipe-photo-mini-btn')}
              onClick={() => onMovePhoto(index, -1)}
            >
              ←
            </button>
            <button
              type="button"
              disabled={isBusy || index === totalPhotos - 1}
              aria-label={`Move photo ${index + 1} later`}
              className={cx(recipeStyles, 'recipe-photo-mini-btn')}
              onClick={() => onMovePhoto(index, 1)}
            >
              →
            </button>
          </>
        )}
        <button
          type="button"
          disabled={isBusy}
          className={cx(recipeStyles, 'recipe-photo-mini-btn')}
          onClick={() =>
            onSetAction({
              kind: 'editing',
              photoId: photo.id,
              caption: photo.caption,
              cardSide: photo.card_side,
            })
          }
        >
          Edit
        </button>
        <button
          type="button"
          disabled={isBusy}
          className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
          onClick={() => onSetAction({ kind: 'confirm_delete', photoId: photo.id })}
        >
          Delete
        </button>
      </div>
    </div>
  );
};

interface RecipePhotosSectionProps {
  readonly recipeTitle: string;
  readonly coverPhotoId: string | null;
  readonly photos: readonly UiRecipePhoto[];
  readonly canManagePhotos: boolean;
  readonly uploadCaption: string;
  readonly uploadCardSide: UiRecipeCardSide;
  readonly uploadSetCover: boolean;
  readonly uploading: boolean;
  readonly uploadProgress: string | null;
  readonly photoBusyId: string | null;
  readonly photoAction: PhotoCardActionState;
  readonly photoFeedback: PhotoFeedbackBanner | null;
  readonly maxPhotoMb: number;
  readonly maxPhotosPerRecipe: number;
  readonly remainingPhotoSlots: number;
  readonly onOpenLightbox: (index: number) => void;
  readonly onDismissFeedback: () => void;
  readonly onSetAction: (next: PhotoCardActionState) => void;
  readonly onSaveEdit: (event: React.FormEvent) => void;
  readonly onSetCover: (photo: UiRecipePhoto) => void;
  readonly onMovePhoto: (index: number, delta: -1 | 1) => void;
  readonly onConfirmDelete: (photoId: string) => void;
  readonly onChangeUploadCaption: (value: string) => void;
  readonly onChangeUploadCardSide: (value: UiRecipeCardSide) => void;
  readonly onChangeUploadSetCover: (value: boolean) => void;
  readonly onFilesAccepted: (files: readonly File[]) => void;
  readonly onFilesRejected: (errors: readonly string[]) => void;
}

export const RecipePhotosSection: React.FC<RecipePhotosSectionProps> = ({
  recipeTitle,
  coverPhotoId,
  photos,
  canManagePhotos,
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
  onOpenLightbox,
  onDismissFeedback,
  onSetAction,
  onSaveEdit,
  onSetCover,
  onMovePhoto,
  onConfirmDelete,
  onChangeUploadCaption,
  onChangeUploadCardSide,
  onChangeUploadSetCover,
  onFilesAccepted,
  onFilesRejected,
}) => {
  const captionInputId = useId();
  const cardSideSelectId = useId();
  const galleryId = useId();
  const uploadDisabled = uploading || remainingPhotoSlots === 0;

  return (
    <section aria-label="Recipe card photographs" className={cx(recipeStyles, 'recipe-photos-section')}>
      {photoFeedback && (
        <ArchivalToast
          tone={photoFeedback.tone}
          message={photoFeedback.message}
          onDismiss={onDismissFeedback}
        />
      )}

      {photos.length > 0 && (
        <div className={cx(recipeStyles, 'recipe-gallery')}>
          {photos.map((photo, index) => {
            const isCover = coverPhotoId === photo.id;
            const visibleCaption = photo.caption || UI_RECIPE_CARD_SIDE_LABELS[photo.card_side];
            const photoAlt = formatRecipePhotoAlt(recipeTitle, photo.card_side, visibleCaption);
            const captionId = `${galleryId}-caption-${photo.id}`;
            return (
              <figure key={photo.id} className={cx(recipeStyles, 'recipe-gallery-card')}>
                <button
                  type="button"
                  aria-labelledby={captionId}
                  className={cx(recipeStyles, 'recipe-gallery-btn')}
                  onClick={() => onOpenLightbox(index)}
                >
                  <ArchivalImage
                    src={photo.url}
                    alt={photoAlt}
                    loading="lazy"
                    frameStyle={{ width: '100%' }}
                    className={cx(recipeStyles, 'recipe-gallery-thumb')}
                    fallbackCaption={visibleCaption}
                  />
                </button>
                <figcaption id={captionId} className={cx(recipeStyles, 'recipe-gallery-caption')}>
                  <span className={cx(recipeStyles, 'recipe-gallery-badges')}>
                    <span className={cx(recipeStyles, 'recipe-photo-side-badge')}>
                      {UI_RECIPE_CARD_SIDE_LABELS[photo.card_side]}
                    </span>
                    {isCover && <span className={cx(recipeStyles, 'recipe-photo-cover-badge')}>Cover</span>}
                  </span>
                  <span>{visibleCaption}</span>
                </figcaption>

                {canManagePhotos && (
                  <RecipePhotoControls
                    photo={photo}
                    index={index}
                    totalPhotos={photos.length}
                    isCover={isCover}
                    isBusy={photoBusyId === photo.id}
                    photoAction={photoAction}
                    onSetAction={onSetAction}
                    onSaveEdit={onSaveEdit}
                    onSetCover={onSetCover}
                    onMovePhoto={onMovePhoto}
                    onConfirmDelete={onConfirmDelete}
                  />
                )}
              </figure>
            );
          })}
        </div>
      )}

      {canManagePhotos && (
        <div className={cx(recipeStyles, 'recipe-upload-panel recipe-print-hide')}>
          <div className={cx(recipeStyles, 'recipe-upload-fields')}>
            <div className={cx(recipeStyles, 'recipe-filter-field')}>
              <label htmlFor={captionInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
                Photo Caption (Optional)
              </label>
              <input
                id={captionInputId}
                type="text"
                maxLength={240}
                value={uploadCaption}
                placeholder="e.g., Front of handwritten card"
                className={cx(recipeStyles, 'recipe-filter-input')}
                disabled={uploadDisabled}
                onChange={(e) => onChangeUploadCaption(e.target.value)}
              />
            </div>

            <div className={cx(recipeStyles, 'recipe-filter-field')}>
              <label htmlFor={cardSideSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
                Card Side
              </label>
              <Select
                id={cardSideSelectId}
                value={uploadCardSide}
                disabled={uploadDisabled}
                onChange={(e) => onChangeUploadCardSide(e.target.value as UiRecipeCardSide)}
              >
                {UI_RECIPE_CARD_SIDES.map((side) => (
                  <option key={side} value={side}>
                    {UI_RECIPE_CARD_SIDE_LABELS[side]}
                  </option>
                ))}
              </Select>
            </div>

            <label className={cx(recipeStyles, 'recipe-upload-cover-check')}>
              <input
                type="checkbox"
                checked={photos.length === 0 ? true : uploadSetCover}
                disabled={uploadDisabled || photos.length === 0}
                onChange={(e) => onChangeUploadSetCover(e.target.checked)}
              />
              <span>
                {photos.length === 0 ? 'First uploaded photo becomes the cover photo' : 'Set as cover photo'}
              </span>
            </label>
          </div>

          <ArchivalFileDropzone
            label="Add recipe card photos"
            hint={
              remainingPhotoSlots === 0
                ? `Maximum of ${maxPhotosPerRecipe} photos reached for this recipe.`
                : `JPEG, PNG, or WebP up to ${maxPhotoMb}\u00A0MB each (${photos.length}/${maxPhotosPerRecipe} used). We strip camera EXIF and GPS metadata automatically.`
            }
            maxBytes={maxPhotoMb * 1024 * 1024}
            disabled={remainingPhotoSlots === 0}
            busy={uploading}
            progressLabel={uploadProgress}
            onFilesAccepted={onFilesAccepted}
            onFilesRejected={onFilesRejected}
          />
        </div>
      )}
    </section>
  );
};
