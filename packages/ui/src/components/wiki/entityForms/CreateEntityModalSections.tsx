import type { EntityType, Person, Place } from '@kinloom/core';
import type React from 'react';
import { useId } from 'react';
import { handleTablistKeyDown } from '../../../hooks/keyboardNav.js';
import { cx } from '../../../lib/cx.js';
import { buildFieldAriaProps } from '../../../lib/formValidation.js';
import controlStyles from '../../../styles/Controls.module.css';
import { FieldError, RequiredMark } from '../../FormValidationPrimitives.js';
import { CitationBadge } from '../WikiBadges.js';
import wikiChromeStyles from '../WikiChrome.module.css';
import wikiFormStyles from '../WikiForms.module.css';
import wikiPanelStyles from '../WikiPanels.module.css';
import { LinkExistingRelativeFields, PersonCreateFields } from './createRegistry.js';
import type {
  CreateEntityDraft,
  EntityCreateFormEntry,
  RelativeCreateContext,
  RelativeModalTab,
} from './fieldTypes.js';
import { RELATIVE_RELATION_SPECS } from './fieldTypes.js';
import { PersonLivePreviewCard } from './PersonLivePreviewCard.js';

export interface CreateEntityModalHeaderProps {
  readonly title: string;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly onCloseAttempt: () => void;
}

export const CreateEntityModalHeader: React.FC<CreateEntityModalHeaderProps> = ({
  title,
  closeBtnRef,
  onCloseAttempt,
}) => (
  <div className={cx(wikiFormStyles, 'wiki-modal-header')}>
    <div>
      <h2>{title}</h2>
      <p className={cx(wikiFormStyles, 'wiki-drawer-subtitle')}>
        You can update details or undo this addition at any time.
      </p>
    </div>
    <button
      ref={closeBtnRef}
      type="button"
      className={cx(wikiFormStyles, 'wiki-btn-ghost')}
      onClick={onCloseAttempt}
    >
      Close
    </button>
  </div>
);

export interface CreateEntityTabBarProps {
  readonly isRelativeMode: boolean;
  readonly relativeTab: RelativeModalTab;
  readonly resolvedKind: EntityType;
  readonly registryOrder: readonly EntityType[];
  readonly registryEntries: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>;
  readonly onSelectRelativeTab: (tab: RelativeModalTab) => void;
  readonly onSelectKind: (kind: EntityType) => void;
}

