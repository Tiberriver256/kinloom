import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArchivalMarkdown } from '../../components/ArchivalMarkdown.js';
import { ArchivalTabPanel, ArchivalTabs, ArchivalTagPill } from '../../components/ArchivalPrimitives.js';
import { Select } from '../../components/Select.js';
import { focusTargetElement } from '../../hooks/keyboardNav.js';
import { cx } from '../../lib/cx.js';
import { formatRecipeCourseLabel } from '../../lib/recipes/culinaryMath.js';
import {
  addDraftTag,
  type RecipeEditorDraft,
  type RecipeFieldErrors,
  removeDraftTag,
} from '../../lib/recipes/editorDraft.js';
import {
  UI_RECIPE_COURSES,
  type UiRecipeCourse,
  UiRecipeCourseSchema,
  type UiRecipeDetail,
} from '../../lib/recipes/schemas.js';
import { useKinloomPluginContext } from '../PluginContext.js';
import recipeStyles from './Recipes.module.css';

type DraftUpdater = (updater: (prev: RecipeEditorDraft) => RecipeEditorDraft) => void;

interface RecipeDetailsFieldsetProps {
  readonly mode: 'create' | 'edit';
  readonly draft: RecipeEditorDraft;
  readonly fieldErrors: Readonly<RecipeFieldErrors>;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly slugInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearFieldError: (key: string) => void;
  readonly onBlurValidate: (key: string, nextDraft?: RecipeEditorDraft) => void;
}

