import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import type {
  RecipesListQueryParams,
  UiCookbookExportFilters,
  UiCookbookExportFormat,
  UiCookbookExportScope,
  UiCookbookGroupBy,
} from '../../adapters/recipesClient.js';
import { triggerBlobDownload } from '../../browser/download.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type { UiRecipeSummary } from '../../lib/recipes/schemas.js';
import overlayStyles from '../../styles/Overlays.module.css';
import { CookbookFolioPreview } from './CookbookFolioPreview.js';
import recipeStyles from './Recipes.module.css';
import { useRecipesPlugin } from './RecipesContext.js';

export interface CookbookBuilderModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly familyName: string;
  readonly activeTab: 'all' | 'favorites';
  readonly hasActiveFilters: boolean;
  readonly currentFilters: UiCookbookExportFilters;
  readonly currentTotal: number;
  readonly sampleRecipes: readonly UiRecipeSummary[];
}

interface ScopeCounts {
  readonly all: number | null;
  readonly favorites: number | null;
  readonly filtered: number | null;
}

const FORMAT_CARDS: readonly {
  readonly id: UiCookbookExportFormat;
  readonly title: string;
  readonly detail: string;
  readonly ctaLabel: string;
}[] = [
  {
    id: 'pdf',
    title: 'Print-Ready PDF',
    detail: '6 × 9 in print layout with table of contents',
    ctaLabel: 'Generate Cookbook PDF',
  },
  {
    id: 'epub',
    title: 'E-Book (EPUB 3.0)',
    detail: 'Reflowable chapters for Kindle & Apple Books',
    ctaLabel: 'Generate Cookbook EPUB',
  },
  {
    id: 'json',
    title: 'Portable JSON',
    detail: 'Structured backup of ingredients & stories',
    ctaLabel: 'Generate Cookbook JSON',
  },
];

function buildDefaultCookbookTitle(familyName: string): string {
  const trimmed = familyName.trim();
  if (!trimmed) {
    return 'Family Cookbook';
  }
  return /\bfamily$/i.test(trimmed) ? `${trimmed} Cookbook` : `${trimmed} Family Cookbook`;
}

function resolveInitialScope(
  activeTab: 'all' | 'favorites',
  hasActiveFilters: boolean
): UiCookbookExportScope {
  if (activeTab === 'favorites') {
    return 'favorites';
  }
  return hasActiveFilters ? 'filtered' : 'all';
}

function buildFilteredCountQuery(filters: UiCookbookExportFilters): RecipesListQueryParams {
  return {
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.course ? { course: filters.course as RecipesListQueryParams['course'] } : {}),
    ...(filters.era ? { era: filters.era } : {}),
    ...(filters.tag ? { tag: filters.tag } : {}),
    ...(filters.attributed_person_id ? { attributed_person_id: filters.attributed_person_id } : {}),
    include_facets: false,
    limit: 1,
    offset: 0,
  };
}

function resolveActiveRecipeCount(
  scope: UiCookbookExportScope,
  counts: ScopeCounts,
  fallbackTotal: number
): number {
  if (scope === 'favorites') {
    return counts.favorites ?? 0;
  }
  if (scope === 'filtered') {
    return counts.filtered ?? fallbackTotal;
  }
  return counts.all ?? fallbackTotal;
}

interface CookbookBuilderFormProps {
  readonly titleId: string;
  readonly dedicationId: string;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly familyName: string;
  readonly scope: UiCookbookExportScope;
  readonly counts: ScopeCounts;
  readonly title: string;
  readonly dedication: string;
  readonly groupBy: UiCookbookGroupBy;
  readonly includePhotos: boolean;
  readonly includeStories: boolean;
  readonly format: UiCookbookExportFormat;
  readonly onScopeChange: (next: UiCookbookExportScope) => void;
  readonly onTitleChange: (next: string) => void;
  readonly onDedicationChange: (next: string) => void;
  readonly onGroupByChange: (next: UiCookbookGroupBy) => void;
  readonly onIncludePhotosChange: (next: boolean) => void;
  readonly onIncludeStoriesChange: (next: boolean) => void;
  readonly onFormatChange: (next: UiCookbookExportFormat) => void;
}

