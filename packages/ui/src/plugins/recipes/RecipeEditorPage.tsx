import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArchivalBanner, ArchivalPageShell } from '../../components/ArchivalLayout.js';
import { ArchivalEmptyState, ArchivalModal, ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { cx } from '../../lib/cx.js';
import type { UiRecipeDetailResponse } from '../../lib/recipes/apiSchemas.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import { RecipeEditorForm } from './RecipeEditorForm.js';
import recipeStyles from './Recipes.module.css';
import { type RecipesPluginRuntimeValue, useRecipesPlugin } from './RecipesContext.js';

export interface RecipeEditorPageProps {
  readonly mode: 'create' | 'edit';
}

type RecipesClient = RecipesPluginRuntimeValue['client'];

function resolveEditorCopy(mode: 'create' | 'edit', detail: UiRecipeDetailResponse | null, basePath: string) {
  const isEditWithDetail = mode === 'edit' && detail !== null;
  return {
    returnPath: isEditWithDetail ? `${basePath}/${encodeURIComponent(detail.recipe.slug)}` : basePath,
    backLabel: isEditWithDetail ? '← Back to Recipe Card' : '← Back to Recipe Box',
    bannerTitle:
      mode === 'create' ? 'Add Family Recipe' : detail ? `Edit ${detail.recipe.title}` : 'Edit Family Recipe',
    bannerDescription:
      mode === 'create'
        ? 'Record ingredients, preparation steps, provenance notes, and the family story behind an heirloom dish.'
        : detail && detail.photos.length > 0
          ? 'Update the structured transcription while comparing against uploaded recipe card scans.'
          : 'Update ingredients, preparation steps, provenance notes, and the family story.',
  };
}

function useRecipeEditorDetail(client: RecipesClient, mode: 'create' | 'edit', slug: string | undefined) {
  const [detail, setDetail] = useState<UiRecipeDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(mode === 'edit');
  const [notFound, setNotFound] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode === 'create') {
      setLoading(false);
      setNotFound(false);
      setDetail(null);
      return undefined;
    }
    if (!slug) {
      setNotFound(true);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);

    void client
      .getRecipe(slug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        setNotFound(res === null);
        setDetail(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load this recipe for editing.');
        setLoading(false);
      });

    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, mode, slug]);

  return { detail, loading, notFound, error, clearError: () => setError(null) };
}

const RecipeEditorCreateBody: React.FC<{
  readonly canCreate: boolean;
  readonly headingId: string;
  readonly basePath: string;
  readonly client: RecipesClient;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onSaved: (slug: string) => void;
  readonly onCancel: (targetPath: string) => void;
}> = ({ canCreate, headingId, basePath, client, onDirtyChange, onSaved, onCancel }) => {
  if (!canCreate || !client.createRecipe) {
    return (
      <ArchivalEmptyState
        title="Editor sign-in required"
        description="Only authorized family archive members (editors or administrators, depending on archive settings) can add new recipes."
        action={
          <Link to={basePath} className={cx(recipeStyles, 'recipe-back-link')}>
            Return to Family Recipe Box
          </Link>
        }
      />
    );
  }
  return (
    <RecipeEditorForm
      mode="create"
      headingId={headingId}
      onDirtyChange={onDirtyChange}
      onSubmitCreate={async (payload) => {
        const res = await client.createRecipe?.(payload);
        if (!res) {
          throw new Error('Recipe creation is unavailable.');
        }
        return res.recipe;
      }}
      onSaved={(created) => onSaved(created.slug)}
      onCancel={() => onCancel(basePath)}
    />
  );
};

const RecipeEditorEditBody: React.FC<{
  readonly notFound: boolean;
  readonly detail: UiRecipeDetailResponse | null;
  readonly canEdit: boolean;
  readonly headingId: string;
  readonly basePath: string;
  readonly returnPath: string;
  readonly client: RecipesClient;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onSaved: (slug: string) => void;
  readonly onCancel: (targetPath: string) => void;
}> = ({
  notFound,
  detail,
  canEdit,
  headingId,
  basePath,
  returnPath,
  client,
  onDirtyChange,
  onSaved,
  onCancel,
}) => {
  if (notFound) {
    return (
      <ArchivalEmptyState
        title="Recipe not found"
        description="We could not find this recipe card in the archive."
        action={
          <Link to={basePath} className={cx(recipeStyles, 'recipe-back-link')}>
            Return to Family Recipe Box
          </Link>
        }
      />
    );
  }
  if (!detail) {
    return null;
  }
  if (!canEdit || !client.updateRecipe) {
    return (
      <ArchivalEmptyState
        title="Editing is not permitted for your account"
        description="Only authorized family archive editors or administrators (depending on archive settings) can edit this recipe."
        action={
          <Link to={returnPath} className={cx(recipeStyles, 'recipe-back-link')}>
            Return to Recipe Card
          </Link>
        }
      />
    );
  }
  return (
    <RecipeEditorForm
      mode="edit"
      headingId={headingId}
      initialRecipe={detail.recipe}
      photos={detail.photos}
      onDirtyChange={onDirtyChange}
      onSubmitUpdate={async (payload) => {
        const res = await client.updateRecipe?.(detail.recipe.slug, payload);
        if (!res) {
          throw new Error('Recipe editing is unavailable.');
        }
        return res.recipe;
      }}
      onSaved={(updated) => onSaved(updated.slug)}
      onCancel={() => onCancel(returnPath)}
    />
  );
};

