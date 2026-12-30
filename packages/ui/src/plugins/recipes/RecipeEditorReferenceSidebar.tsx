import type React from 'react';
import { ArchivalModal } from '../../components/ArchivalPrimitives.js';
import { ArchivalImage } from '../../components/Atoms.js';
import { cx } from '../../lib/cx.js';
import { formatArchivalTimestamp } from '../../lib/formatTimestamp.js';
import type { UiRecipeVersionConflictDetails } from '../../lib/recipes/apiSchemas.js';
import { UI_RECIPE_CARD_SIDE_LABELS, type UiRecipePhoto } from '../../lib/recipes/schemas.js';
import { formatRecipePhotoAlt } from './culinaryFormat.js';
import recipeStyles from './Recipes.module.css';

interface PhotoReferenceCardProps {
  readonly photos: readonly UiRecipePhoto[];
  readonly activeIndex: number;
  readonly recipeTitle: string;
  readonly onSelectIndex: (idx: number) => void;
  readonly onOpenLightbox: (idx: number) => void;
}

const PhotoReferenceCard: React.FC<PhotoReferenceCardProps> = ({
  photos,
  activeIndex,
  recipeTitle,
  onSelectIndex,
  onOpenLightbox,
}) => {
  const activeRefPhoto = photos[activeIndex] ?? null;
  if (!activeRefPhoto) {
    return null;
  }
  const sideLabel = UI_RECIPE_CARD_SIDE_LABELS[activeRefPhoto.card_side];
  const visibleCaption = activeRefPhoto.caption || sideLabel;

  return (
    <div className={cx(recipeStyles, 'recipe-ref-card')}>
      <button
        type="button"
        className={cx(recipeStyles, 'recipe-ref-preview-btn')}
        onClick={() => onOpenLightbox(activeIndex)}
      >
        <ArchivalImage
          src={activeRefPhoto.url}
          alt={formatRecipePhotoAlt(recipeTitle || 'Family recipe', activeRefPhoto.card_side, visibleCaption)}
          loading="eager"
          frameStyle={{ width: '100%' }}
          className={cx(recipeStyles, 'recipe-ref-image')}
          fallbackCaption={visibleCaption}
        />
      </button>

      <div className={cx(recipeStyles, 'recipe-ref-meta')}>
        <span className={cx(recipeStyles, 'recipe-photo-side-badge')}>{sideLabel}</span>
        <span>{visibleCaption}</span>
      </div>

      {photos.length > 1 && (
        <div
          className={cx(recipeStyles, 'recipe-ref-switcher')}
          role="group"
          aria-label="Switch reference card photo"
        >
          {photos.map((photo, idx) => (
            <button
              key={photo.id}
              type="button"
              aria-pressed={idx === activeIndex}
              className={cx(
                recipeStyles,
                idx === activeIndex ? 'recipe-photo-mini-btn recipe-ref-tab-active' : 'recipe-photo-mini-btn'
              )}
              onClick={() => onSelectIndex(idx)}
            >
              {idx + 1}. {UI_RECIPE_CARD_SIDE_LABELS[photo.card_side]}
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={() => onOpenLightbox(activeIndex)}
      >
        Inspect full size (zoom & pan)
      </button>
    </div>
  );
};

export const RecipeEditorReferenceSidebar: React.FC<PhotoReferenceCardProps> = (props) => (
  <>
    <details className={cx(recipeStyles, 'recipe-ref-mobile-drawer')}>
      <summary className={cx(recipeStyles, 'recipe-ref-mobile-summary')}>
        Reference Card Photos ({props.photos.length}) — open to view while transcribing
      </summary>
      <div className={cx(recipeStyles, 'recipe-ref-mobile-body')}>
        <PhotoReferenceCard {...props} />
      </div>
    </details>

    <aside aria-label="Reference recipe card photographs" className={cx(recipeStyles, 'recipe-ref-sidebar')}>
      <h2 className={cx(recipeStyles, 'recipe-section-heading')}>Reference Card</h2>
      <p className={cx(recipeStyles, 'recipe-editor-hint')}>
        Transcribe directly beside the original scan. Select the image to zoom and pan.
      </p>
      <PhotoReferenceCard {...props} />
    </aside>
  </>
);

export const RecipeEditorConflictBanner: React.FC<{
  readonly conflict: UiRecipeVersionConflictDetails;
  readonly submitting?: boolean;
  readonly onReloadLatest: () => void;
  readonly onKeepDraft: () => void;
}> = ({ conflict, submitting = false, onReloadLatest, onKeepDraft }) => (
  <div role="alert" className={cx(recipeStyles, 'recipe-conflict-banner')}>
    <h2 className={cx(recipeStyles, 'recipe-conflict-title')}>
      Newer version saved by {conflict.server_updated_by_name}
    </h2>
    <p className={cx(recipeStyles, 'recipe-conflict-body')}>
      {conflict.server_updated_by_name} saved version {conflict.server_version} on{' '}
      {formatArchivalTimestamp(conflict.server_updated_at)}. Your unsaved edits remain in the form below.
    </p>
    <div className={cx(recipeStyles, 'recipe-conflict-actions')}>
      <button
        type="button"
        disabled={submitting}
        className={cx(recipeStyles, 'recipe-action-btn')}
        onClick={onReloadLatest}
      >
        Discard My Edits &amp; Reload v{conflict.server_version}
      </button>
      <button
        type="button"
        disabled={submitting}
        className={cx(recipeStyles, 'recipe-clear-btn')}
        onClick={onKeepDraft}
      >
        {submitting ? 'Saving…' : `Keep My Edits & Save Over v${conflict.server_version}`}
      </button>
    </div>
  </div>
);

export const RecipeEditorDiscardModal: React.FC<{
  readonly open: boolean;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
}> = ({ open, onDiscard, onClose }) => (
  <ArchivalModal open={open} title="Discard unsaved changes?" onClose={onClose}>
    <p className={cx(recipeStyles, 'recipe-detail-summary')}>
      You have unsaved edits to this recipe. Leaving now will discard them.
    </p>
    <div className={cx(recipeStyles, 'recipe-conflict-actions')}>
      <button
        type="button"
        className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
        onClick={onDiscard}
      >
        Discard Changes
      </button>
      <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onClose}>
        Keep Editing
      </button>
    </div>
  </ArchivalModal>
);