export const CreateEntityTabBar: React.FC<CreateEntityTabBarProps> = ({
  isRelativeMode,
  relativeTab,
  resolvedKind,
  registryOrder,
  registryEntries,
  onSelectRelativeTab,
  onSelectKind,
}) => {
  if (isRelativeMode) {
    return (
      <div
        className={cx(controlStyles, 'filter-bar')}
        role="tablist"
        aria-label="How to add relative"
        onKeyDown={(event) => {
          handleTablistKeyDown(
            event,
            ['create_new', 'link_existing'] as const,
            relativeTab,
            onSelectRelativeTab
          );
        }}
      >
        {(
          [
            ['create_new', 'Create new person'],
            ['link_existing', 'Link existing person'],
          ] as const
        ).map(([tabId, label]) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            tabIndex={relativeTab === tabId ? 0 : -1}
            aria-selected={relativeTab === tabId}
            className={cx(controlStyles, `pill-btn ${relativeTab === tabId ? 'active' : ''}`)}
            onClick={() => {
              onSelectRelativeTab(tabId);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div
      className={cx(controlStyles, 'filter-bar')}
      role="tablist"
      aria-label="Record type to create"
      onKeyDown={(event) => {
        handleTablistKeyDown(event, registryOrder, resolvedKind, onSelectKind);
      }}
    >
      {registryOrder.map((id) => {
        const entry = registryEntries[id];
        if (!entry) {
          return null;
        }
        return (
          <button
            key={id}
            type="button"
            role="tab"
            tabIndex={resolvedKind === id ? 0 : -1}
            aria-selected={resolvedKind === id}
            className={cx(controlStyles, `pill-btn ${resolvedKind === id ? 'active' : ''}`)}
            onClick={() => {
              onSelectKind(id);
            }}
          >
            {entry.tabLabel}
          </button>
        );
      })}
    </div>
  );
};

export interface CreateEntityPrimaryFieldsProps {
  readonly isPersonMode: boolean;
  readonly isLinkingExisting: boolean;
  readonly personFullName: string;
  readonly selectedExistingCandidate: Person | undefined;
  readonly draft: CreateEntityDraft;
  readonly hasPrimarySource: boolean;
  readonly relativeContext: RelativeCreateContext | undefined;
  readonly relativeTab: RelativeModalTab;
  readonly activeCreateEntry: EntityCreateFormEntry;
  readonly people: readonly Person[];
  readonly places: readonly Place[];
  readonly filteredExistingCandidates: readonly Person[];
  readonly submitted: boolean;
  readonly error: string | null;
  readonly updateDraft: <K extends keyof CreateEntityDraft>(key: K, value: CreateEntityDraft[K]) => void;
}

export const CreateEntityPrimaryFields: React.FC<CreateEntityPrimaryFieldsProps> = ({
  isPersonMode,
  isLinkingExisting,
  personFullName,
  selectedExistingCandidate,
  draft,
  hasPrimarySource,
  relativeContext,
  relativeTab,
  activeCreateEntry,
  people,
  places,
  filteredExistingCandidates,
  submitted,
  error,
  updateDraft,
}) => {
  const ActiveFields = activeCreateEntry.Fields;
  const relativeSpec = relativeContext ? RELATIVE_RELATION_SPECS[relativeContext.relation] : null;
  const previewFullName = isLinkingExisting ? (selectedExistingCandidate?.full_name ?? '') : personFullName;
  const previewBirth = isLinkingExisting ? (selectedExistingCandidate?.birth_edtf ?? '') : draft.birthEdtf;
  const previewDeath = isLinkingExisting ? (selectedExistingCandidate?.death_edtf ?? '') : draft.deathEdtf;
  const previewLiving = isLinkingExisting ? Boolean(selectedExistingCandidate?.is_living) : draft.isLiving;

  return (
    <>
      {isPersonMode && (
        <PersonLivePreviewCard
          fullName={previewFullName}
          birthEdtf={previewBirth}
          deathEdtf={previewDeath}
          isLiving={previewLiving}
          hasPrimarySource={hasPrimarySource}
          relativeContext={relativeContext}
          existingRelativeName={isLinkingExisting ? selectedExistingCandidate?.full_name : undefined}
          isLinkMode={isLinkingExisting}
        />
      )}

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          {error}
        </div>
      )}

      {relativeContext && relativeSpec ? (
        relativeTab === 'create_new' ? (
          <PersonCreateFields
            draft={draft}
            updateDraft={updateDraft}
            people={people}
            places={places}
            showErrors={submitted}
          />
        ) : (
          <LinkExistingRelativeFields
            linkHint={relativeSpec.linkHint(relativeContext.anchorPersonName)}
            existingQuery={draft.existingQuery}
            existingPersonId={draft.existingPersonId}
            selectedPerson={selectedExistingCandidate}
            candidates={filteredExistingCandidates}
            showErrors={submitted}
            onQueryChange={(value) => updateDraft('existingQuery', value)}
            onPersonIdChange={(value) => updateDraft('existingPersonId', value)}
          />
        )
      ) : (
        <ActiveFields
          draft={draft}
          updateDraft={updateDraft}
          people={people}
          places={places}
          showErrors={submitted}
        />
      )}
    </>
  );
};

export interface CreateEntityCitationFieldsetProps {
  readonly hasPrimarySource: boolean;
  readonly submitting: boolean;
  readonly onChangeHasPrimarySource: (value: boolean) => void;
}

export const CreateEntityCitationFieldset: React.FC<CreateEntityCitationFieldsetProps> = ({
  hasPrimarySource,
  submitting,
  onChangeHasPrimarySource,
}) => {
  const citationGroupName = useId();
  return (
    <fieldset className={cx(wikiFormStyles, 'wiki-citation-fieldset')}>
      <legend className={cx(wikiFormStyles, 'wiki-field-label')}>Source Verification</legend>
      <div className={cx(wikiFormStyles, 'wiki-citation-options')}>
        <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
          <input
            type="radio"
            name={citationGroupName}
            checked={hasPrimarySource}
            disabled={submitting}
            onChange={() => {
              onChangeHasPrimarySource(true);
            }}
          />
          <CitationBadge hasPrimarySource />
          <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
            Backed by an original or derivative archival source
          </span>
        </label>
        <label className={cx(wikiFormStyles, 'wiki-radio-card')}>
          <input
            type="radio"
            name={citationGroupName}
            checked={!hasPrimarySource}
            disabled={submitting}
            onChange={() => {
              onChangeHasPrimarySource(false);
            }}
          />
          <CitationBadge hasPrimarySource={false} />
          <span className={cx(wikiFormStyles, 'wiki-radio-desc')}>
            Oral recollection or family note (labeled as Family memory until you cite an archival source)
          </span>
        </label>
      </div>
    </fieldset>
  );
};

export interface CreateEntitySummaryFieldProps {
  readonly summary: string;
  readonly autoDefaultSummary: string;
  readonly summarySuggestions: readonly string[];
  readonly showSummaryError: boolean;
  readonly onChangeSummary: (summary: string) => void;
  readonly onBlurSummary: () => void;
}

export const CreateEntitySummaryField: React.FC<CreateEntitySummaryFieldProps> = ({
  summary,
  autoDefaultSummary,
  summarySuggestions,
  showSummaryError,
  onChangeSummary,
  onBlurSummary,
}) => {
  const summaryInputId = useId();
  const summaryHintId = useId();
  const summaryErrorId = useId();
  const isSummaryRequired = !autoDefaultSummary;

  return (
    <div className={cx(wikiFormStyles, 'wiki-field')}>
      <label htmlFor={summaryInputId} className={cx(wikiFormStyles, 'wiki-field-label')}>
        {isSummaryRequired ? (
          <>
            Note about this addition <RequiredMark />
          </>
        ) : (
          'Note about this addition (optional)'
        )}
      </label>
      <span id={summaryHintId} className={cx(wikiFormStyles, 'wiki-field-helper')}>
        {autoDefaultSummary
          ? `Auto-filled on save as “${autoDefaultSummary}” if left blank.`
          : 'For example, from a family photo album or 1880 census.'}
      </span>
      <input
        id={summaryInputId}
        type="text"
        className={cx(wikiFormStyles, 'wiki-input')}
        {...(isSummaryRequired ? { required: true, minLength: 3 } : {})}
        enterKeyHint="done"
        {...buildFieldAriaProps({
          errorId: summaryErrorId,
          hasError: showSummaryError,
          describedBy: [summaryHintId],
        })}
        value={summary}
        onChange={(e) => {
          onChangeSummary(e.target.value);
        }}
        onBlur={onBlurSummary}
      />
      <FieldError
        as="span"
        id={summaryErrorId}
        message={
          showSummaryError
            ? 'Please write a short note (at least 3 characters) or pick a suggestion below.'
            : null
        }
        className={cx(wikiFormStyles, 'wiki-field-error')}
      />
      {summarySuggestions.length > 0 && (
        <div
          className={cx(wikiFormStyles, 'wiki-summary-chips')}
          role="group"
          aria-label="Suggested edit notes"
        >
          {summarySuggestions.map((chip) => {
            const selected = summary.trim() === chip;
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={selected}
                className={cx(wikiFormStyles, `wiki-summary-chip${selected ? ' is-selected' : ''}`)}
                onClick={() => {
                  onChangeSummary(chip);
                }}
              >
                {selected ? `✓ ${chip}` : chip}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export interface CreateEntityModalFooterProps {
  readonly confirmingDiscard: boolean;
  readonly readinessHint: string;
  readonly submitting: boolean;
  readonly submitLabel: string;
  readonly keepEditingBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly cancelBtnRef?: React.RefObject<HTMLButtonElement | null> | undefined;
  readonly onKeepEditing: () => void;
  readonly onDiscardAndClose: () => void;
  readonly onCancel: () => void;
}

export const CreateEntityModalFooter: React.FC<CreateEntityModalFooterProps> = ({
  confirmingDiscard,
  readinessHint,
  submitting,
  submitLabel,
  keepEditingBtnRef,
  cancelBtnRef,
  onKeepEditing,
  onDiscardAndClose,
  onCancel,
}) => {
  if (confirmingDiscard) {
    return (
      <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
        <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint is-warning')} role="alert">
          Unsaved entry — discard what you typed?
        </span>
        <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
          <button
            ref={keepEditingBtnRef}
            type="button"
            className={cx(wikiFormStyles, 'wiki-btn-ghost')}
            onClick={onKeepEditing}
          >
            Keep Editing
          </button>
          <button type="button" className={cx(wikiFormStyles, 'wiki-danger-btn')} onClick={onDiscardAndClose}>
            Discard &amp; Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
      <span
        role="status"
        aria-live="polite"
        className={cx(
          wikiFormStyles,
          `wiki-drawer-footer-hint${readinessHint.startsWith('✓') ? ' is-ready' : ''}`
        )}
      >
        {readinessHint}
      </span>
      <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
        <button
          ref={cancelBtnRef}
          type="button"
          className={cx(wikiFormStyles, 'wiki-btn-ghost')}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="submit" className={cx(wikiChromeStyles, 'wiki-btn-primary')} disabled={submitting}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
};
