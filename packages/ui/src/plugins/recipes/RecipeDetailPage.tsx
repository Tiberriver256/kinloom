import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ArchivalLightbox } from '../../components/ArchivalLightbox.js';
import { ArchivalMarkdown } from '../../components/ArchivalMarkdown.js';
import { ArchivalEmptyState, ArchivalTagPill, ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useIndexedLightboxUrlSync } from '../../hooks/useIndexedLightboxUrlSync.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import { RecipeCommentsSection } from './RecipeCommentsSection.js';
import {
  RecipeDeleteConfirmModal,
  RecipeDetailHeader,
  RecipeIngredientsAndSteps,
} from './RecipeDetailSections.js';
import { RecipePhotosSection } from './RecipePhotosSection.js';
import { RecipeStarButton } from './RecipeStarButton.js';
import recipeStyles from './Recipes.module.css';
import { useRecipeDetail } from './useRecipeDetail.js';
import { useRecipePhotosManager } from './useRecipePhotosManager.js';

const RecipeDetailTopBar: React.FC<{
  readonly state: ReturnType<typeof useRecipeDetail>;
  readonly onPrint: () => void;
}> = ({ state, onPrint }) => (
  <div className={cx(recipeStyles, 'recipe-detail-topbar recipe-print-hide')}>
    <Link to={state.basePath} className={cx(recipeStyles, 'recipe-back-link')}>
      ← Back to Recipe Box
    </Link>
    {state.detail && (
      <div className={cx(recipeStyles, 'recipe-detail-actions')}>
        <RecipeStarButton
          recipeTitle={state.detail.recipe.title}
          starCount={state.detail.recipe.star_count}
          starred={state.detail.viewer_has_starred}
          canStar={state.canStarRecipe}
          pending={state.starPending}
          variant="detail"
          onToggle={() => {
            void state.handleToggleStar();
          }}
        />
        {state.canEditRecipe && (
          <Link
            to={`${state.basePath}/${encodeURIComponent(state.detail.recipe.slug)}/edit`}
            className={cx(recipeStyles, 'recipe-primary-btn')}
          >
            Edit Recipe
          </Link>
        )}
        {state.canDeleteRecipe && (
          <button
            type="button"
            className={cx(recipeStyles, 'recipe-action-btn recipe-action-btn-danger')}
            onClick={() => state.setConfirmDeleteOpen(true)}
          >
            Delete Recipe
          </button>
        )}
        <SharePageButton
          shareKind="recipe"
          pageTitle={state.detail.recipe.title}
          className={cx(recipeStyles, 'recipe-action-btn')}
        />
        <button type="button" className={cx(recipeStyles, 'recipe-action-btn')} onClick={onPrint}>
          Print Recipe Card
        </button>
      </div>
    )}
  </div>
);

const RecipeDetailArticle: React.FC<{
  readonly detail: UiRecipeDetailResponse;
  readonly state: ReturnType<typeof useRecipeDetail>;
  readonly photosMgr: ReturnType<typeof useRecipePhotosManager>;
  readonly onOpenLightbox: (index: number) => void;
}> = ({ detail, state, photosMgr, onOpenLightbox }) => {
  const showPhotos = detail.photos.length > 0 || state.canManagePhotos;
  const updatedByOther =
    detail.recipe.updated_by_name && detail.recipe.updated_by_name !== detail.recipe.created_by_name
      ? ` · Updated by ${detail.recipe.updated_by_name}`
      : '';

  return (
    <article className={cx(recipeStyles, 'recipe-detail-card')}>
      <RecipeDetailHeader
        recipe={detail.recipe}
        resolvedAncestor={state.resolvedAncestor}
        scaleFactor={state.scaleFactor}
      />

      {showPhotos && (
        <RecipePhotosSection
          recipeTitle={detail.recipe.title}
          coverPhotoId={detail.recipe.cover_photo_id}
          photos={detail.photos}
          canManagePhotos={state.canManagePhotos}
          uploadCaption={photosMgr.uploadCaption}
          uploadCardSide={photosMgr.uploadCardSide}
          uploadSetCover={photosMgr.uploadSetCover}
          uploading={photosMgr.uploading}
          uploadProgress={photosMgr.uploadProgress}
          photoBusyId={photosMgr.photoBusyId}
          photoAction={photosMgr.photoAction}
          photoFeedback={photosMgr.photoFeedback}
          maxPhotoMb={photosMgr.maxPhotoMb}
          maxPhotosPerRecipe={photosMgr.maxPhotosPerRecipe}
          remainingPhotoSlots={photosMgr.remainingPhotoSlots}
          onOpenLightbox={onOpenLightbox}
          onDismissFeedback={() => photosMgr.setPhotoFeedback(null)}
          onSetAction={photosMgr.setPhotoAction}
          onSaveEdit={(e) => {
            void photosMgr.handleSavePhotoEdit(e);
          }}
          onSetCover={(photo) => {
            void photosMgr.handleSetCover(photo);
          }}
          onMovePhoto={(index, delta) => {
            void photosMgr.handleMovePhoto(index, delta);
          }}
          onConfirmDelete={(photoId) => {
            void photosMgr.handleConfirmDeletePhoto(photoId);
          }}
          onChangeUploadCaption={photosMgr.setUploadCaption}
          onChangeUploadCardSide={photosMgr.setUploadCardSide}
          onChangeUploadSetCover={photosMgr.setUploadSetCover}
          onFilesAccepted={(accepted) => {
            void photosMgr.handleUploadFiles(accepted);
          }}
          onFilesRejected={(errors) =>
            photosMgr.setPhotoFeedback({ tone: 'error', message: errors.join(' ') })
          }
        />
      )}

      <RecipeIngredientsAndSteps
        recipe={detail.recipe}
        scaleFactor={state.scaleFactor}
        checkedIds={state.checkedIds}
        onSelectScale={state.setScaleFactor}
        onToggleIngredient={state.toggleIngredient}
      />

      {detail.recipe.story_md.trim().length > 0 && (
        <section aria-labelledby="recipe-story-heading" className={cx(recipeStyles, 'recipe-story-section')}>
          <h2 id="recipe-story-heading" className={cx(recipeStyles, 'recipe-section-heading')}>
            Family Story & Notes
          </h2>
          <div className={cx(recipeStyles, 'recipe-story-prose')}>
            <ArchivalMarkdown markdown={detail.recipe.story_md} />
          </div>
        </section>
      )}

      <footer className={cx(recipeStyles, 'recipe-detail-footer')}>
        <div className={cx(recipeStyles, 'recipe-card-tags recipe-print-hide')}>
          {detail.recipe.tags.map((t) => (
            <Link
              key={t}
              to={`${state.basePath}?tag=${encodeURIComponent(t)}`}
              style={{ textDecoration: 'none' }}
            >
              <ArchivalTagPill label={`#${t}`} />
            </Link>
          ))}
        </div>
        <span>
          Transcribed by {detail.recipe.created_by_name}
          {updatedByOther}
        </span>
      </footer>
    </article>
  );
};