const CookbookBuilderForm: React.FC<CookbookBuilderFormProps> = ({
  titleId,
  dedicationId,
  titleInputRef,
  familyName,
  scope,
  counts,
  title,
  dedication,
  groupBy,
  includePhotos,
  includeStories,
  format,
  onScopeChange,
  onTitleChange,
  onDedicationChange,
  onGroupByChange,
  onIncludePhotosChange,
  onIncludeStoriesChange,
  onFormatChange,
}) => (
  <div className={cx(recipeStyles, 'cookbook-config-col')}>
    <fieldset className={cx(recipeStyles, 'cookbook-fieldset')}>
      <legend className={cx(recipeStyles, 'cookbook-legend')}>1. Recipe Scope</legend>
      <div className={cx(recipeStyles, 'cookbook-segmented')} role="radiogroup" aria-label="Recipe scope">
        {(
          [
            { id: 'all', label: 'All Recipes', count: counts.all },
            { id: 'favorites', label: 'My Favorites', count: counts.favorites },
            { id: 'filtered', label: 'Current Filters', count: counts.filtered },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={scope === opt.id}
            className={joinClasses(
              cx(recipeStyles, 'cookbook-segment-btn'),
              scope === opt.id ? cx(recipeStyles, 'cookbook-segment-btn-active') : ''
            )}
            onClick={() => onScopeChange(opt.id)}
          >
            <span>{opt.label}</span>
            <span className={cx(recipeStyles, 'cookbook-count-badge')}>
              {opt.count !== null ? opt.count : '…'}
            </span>
          </button>
        ))}
      </div>
    </fieldset>

    <div className={cx(recipeStyles, 'cookbook-field')}>
      <label htmlFor={titleId} className={cx(recipeStyles, 'cookbook-legend')}>
        2. Cookbook Title
      </label>
      <input
        ref={titleInputRef}
        id={titleId}
        type="text"
        maxLength={140}
        value={title}
        onChange={(e) => onTitleChange(e.target.value)}
        className={cx(recipeStyles, 'cookbook-input')}
        placeholder={buildDefaultCookbookTitle(familyName)}
      />
    </div>

    <div className={cx(recipeStyles, 'cookbook-field')}>
      <label htmlFor={dedicationId} className={cx(recipeStyles, 'cookbook-legend')}>
        Optional Dedication
      </label>
      <textarea
        id={dedicationId}
        rows={2}
        maxLength={800}
        value={dedication}
        onChange={(e) => onDedicationChange(e.target.value)}
        className={cx(recipeStyles, 'cookbook-textarea')}
        placeholder="For the kitchens and tables that brought our family together."
      />
    </div>

    <fieldset className={cx(recipeStyles, 'cookbook-fieldset')}>
      <legend className={cx(recipeStyles, 'cookbook-legend')}>3. Group Chapters By</legend>
      <div
        className={cx(recipeStyles, 'cookbook-segmented')}
        role="radiogroup"
        aria-label="Group chapters by"
      >
        {(
          [
            { id: 'course', label: 'Course' },
            { id: 'ancestor', label: 'Ancestor' },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={groupBy === opt.id}
            className={joinClasses(
              cx(recipeStyles, 'cookbook-segment-btn'),
              groupBy === opt.id ? cx(recipeStyles, 'cookbook-segment-btn-active') : ''
            )}
            onClick={() => onGroupByChange(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </fieldset>

    <fieldset className={cx(recipeStyles, 'cookbook-fieldset')}>
      <legend className={cx(recipeStyles, 'cookbook-legend')}>4. Content Options</legend>
      <label className={cx(recipeStyles, 'cookbook-checkbox-row')}>
        <input
          type="checkbox"
          checked={includePhotos}
          onChange={(e) => onIncludePhotosChange(e.target.checked)}
        />
        <span>Include recipe card photos</span>
      </label>
      <label className={cx(recipeStyles, 'cookbook-checkbox-row')}>
        <input
          type="checkbox"
          checked={includeStories}
          onChange={(e) => onIncludeStoriesChange(e.target.checked)}
        />
        <span>Include Family Story &amp; Notes</span>
      </label>
    </fieldset>

    <fieldset className={cx(recipeStyles, 'cookbook-fieldset')}>
      <legend className={cx(recipeStyles, 'cookbook-legend')}>5. Export Format</legend>
      <div className={cx(recipeStyles, 'cookbook-format-grid')} role="radiogroup" aria-label="Export format">
        {FORMAT_CARDS.map((card) => (
          <button
            key={card.id}
            type="button"
            role="radio"
            aria-checked={format === card.id}
            className={joinClasses(
              cx(recipeStyles, 'cookbook-format-card'),
              format === card.id ? cx(recipeStyles, 'cookbook-format-card-active') : ''
            )}
            onClick={() => onFormatChange(card.id)}
          >
            <span className={cx(recipeStyles, 'cookbook-format-title')}>{card.title}</span>
            <span className={cx(recipeStyles, 'cookbook-format-detail')}>{card.detail}</span>
          </button>
        ))}
      </div>
    </fieldset>

    <div className={cx(recipeStyles, 'cookbook-privacy-notice')}>
      <svg
        aria-hidden="true"
        focusable="false"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
      <span>
        Living family members are automatically redacted from ancestor attributions, stories, notes, comments,
        and dedications before export.
      </span>
    </div>
  </div>
);

interface CookbookBuilderFooterProps {
  readonly errorMessage: string | null;
  readonly statusMessage: string | null;
  readonly activeRecipeCount: number;
  readonly submitting: boolean;
  readonly exportSupported: boolean;
  readonly ctaLabel: string;
  readonly onClose: () => void;
  readonly onGenerate: () => void;
}

const CookbookBuilderFooter: React.FC<CookbookBuilderFooterProps> = ({
  errorMessage,
  statusMessage,
  activeRecipeCount,
  submitting,
  exportSupported,
  ctaLabel,
  onClose,
  onGenerate,
}) => (
  <footer className={cx(recipeStyles, 'cookbook-modal-footer')}>
    <output aria-live="polite" className={cx(recipeStyles, 'cookbook-footer-status')}>
      {errorMessage ? (
        <span className={cx(recipeStyles, 'cookbook-status-error')}>{errorMessage}</span>
      ) : statusMessage ? (
        <span className={cx(recipeStyles, 'cookbook-status-ok')}>{statusMessage}</span>
      ) : activeRecipeCount === 0 ? (
        <span>No recipes match this scope yet.</span>
      ) : (
        <span>
          Ready to build {activeRecipeCount} {activeRecipeCount === 1 ? 'recipe' : 'recipes'}.
        </span>
      )}
    </output>
    <div className={cx(recipeStyles, 'cookbook-footer-actions')}>
      <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        className={cx(recipeStyles, 'recipe-primary-btn')}
        disabled={submitting || !exportSupported || activeRecipeCount === 0}
        onClick={onGenerate}
      >
        {submitting ? 'Generating…' : ctaLabel}
      </button>
    </div>
  </footer>
);

export const CookbookBuilderModal: React.FC<CookbookBuilderModalProps> = ({
  open,
  onClose,
  familyName,
  activeTab,
  hasActiveFilters,
  currentFilters,
  currentTotal,
  sampleRecipes,
}) => {
  const { client } = useRecipesPlugin();
  const headingId = useId();
  const titleId = useId();
  const dedicationId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const [scope, setScope] = useState<UiCookbookExportScope>(() =>
    resolveInitialScope(activeTab, hasActiveFilters)
  );
  const [title, setTitle] = useState<string>(() => buildDefaultCookbookTitle(familyName));
  const [dedication, setDedication] = useState<string>('');
  const [groupBy, setGroupBy] = useState<UiCookbookGroupBy>('course');
  const [includePhotos, setIncludePhotos] = useState<boolean>(true);
  const [includeStories, setIncludeStories] = useState<boolean>(true);
  const [format, setFormat] = useState<UiCookbookExportFormat>('pdf');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [counts, setCounts] = useState<ScopeCounts>(() => ({
    all: activeTab === 'all' && !hasActiveFilters ? currentTotal : null,
    favorites: activeTab === 'favorites' && !hasActiveFilters ? currentTotal : null,
    filtered: hasActiveFilters ? currentTotal : null,
  }));

  const dialogRef = useDialogFocusTrap({
    open,
    onClose,
    initialFocusRef: titleInputRef,
  });

  const filterQuery = currentFilters.q ?? '';
  const filterCourse = currentFilters.course ?? '';
  const filterEra = currentFilters.era ?? '';
  const filterTag = currentFilters.tag ?? '';
  const filterAncestorId = currentFilters.attributed_person_id ?? '';

  useEffect(() => {
    if (!open) {
      return;
    }
    const knownAll = activeTab === 'all' && !hasActiveFilters ? currentTotal : null;
    const knownFavorites = activeTab === 'favorites' && !hasActiveFilters ? currentTotal : null;
    const knownFiltered = activeTab === 'all' && hasActiveFilters ? currentTotal : null;
    const controller = new AbortController();
    const loadCounts = async (): Promise<void> => {
      try {
        const [allRes, favRes, filteredRes] = await Promise.all([
          knownAll !== null
            ? Promise.resolve(null)
            : client.listRecipes(
                { include_facets: false, limit: 1, offset: 0 },
                { signal: controller.signal }
              ),
          knownFavorites !== null
            ? Promise.resolve(null)
            : client.listRecipes(
                { favorites: true, include_facets: false, limit: 1, offset: 0 },
                { signal: controller.signal }
              ),
          !hasActiveFilters || knownFiltered !== null
            ? Promise.resolve(null)
            : client.listRecipes(
                buildFilteredCountQuery({
                  ...(filterQuery ? { q: filterQuery } : {}),
                  ...(filterCourse ? { course: filterCourse } : {}),
                  ...(filterEra ? { era: filterEra } : {}),
                  ...(filterTag ? { tag: filterTag } : {}),
                  ...(filterAncestorId ? { attributed_person_id: filterAncestorId } : {}),
                }),
                { signal: controller.signal }
              ),
        ]);
        if (controller.signal.aborted) {
          return;
        }
        const resolvedAll = knownAll ?? allRes?.total ?? currentTotal;
        const resolvedFavorites = knownFavorites ?? favRes?.total ?? 0;
        const resolvedFiltered = hasActiveFilters
          ? (knownFiltered ?? filteredRes?.total ?? currentTotal)
          : resolvedAll;
        setCounts({
          all: resolvedAll,
          favorites: resolvedFavorites,
          filtered: resolvedFiltered,
        });
      } catch {
        // Keep initial counts if background count refresh fails.
      }
    };
    void loadCounts();
    return () => {
      controller.abort();
    };
  }, [
    activeTab,
    client,
    currentTotal,
    filterAncestorId,
    filterCourse,
    filterEra,
    filterQuery,
    filterTag,
    hasActiveFilters,
    open,
  ]);

  if (!open) {
    return null;
  }

  const activeRecipeCount = resolveActiveRecipeCount(scope, counts, currentTotal);
  const selectedFormatCard = FORMAT_CARDS.find((card) => card.id === format) ?? FORMAT_CARDS[0];
  const exportSupported = typeof client.exportCookbook === 'function';

  const handleGenerate = async (): Promise<void> => {
    if (!client.exportCookbook) {
      setErrorMessage('Cookbook export is not available in this archive mode.');
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await client.exportCookbook({
        scope,
        format,
        title: title.trim() || buildDefaultCookbookTitle(familyName),
        dedication: dedication.trim() || undefined,
        group_by: groupBy,
        include_photos: includePhotos,
        include_stories: includeStories,
        ...(scope === 'filtered' ? { filters: currentFilters } : {}),
      });
      triggerBlobDownload(result.blob, result.filename);
      const summaryParts: string[] = [
        result.recipeCount !== null
          ? `${result.recipeCount} ${result.recipeCount === 1 ? 'recipe' : 'recipes'}`
          : 'your cookbook',
      ];
      const embeddedPhotos = result.embeddedPhotosCount;
      const skippedPhotos = result.skippedPhotosCount;
      if (
        typeof embeddedPhotos === 'number' &&
        (embeddedPhotos > 0 || (includePhotos && format !== 'json'))
      ) {
        summaryParts.push(`${embeddedPhotos} ${embeddedPhotos === 1 ? 'photo' : 'photos'} embedded`);
      }
      if (typeof skippedPhotos === 'number' && skippedPhotos > 0) {
        summaryParts.push(`${skippedPhotos} ${skippedPhotos === 1 ? 'photo' : 'photos'} skipped`);
      }
      if (result.engine === 'pure-ts-folio') {
        summaryParts.push('Archival PDF');
      } else if (result.engine === 'typst') {
        summaryParts.push('Typst PDF');
      }
      setStatusMessage(`Downloaded ${result.filename} (${summaryParts.join(' · ')}).`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to generate cookbook right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      aria-labelledby={headingId}
      className={cx(overlayStyles, 'lightbox-backdrop')}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close cookbook builder"
        onClick={onClose}
      />

      <div className={cx(recipeStyles, 'cookbook-modal-card')}>
        <header className={cx(recipeStyles, 'cookbook-modal-header')}>
          <div>
            <h2 id={headingId} className={cx(recipeStyles, 'cookbook-modal-title')}>
              Build Family Cookbook
            </h2>
            <p className={cx(recipeStyles, 'cookbook-modal-subtitle')}>
              Gather heirloom recipes into a print-ready PDF, e-book, or portable backup.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(recipeStyles, 'cookbook-close-btn')}
            onClick={onClose}
          >
            Close
          </button>
        </header>

        <div className={cx(recipeStyles, 'cookbook-modal-body')}>
          <CookbookBuilderForm
            titleId={titleId}
            dedicationId={dedicationId}
            titleInputRef={titleInputRef}
            familyName={familyName}
            scope={scope}
            counts={counts}
            title={title}
            dedication={dedication}
            groupBy={groupBy}
            includePhotos={includePhotos}
            includeStories={includeStories}
            format={format}
            onScopeChange={setScope}
            onTitleChange={setTitle}
            onDedicationChange={setDedication}
            onGroupByChange={setGroupBy}
            onIncludePhotosChange={setIncludePhotos}
            onIncludeStoriesChange={setIncludeStories}
            onFormatChange={setFormat}
          />

          <CookbookFolioPreview
            title={title}
            dedication={dedication}
            familyName={familyName}
            groupBy={groupBy}
            format={format}
            recipeCount={activeRecipeCount}
            includePhotos={includePhotos}
            includeStories={includeStories}
            sampleRecipes={sampleRecipes}
          />
        </div>

        <CookbookBuilderFooter
          errorMessage={errorMessage}
          statusMessage={statusMessage}
          activeRecipeCount={activeRecipeCount}
          submitting={submitting}
          exportSupported={exportSupported}
          ctaLabel={selectedFormatCard?.ctaLabel ?? 'Generate Cookbook'}
          onClose={onClose}
          onGenerate={() => {
            void handleGenerate();
          }}
        />
      </div>
    </dialog>
  );
};