export const RecipeDetailsFieldset: React.FC<RecipeDetailsFieldsetProps> = ({
  mode,
  draft,
  fieldErrors,
  titleInputRef,
  slugInputRef,
  onUpdateDraft,
  onClearFieldError,
  onBlurValidate,
}) => {
  const titleInputId = useId();
  const slugInputId = useId();
  const courseSelectId = useId();
  const summaryInputId = useId();

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>Recipe Details</legend>

      <div className={cx(recipeStyles, 'recipe-editor-field')}>
        <label htmlFor={titleInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
          Title <span aria-hidden="true">*</span>
        </label>
        <input
          ref={titleInputRef}
          id={titleInputId}
          name="title"
          type="text"
          required
          minLength={2}
          maxLength={140}
          value={draft.title}
          aria-invalid={fieldErrors.title ? 'true' : 'false'}
          aria-describedby={fieldErrors.title ? `${titleInputId}-error` : undefined}
          placeholder="e.g., Oatmeal Honey Biscuits"
          className={cx(recipeStyles, 'recipe-filter-input')}
          onChange={(e) => {
            onUpdateDraft((prev) => ({ ...prev, title: e.target.value }));
            onClearFieldError('title');
          }}
          onBlur={() => {
            const trimmed = draft.title.trim();
            const next = trimmed !== draft.title ? { ...draft, title: trimmed } : draft;
            if (next !== draft) {
              onUpdateDraft((prev) => {
                const prevTrimmed = prev.title.trim();
                return prevTrimmed !== prev.title ? { ...prev, title: prevTrimmed } : prev;
              });
            }
            onBlurValidate('title', next);
          }}
        />
        {fieldErrors.title && (
          <p id={`${titleInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
            Error: {fieldErrors.title}
          </p>
        )}
      </div>

      <div className={cx(recipeStyles, 'recipe-editor-row-2')}>
        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={courseSelectId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Course
          </label>
          <Select
            id={courseSelectId}
            name="course"
            value={draft.course}
            onChange={(e) => {
              const parsed = UiRecipeCourseSchema.safeParse(e.target.value);
              if (parsed.success) {
                onUpdateDraft((prev) => ({ ...prev, course: parsed.data as UiRecipeCourse }));
              }
            }}
          >
            {UI_RECIPE_COURSES.map((c) => (
              <option key={c} value={c}>
                {formatRecipeCourseLabel(c)}
              </option>
            ))}
          </Select>
        </div>

        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={slugInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            URL Slug (Optional)
          </label>
          <span id={`${slugInputId}-hint`} className={cx(recipeStyles, 'recipe-editor-hint')}>
            {mode === 'edit'
              ? "Leave blank to keep the current URL. Changing this changes the recipe's link."
              : 'Leave blank to generate automatically from the title.'}
          </span>
          <input
            ref={slugInputRef}
            id={slugInputId}
            name="slug"
            type="text"
            maxLength={96}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={draft.slug}
            aria-invalid={fieldErrors.slug ? 'true' : 'false'}
            aria-describedby={
              fieldErrors.slug ? `${slugInputId}-hint ${slugInputId}-error` : `${slugInputId}-hint`
            }
            placeholder="oatmeal-honey-biscuits"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, slug: e.target.value }));
              onClearFieldError('slug');
            }}
            onBlur={() => {
              const trimmed = draft.slug.trim();
              const next = trimmed !== draft.slug ? { ...draft, slug: trimmed } : draft;
              if (next !== draft) {
                onUpdateDraft((prev) => {
                  const prevTrimmed = prev.slug.trim();
                  return prevTrimmed !== prev.slug ? { ...prev, slug: prevTrimmed } : prev;
                });
              }
              onBlurValidate('slug', next);
            }}
          />
          {fieldErrors.slug && (
            <p id={`${slugInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
              Error: {fieldErrors.slug}
            </p>
          )}
        </div>
      </div>

      <div className={cx(recipeStyles, 'recipe-editor-field')}>
        <label htmlFor={summaryInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
          Short Summary
        </label>
        <textarea
          id={summaryInputId}
          name="summary"
          rows={2}
          maxLength={400}
          value={draft.summary}
          aria-invalid={fieldErrors.summary ? 'true' : 'false'}
          aria-describedby={fieldErrors.summary ? `${summaryInputId}-error` : undefined}
          placeholder="One-line description displayed on catalog cards."
          className={cx(recipeStyles, 'recipe-editor-textarea')}
          onChange={(e) => {
            onUpdateDraft((prev) => ({ ...prev, summary: e.target.value }));
            onClearFieldError('summary');
          }}
          onBlur={() => onBlurValidate('summary')}
        />
        {fieldErrors.summary && (
          <p id={`${summaryInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
            Error: {fieldErrors.summary}
          </p>
        )}
      </div>
    </fieldset>
  );
};

interface RecipeTimingProvenanceFieldsetProps {
  readonly draft: RecipeEditorDraft;
  readonly initialRecipe: UiRecipeDetail | null;
  readonly fieldErrors: Readonly<RecipeFieldErrors>;
  readonly prepInputRef: React.RefObject<HTMLInputElement | null>;
  readonly cookInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearFieldError: (key: string) => void;
  readonly onBlurValidate: (key: string) => void;
}

export const RecipeTimingProvenanceFieldset: React.FC<RecipeTimingProvenanceFieldsetProps> = ({
  draft,
  initialRecipe,
  fieldErrors,
  prepInputRef,
  cookInputRef,
  onUpdateDraft,
  onClearFieldError,
  onBlurValidate,
}) => {
  const { getDeceasedPersonById, searchDeceasedPeople } = useKinloomPluginContext();
  const [ancestorQuery, setAncestorQuery] = useState<string>('');
  const clearAncestorBtnRef = useRef<HTMLButtonElement | null>(null);
  const ancestorSearchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAncestorFocusRef = useRef<'clear' | 'search' | null>(null);

  const prepInputId = useId();
  const cookInputId = useId();
  const servingsInputId = useId();
  const eraInputId = useId();
  const provenanceInputId = useId();
  const ancestorInputId = useId();

  const selectedAncestor = useMemo(() => {
    if (!draft.attributed_person_id) {
      return null;
    }
    const fromBundle = getDeceasedPersonById(draft.attributed_person_id);
    if (fromBundle) {
      return { id: fromBundle.id, full_name: fromBundle.full_name };
    }
    if (
      initialRecipe?.attributed_person &&
      initialRecipe.attributed_person.id === draft.attributed_person_id
    ) {
      return {
        id: initialRecipe.attributed_person.id,
        full_name: initialRecipe.attributed_person.full_name,
      };
    }
    return null;
  }, [draft.attributed_person_id, getDeceasedPersonById, initialRecipe]);

  const ancestorMatches = useMemo(
    () => searchDeceasedPeople(ancestorQuery, 12),
    [ancestorQuery, searchDeceasedPeople]
  );

  useEffect(() => {
    const target = pendingAncestorFocusRef.current;
    if (!target) {
      return;
    }
    if (target === 'clear' && selectedAncestor) {
      pendingAncestorFocusRef.current = null;
      focusTargetElement(clearAncestorBtnRef.current);
    } else if (target === 'search' && !selectedAncestor) {
      pendingAncestorFocusRef.current = null;
      focusTargetElement(ancestorSearchInputRef.current);
    }
  }, [selectedAncestor]);

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>Timing, Yield & Provenance</legend>

      <div className={cx(recipeStyles, 'recipe-editor-row-3')}>
        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={prepInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Prep Minutes
          </label>
          <input
            ref={prepInputRef}
            id={prepInputId}
            name="prep_minutes"
            type="text"
            inputMode="numeric"
            value={draft.prep_minutes}
            aria-invalid={fieldErrors.prep_minutes ? 'true' : 'false'}
            aria-describedby={fieldErrors.prep_minutes ? `${prepInputId}-error` : undefined}
            placeholder="15"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, prep_minutes: e.target.value }));
              onClearFieldError('prep_minutes');
            }}
            onBlur={() => onBlurValidate('prep_minutes')}
          />
          {fieldErrors.prep_minutes && (
            <p id={`${prepInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
              Error: {fieldErrors.prep_minutes}
            </p>
          )}
        </div>

        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={cookInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Cook Minutes
          </label>
          <input
            ref={cookInputRef}
            id={cookInputId}
            name="cook_minutes"
            type="text"
            inputMode="numeric"
            value={draft.cook_minutes}
            aria-invalid={fieldErrors.cook_minutes ? 'true' : 'false'}
            aria-describedby={fieldErrors.cook_minutes ? `${cookInputId}-error` : undefined}
            placeholder="25"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, cook_minutes: e.target.value }));
              onClearFieldError('cook_minutes');
            }}
            onBlur={() => onBlurValidate('cook_minutes')}
          />
          {fieldErrors.cook_minutes && (
            <p id={`${cookInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
              Error: {fieldErrors.cook_minutes}
            </p>
          )}
        </div>

        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={servingsInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Servings / Yield
          </label>
          <input
            id={servingsInputId}
            name="servings"
            type="text"
            maxLength={60}
            value={draft.servings}
            placeholder="12 biscuits"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, servings: e.target.value }));
              onClearFieldError('servings');
            }}
          />
        </div>
      </div>

      <div className={cx(recipeStyles, 'recipe-editor-row-2')}>
        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={eraInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Source Era
          </label>
          <input
            id={eraInputId}
            name="source_era"
            type="text"
            maxLength={60}
            value={draft.source_era}
            placeholder="e.g., about 1940s"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, source_era: e.target.value }));
              onClearFieldError('source_era');
            }}
          />
        </div>

        <div className={cx(recipeStyles, 'recipe-editor-field')}>
          <label htmlFor={provenanceInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Family Origin / Provenance Note
          </label>
          <input
            id={provenanceInputId}
            name="provenance_note"
            type="text"
            maxLength={400}
            value={draft.provenance_note}
            placeholder="e.g., Copied from the 1948 cedar recipe box"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              onUpdateDraft((prev) => ({ ...prev, provenance_note: e.target.value }));
              onClearFieldError('provenance_note');
            }}
          />
        </div>
      </div>

      <div className={cx(recipeStyles, 'recipe-editor-field')}>
        {selectedAncestor ? (
          <span id={`${ancestorInputId}-label`} className={cx(recipeStyles, 'recipe-filter-label')}>
            Attributed Ancestor (Deceased Only)
          </span>
        ) : (
          <label htmlFor={ancestorInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Attributed Ancestor (Deceased Only)
          </label>
        )}
        <span id={`${ancestorInputId}-hint`} className={cx(recipeStyles, 'recipe-editor-hint')}>
          We never show or link living relatives to protect archive privacy.
        </span>
        {selectedAncestor ? (
          <div
            role="group"
            aria-labelledby={`${ancestorInputId}-label`}
            aria-describedby={`${ancestorInputId}-hint`}
            className={cx(recipeStyles, 'recipe-ancestor-selected')}
          >
            <span className={cx(recipeStyles, 'recipe-ancestor-chip')}>{selectedAncestor.full_name}</span>
            <button
              ref={clearAncestorBtnRef}
              type="button"
              className={cx(recipeStyles, 'recipe-photo-mini-btn')}
              onClick={() => {
                pendingAncestorFocusRef.current = 'search';
                onUpdateDraft((prev) => ({ ...prev, attributed_person_id: null }));
                setAncestorQuery('');
              }}
            >
              Clear ancestor
            </button>
          </div>
        ) : (
          <>
            <input
              ref={ancestorSearchInputRef}
              id={ancestorInputId}
              type="search"
              value={ancestorQuery}
              aria-describedby={`${ancestorInputId}-hint`}
              placeholder="Search deceased ancestors by name…"
              className={cx(recipeStyles, 'recipe-filter-input')}
              onChange={(e) => setAncestorQuery(e.target.value)}
            />
            {ancestorMatches.length > 0 ? (
              <ul
                className={cx(recipeStyles, 'recipe-ancestor-results')}
                aria-label="Matching deceased ancestors"
              >
                {ancestorMatches.map((person) => (
                  <li key={person.id}>
                    <button
                      type="button"
                      className={cx(recipeStyles, 'recipe-ancestor-option')}
                      onClick={() => {
                        pendingAncestorFocusRef.current = 'clear';
                        onUpdateDraft((prev) => ({ ...prev, attributed_person_id: person.id }));
                        setAncestorQuery('');
                      }}
                    >
                      <span>{person.full_name}</span>
                      {(person.birth_edtf || person.death_edtf) && (
                        <span className={cx(recipeStyles, 'recipe-era-label')}>
                          {[person.birth_edtf, person.death_edtf].filter(Boolean).join('–')}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            ) : ancestorQuery.trim().length > 0 ? (
              <p className={cx(recipeStyles, 'recipe-editor-hint')}>No matching deceased ancestors found.</p>
            ) : null}
          </>
        )}
      </div>
    </fieldset>
  );
};

interface RecipeTagsFieldsetProps {
  readonly tags: readonly string[];
  readonly tagsError?: string;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearTagsError: () => void;
}

export const RecipeTagsFieldset: React.FC<RecipeTagsFieldsetProps> = ({
  tags,
  tagsError,
  onUpdateDraft,
  onClearTagsError,
}) => {
  const tagInputId = useId();
  const [tagInput, setTagInput] = useState<string>('');
  const [tagError, setTagError] = useState<string | null>(null);

  const handleAddTag = (): void => {
    const next = addDraftTag(tags, tagInput);
    if (next.error) {
      setTagError(next.error);
      return;
    }
    onUpdateDraft((prev) => ({ ...prev, tags: next.tags }));
    setTagInput('');
    setTagError(null);
    onClearTagsError();
  };

  const activeError = tagError ?? tagsError;

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>Tags</legend>
      <div className={cx(recipeStyles, 'recipe-tag-input-row')}>
        <div className={cx(recipeStyles, 'recipe-editor-field recipe-tag-input-grow')}>
          <label htmlFor={tagInputId} className={cx(recipeStyles, 'recipe-filter-label')}>
            Add Tag
          </label>
          <input
            id={tagInputId}
            type="text"
            maxLength={40}
            value={tagInput}
            aria-invalid={activeError ? 'true' : 'false'}
            aria-describedby={activeError ? `${tagInputId}-error` : undefined}
            placeholder="e.g., holiday, heirloom, winter"
            className={cx(recipeStyles, 'recipe-filter-input')}
            onChange={(e) => {
              setTagInput(e.target.value);
              setTagError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleAddTag();
              }
            }}
          />
        </div>
        <button type="button" className={cx(recipeStyles, 'recipe-clear-btn')} onClick={handleAddTag}>
          Add Tag
        </button>
      </div>
      {activeError && (
        <p id={`${tagInputId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
          Error: {activeError}
        </p>
      )}
      {tags.length > 0 && (
        <div className={cx(recipeStyles, 'recipe-card-tags')}>
          {tags.map((tag) => (
            <ArchivalTagPill
              key={tag}
              label={`#${tag}`}
              onRemove={() => onUpdateDraft((prev) => ({ ...prev, tags: removeDraftTag(prev.tags, tag) }))}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
};

interface RecipeStoryFieldsetProps {
  readonly storyMd: string;
  readonly storyError?: string;
  readonly onUpdateDraft: DraftUpdater;
  readonly onClearStoryError: () => void;
}

export const RecipeStoryFieldset: React.FC<RecipeStoryFieldsetProps> = ({
  storyMd,
  storyError,
  onUpdateDraft,
  onClearStoryError,
}) => {
  const storyTextareaId = useId();
  const storyTabsId = useId();
  const [storyTab, setStoryTab] = useState<'write' | 'preview'>('write');

  return (
    <fieldset className={cx(recipeStyles, 'recipe-editor-fieldset')}>
      <legend className={cx(recipeStyles, 'recipe-editor-legend')}>
        Family Story & Archival Notes (Markdown)
      </legend>

      <ArchivalTabs
        idPrefix={storyTabsId}
        ariaLabel="Family story editor mode"
        tabs={[
          { id: 'write', label: 'Write' },
          { id: 'preview', label: 'Preview' },
        ]}
        activeTabId={storyTab}
        onSelectTab={(id) => setStoryTab(id === 'preview' ? 'preview' : 'write')}
      />

      <ArchivalTabPanel
        idPrefix={storyTabsId}
        tabId="write"
        activeTabId={storyTab}
        className={cx(recipeStyles, 'recipe-editor-field')}
      >
        <label htmlFor={storyTextareaId} className={cx(recipeStyles, 'recipe-filter-label')}>
          Story Markdown
        </label>
        <span id={`${storyTextareaId}-hint`} className={cx(recipeStyles, 'recipe-editor-hint')}>
          Supports headings, bold, italics, lists, blockquotes, and safe links. We never execute raw HTML.
        </span>
        <textarea
          id={storyTextareaId}
          name="story_md"
          rows={6}
          maxLength={16000}
          value={storyMd}
          aria-invalid={storyError ? 'true' : 'false'}
          aria-describedby={
            storyError ? `${storyTextareaId}-hint ${storyTextareaId}-error` : `${storyTextareaId}-hint`
          }
          placeholder="Share who cooked this dish, when your family served it, or how you found the card…"
          className={cx(recipeStyles, 'recipe-editor-textarea')}
          onChange={(e) => {
            onUpdateDraft((prev) => ({ ...prev, story_md: e.target.value }));
            onClearStoryError();
          }}
        />
        {storyError && (
          <p id={`${storyTextareaId}-error`} className={cx(recipeStyles, 'recipe-field-error')}>
            Error: {storyError}
          </p>
        )}
      </ArchivalTabPanel>
      <ArchivalTabPanel
        idPrefix={storyTabsId}
        tabId="preview"
        activeTabId={storyTab}
        className={cx(recipeStyles, 'recipe-markdown-preview')}
      >
        {storyMd.trim().length > 0 ? (
          <ArchivalMarkdown markdown={storyMd} />
        ) : (
          <p className={cx(recipeStyles, 'recipe-editor-hint')}>
            Nothing written yet. Switch to Write to add family notes.
          </p>
        )}
      </ArchivalTabPanel>
    </fieldset>
  );
};