export const RecipeDetailPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const { siteConfig } = useArchiveData();
  const resetLightboxRef = useRef<() => void>(() => {});
  const handleResetLightbox = useCallback((): void => {
    resetLightboxRef.current();
  }, []);

  const state = useRecipeDetail(slug, handleResetLightbox);
  const photosMgr = useRecipePhotosManager(state.client, state.detail, state.setDetail, handleResetLightbox);
  const lightbox = useIndexedLightboxUrlSync(slug, state.lightboxItems);
  useEffect(() => {
    resetLightboxRef.current = lightbox.resetLightbox;
  }, [lightbox.resetLightbox]);

  const activePhotoIndex = lightbox.activeIndex;
  const initialCallout = lightbox.initialCallout;
  const handleOpenOrChangeLightboxIndex = lightbox.setActiveIndexAndSync;
  const handleChangeLightboxCallout = lightbox.changeCallout;

  const recipePageTitle = state.detail?.recipe.title ?? (state.notFound ? 'Recipe Not Found' : undefined);
  useDocumentTitle(recipePageTitle, {
    siteTitle: siteConfig.site.title,
    enabled: !state.loading && Boolean(recipePageTitle),
  });

  const handlePrint = (): void => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  return (
    <div>
      <div className={cx(recipeStyles, 'recipe-print-hide')}>
        <ExplorerTopBar />
      </div>
      <ArchivalPageShell variant="standard">
        <RecipeDetailTopBar state={state} onPrint={handlePrint} />

        {state.starError && (
          <ArchivalToast tone="error" message={state.starError} onDismiss={() => state.setStarError(null)} />
        )}

        {state.error && (
          <ArchivalToast tone="error" message={state.error} onDismiss={() => state.setError(null)} />
        )}

        {state.loading && (
          <output aria-live="polite" className={cx(recipeStyles, 'recipe-banner-meta')}>
            Loading recipe card…
          </output>
        )}

        {!state.loading && state.notFound && (
          <ArchivalEmptyState
            title="Recipe not found"
            description="This recipe card does not exist or is no longer available in this archive."
            action={
              <Link to={state.basePath} className={cx(recipeStyles, 'recipe-back-link')}>
                Return to Family Recipe Box
              </Link>
            }
          />
        )}

        {!state.loading && state.detail && (
          <>
            <RecipeDetailArticle
              detail={state.detail}
              state={state}
              photosMgr={photosMgr}
              onOpenLightbox={handleOpenOrChangeLightboxIndex}
            />
            <RecipeCommentsSection
              recipeSlug={state.detail.recipe.slug}
              initialCommentCount={state.detail.recipe.comment_count}
              canComment={state.detail.permissions.can_comment}
              onCommentCountChange={state.handleCommentCountChange}
            />
          </>
        )}

        <ArchivalLightbox
          items={state.lightboxItems}
          activeIndex={activePhotoIndex}
          initialCallout={initialCallout}
          shareIsLiving={Boolean(state.detail?.recipe.attributed_person_id && !state.resolvedAncestor)}
          onClose={() => handleOpenOrChangeLightboxIndex(null)}
          onChangeIndex={handleOpenOrChangeLightboxIndex}
          onChangeCallout={handleChangeLightboxCallout}
        />

        <RecipeDeleteConfirmModal
          open={state.confirmDeleteOpen}
          recipeTitle={state.detail?.recipe.title ?? 'this recipe'}
          deleting={state.deletingRecipe}
          onConfirm={() => {
            void state.handleConfirmDeleteRecipe();
          }}
          onClose={() => {
            if (!state.deletingRecipe) {
              state.setConfirmDeleteOpen(false);
            }
          }}
        />
      </ArchivalPageShell>
      <div className={cx(recipeStyles, 'recipe-print-hide')}>
        <KinloomFooter />
      </div>
    </div>
  );
};