const RecipeEditorPageInner: React.FC<{
  readonly mode: 'create' | 'edit';
  readonly slug: string | undefined;
}> = ({ mode, slug }) => {
  const navigate = useNavigate();
  const headingId = useId();
  const { client, basePath } = useRecipesPlugin();
  const { session, capabilities } = useKinloomPluginContext();
  const archiveData = useOptionalArchiveData();

  const { detail, loading, notFound, error, clearError } = useRecipeEditorDetail(client, mode, slug);
  const editorDirtyRef = useRef<boolean>(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState<boolean>(false);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    editorDirtyRef.current = dirty;
  }, []);

  const isSignedInMember = Boolean(
    (session?.principal_kind === 'user' && session.authenticated) || capabilities.canEdit
  );
  const canCreate = mode === 'create' && Boolean(client.createRecipe) && isSignedInMember;
  const canEdit = mode === 'edit' && Boolean(client.updateRecipe) && Boolean(detail?.permissions.can_edit);
  const copy = resolveEditorCopy(mode, detail, basePath);

  useDocumentTitle(copy.bannerTitle, {
    siteTitle: archiveData?.siteConfig.site.title,
    enabled: mode === 'create' || !loading,
  });

  const handleSaved = (savedSlug: string): void => {
    editorDirtyRef.current = false;
    void navigate(`${basePath}/${encodeURIComponent(savedSlug)}`);
  };

  const handleCancel = (targetPath: string): void => {
    editorDirtyRef.current = false;
    void navigate(targetPath);
  };

  return (
    <div>
      <ExplorerTopBar />
      <ArchivalPageShell variant="wide" className={cx(recipeStyles, 'recipe-editor-shell')}>
        <div className={cx(recipeStyles, 'recipe-detail-topbar')}>
          <Link
            to={copy.returnPath}
            className={cx(recipeStyles, 'recipe-back-link')}
            onClick={(event) => {
              if (editorDirtyRef.current) {
                event.preventDefault();
                setConfirmLeaveOpen(true);
              }
            }}
          >
            {copy.backLabel}
          </Link>
        </div>

        <ArchivalBanner className={cx(recipeStyles, 'recipe-editor-banner')}>
          <div>
            <h1 id={headingId}>{copy.bannerTitle}</h1>
            <p>{copy.bannerDescription}</p>
          </div>
        </ArchivalBanner>

        {error && <ArchivalToast tone="error" message={error} onDismiss={clearError} />}

        {loading ? (
          <output aria-live="polite" className={cx(recipeStyles, 'recipe-banner-meta')}>
            Loading recipe editor…
          </output>
        ) : mode === 'create' ? (
          <RecipeEditorCreateBody
            canCreate={canCreate}
            headingId={headingId}
            basePath={basePath}
            client={client}
            onDirtyChange={handleDirtyChange}
            onSaved={handleSaved}
            onCancel={handleCancel}
          />
        ) : (
          <RecipeEditorEditBody
            notFound={notFound}
            detail={detail}
            canEdit={canEdit}
            headingId={headingId}
            basePath={basePath}
            returnPath={copy.returnPath}
            client={client}
            onDirtyChange={handleDirtyChange}
            onSaved={handleSaved}
            onCancel={handleCancel}
          />
        )}

        <ArchivalModal
          open={confirmLeaveOpen}
          title="Discard unsaved changes?"
          onClose={() => setConfirmLeaveOpen(false)}
        >
          <p className={cx(recipeStyles, 'recipe-detail-summary')}>
            You have unsaved edits to this recipe. Leaving now will discard them.
          </p>
          <div className={cx(recipeStyles, 'recipe-conflict-actions')}>
            <button
              type="button"
              className={cx(recipeStyles, 'recipe-photo-mini-btn recipe-photo-mini-btn-danger')}
              onClick={() => {
                setConfirmLeaveOpen(false);
                handleCancel(copy.returnPath);
              }}
            >
              Discard Changes
            </button>
            <button
              type="button"
              className={cx(recipeStyles, 'recipe-clear-btn')}
              onClick={() => setConfirmLeaveOpen(false)}
            >
              Keep Editing
            </button>
          </div>
        </ArchivalModal>
      </ArchivalPageShell>
      <KinloomFooter />
    </div>
  );
};

export const RecipeEditorPage: React.FC<RecipeEditorPageProps> = ({ mode }) => {
  const { slug } = useParams<{ slug: string }>();
  return <RecipeEditorPageInner key={`${mode}:${slug ?? ''}`} mode={mode} slug={slug} />;
};

export const RecipeCreatePage: React.FC = () => <RecipeEditorPage mode="create" />;
export const RecipeEditPage: React.FC = () => <RecipeEditorPage mode="edit" />;
