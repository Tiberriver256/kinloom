import type { Person, Place } from '@kinloom/core';
import type React from 'react';
import { memo, useId } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice, PersonPortrait } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import { DirectoryJumpStrip } from '../../components/atoms/DirectoryJumpStrip.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  DirectorySection,
  PeopleDirectoryModel,
  PeopleDirectoryView,
} from '../../lib/peopleDirectoryModel.js';
import {
  buildDirectoryJumpTargetId,
  computeVisibleSectionPeople,
  formatLivingLifespan,
  formatPersonDirectoryLifespan,
} from '../../lib/peopleDirectoryModel.js';
import { formatEventCount, formatPhotoDocumentCount } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import indexStyles from '../IndexPage.module.css';

interface DirectoryPersonCardProps {
  readonly person: Person;
  readonly primaryPlaceFullName: string | null;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
  readonly eagerPortrait: boolean;
  readonly storyHook: string | null;
}

const DirectoryPersonCard = memo<DirectoryPersonCardProps>(function DirectoryPersonCard({
  person,
  primaryPlaceFullName,
  thumbUrl,
  baseUrl,
  eagerPortrait,
  storyHook,
}) {
  const mediaCount = person.media_count || 0;
  const showMilestones = person.event_count > 0;

  return (
    <Link to={`/person/${person.slug}`} className={cx(indexStyles, 'person-card')}>
      <PersonPortrait
        name={person.full_name}
        src={thumbUrl}
        baseUrl={baseUrl}
        variant="print"
        size="card"
        loading={eagerPortrait ? 'eager' : 'lazy'}
        className={cx(indexStyles, 'person-card-portrait')}
      />
      <div className={cx(indexStyles, 'person-card-body')}>
        <h3>{person.full_name}</h3>
        <div className={cx(indexStyles, 'person-card-meta')}>
          <span className={cx(indexStyles, 'person-card-lifespan')}>
            {formatPersonDirectoryLifespan(person)}
          </span>
          {primaryPlaceFullName && (
            <>
              {' '}
              <span className={cx(indexStyles, 'person-card-meta-sep')} aria-hidden="true">
                ·
              </span>{' '}
              <span className={cx(indexStyles, 'person-card-place')}>{primaryPlaceFullName}</span>
            </>
          )}
        </div>
        {storyHook && <p className={cx(indexStyles, 'person-card-hook')}>{storyHook}</p>}
        {(showMilestones || mediaCount > 0) && (
          <div className={cx(indexStyles, 'person-card-stats')}>
            {showMilestones && (
              <span className={cx(indexStyles, 'person-card-milestones')}>
                {formatEventCount(person.event_count)}
              </span>
            )}
            {mediaCount > 0 && (
              <span className={cx(atomStyles, 'person-card-media-badge')}>
                {formatPhotoDocumentCount(mediaCount)}
              </span>
            )}
          </div>
        )}
      </div>
    </Link>
  );
});

interface LivingRelativeRowProps {
  readonly person: Person;
  readonly primaryPlaceFullName: string | null;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
}

const LivingRelativeRow = memo<LivingRelativeRowProps>(function LivingRelativeRow({
  person,
  primaryPlaceFullName,
  thumbUrl,
  baseUrl,
}) {
  const mediaCount = person.media_count || 0;

  return (
    <li className={cx(indexStyles, 'living-row-item')}>
      <Link to={`/person/${person.slug}`} className={cx(indexStyles, 'living-row-link')}>
        <PersonPortrait
          name={person.full_name}
          src={thumbUrl}
          baseUrl={baseUrl}
          variant="circle"
          size="sm"
          loading="lazy"
        />
        <span className={cx(indexStyles, 'living-row-main')}>
          <span className={cx(indexStyles, 'living-row-name')}>{person.full_name}</span>
          <span className={cx(indexStyles, 'living-row-meta')}>
            <span>{formatLivingLifespan(person)}</span>
            {primaryPlaceFullName && (
              <span className={cx(indexStyles, 'living-row-place')}>{primaryPlaceFullName}</span>
            )}
            {person.event_count > 0 && (
              <span className={cx(indexStyles, 'living-row-milestones')}>
                {formatEventCount(person.event_count)}
              </span>
            )}
            {mediaCount > 0 && (
              <span className={cx(atomStyles, 'person-card-media-badge')}>
                {formatPhotoDocumentCount(mediaCount)}
              </span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
});

interface LivingRelativesSectionProps {
  readonly people: readonly Person[];
  readonly autoCollapse: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly virtualize: boolean;
}

const LivingRelativesSection: React.FC<LivingRelativesSectionProps> = ({
  people,
  autoCollapse,
  expanded,
  onToggleExpanded,
  placesById,
  personThumbMap,
  baseUrl,
  virtualize,
}) => {
  const listId = useId();
  const isCollapsed = autoCollapse && !expanded;

  return (
    <section
      id={buildDirectoryJumpTargetId('living')}
      aria-label="Living relatives"
      className={cx(
        indexStyles,
        virtualize
          ? 'index-directory-section index-living-section is-virtualized'
          : 'index-directory-section index-living-section'
      )}
      style={virtualize ? { containIntrinsicSize: `auto ${Math.max(240, people.length * 64)}px` } : undefined}
    >
      <div className={cx(indexStyles, 'index-section-header')}>
        <h2
          className={joinClasses(
            cx(controlStyles, 'section-heading'),
            cx(indexStyles, 'index-section-heading')
          )}
        >
          <span className={cx(indexStyles, 'index-section-heading-title')}>
            <span>Living relatives</span>
            <span className={cx(indexStyles, 'section-heading-count')}>({people.length})</span>
          </span>
        </h2>
      </div>
      {autoCollapse && (
        <div className={cx(indexStyles, 'living-collapse-bar')}>
          <button
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(indexStyles, 'living-toggle-btn'))}
            aria-expanded={!isCollapsed}
            aria-controls={listId}
            onClick={onToggleExpanded}
          >
            {isCollapsed ? `Show ${people.length} living relatives` : 'Hide living relatives'}
          </button>
        </div>
      )}
      {!isCollapsed && (
        <ul id={listId} className={cx(indexStyles, 'living-row-list')}>
          {people.map((person) => {
            const primaryPlaceFullName = person.primary_place_id
              ? (placesById.get(person.primary_place_id)?.full_name ?? null)
              : null;
            const thumbUrl = personThumbMap.get(person.id) || person.portrait_url;
            return (
              <LivingRelativeRow
                key={person.id}
                person={person}
                primaryPlaceFullName={primaryPlaceFullName}
                thumbUrl={thumbUrl}
                baseUrl={baseUrl}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
};

interface EmptyArchiveNoticeProps {
  readonly canEdit: boolean;
  readonly canManageSite: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly onAddPerson: () => void;
}

const EmptyArchiveNotice: React.FC<EmptyArchiveNoticeProps> = ({
  canEdit,
  canManageSite,
  onboarding,
  onAddPerson,
}) => {
  const pillActionClass = joinClasses(
    cx(controlStyles, 'pill-btn'),
    cx(indexStyles, 'index-empty-action-btn')
  );
  const guideButton = onboarding ? (
    <button
      type="button"
      className={pillActionClass}
      onClick={() => {
        onboarding.openGuide('core-navigation-search');
      }}
    >
      Open Archive Guide
    </button>
  ) : undefined;

  const primaryAction = canEdit ? (
    <button
      type="button"
      className={joinClasses(
        cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm'),
        cx(indexStyles, 'index-empty-action-btn')
      )}
      onClick={onAddPerson}
    >
      + Add first person
    </button>
  ) : (
    guideButton
  );

  const secondaryAction = canManageSite ? (
    <Link to="/admin" className={pillActionClass}>
      Open archive settings
    </Link>
  ) : canEdit ? (
    guideButton
  ) : undefined;

  return (
    <EmptyStateNotice
      eyebrow={canEdit ? 'Archive Setup' : 'Family Archive'}
      title={canEdit ? 'Start your family archive' : 'This archive is in preparation'}
      body="This archive has no people yet. Each person profile brings together biographies, places, original source citations, and archival scans."
      action={primaryAction}
      secondaryAction={secondaryAction}
    />
  );
};

function buildFilteredEmptyBody(hasActiveQuery: boolean, onlyWithPhotos: boolean, query: string): string {
  if (hasActiveQuery && onlyWithPhotos) {
    return `No relatives with photos matched \u201C${query.trim()}\u201D.`;
  }
  if (hasActiveQuery) {
    return `No relatives matched \u201C${query.trim()}\u201D.`;
  }
  if (onlyWithPhotos) {
    return 'No relatives in this selection have attached photos yet.';
  }
  return 'Try clearing the active branch filter to view all relatives.';
}

interface IndexDirectorySectionBlockProps {
  readonly section: DirectorySection;
  readonly index: number;
  readonly isExpanded: boolean;
  readonly hasActiveQuery: boolean;
  readonly shouldVirtualizeSections: boolean;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly storyHooks: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onExpandSection: (sectionId: string) => void;
}

const IndexDirectorySectionBlock: React.FC<IndexDirectorySectionBlockProps> = ({
  section,
  index,
  isExpanded,
  hasActiveQuery,
  shouldVirtualizeSections,
  placesById,
  personThumbMap,
  storyHooks,
  baseUrl,
  onExpandSection,
}) => {
  const { visible, hiddenCount } = computeVisibleSectionPeople({
    people: section.people,
    isExpanded,
    hasActiveQuery,
  });
  const isFirst = index === 0;
  const virtualStyle =
    shouldVirtualizeSections && index > 0
      ? { containIntrinsicSize: `auto ${Math.max(240, visible.length * 165)}px` }
      : undefined;

  return (
    <section
      id={buildDirectoryJumpTargetId(section.id)}
      aria-label={section.heading}
      className={cx(
        indexStyles,
        shouldVirtualizeSections ? 'index-directory-section is-virtualized' : 'index-directory-section'
      )}
      style={virtualStyle}
    >
      <div className={cx(indexStyles, `index-section-header${isFirst ? ' is-first' : ''}`)}>
        <h2
          className={joinClasses(
            cx(controlStyles, 'section-heading'),
            cx(indexStyles, 'index-section-heading'),
            isFirst ? 'is-first' : ''
          )}
        >
          <span className={cx(indexStyles, 'index-section-heading-title')}>
            <span>{section.heading}</span>
            <span className={cx(indexStyles, 'section-heading-count')}>({section.people.length})</span>
          </span>
          {section.kind === 'generation' && section.snapshotYear !== null && (
            <Link
              to={`/time?year=${section.snapshotYear}`}
              className={cx(indexStyles, 'index-era-snapshot-link')}
            >
              {section.snapshotYear} snapshot →
            </Link>
          )}
        </h2>
        {section.kind === 'generation' && section.subtitle && (
          <p className={cx(indexStyles, 'index-section-subtitle')}>{section.subtitle}</p>
        )}
      </div>

      <div className={cx(indexStyles, 'person-grid')}>
        {visible.map((p, personIdx) => {
          const primaryPlaceFullName = p.primary_place_id
            ? (placesById.get(p.primary_place_id)?.full_name ?? null)
            : null;
          const thumbUrl = personThumbMap.get(p.id) || p.portrait_url;
          const eagerPortrait = isFirst && personIdx < 6;
          const storyHook = storyHooks.get(p.id) ?? null;

          return (
            <DirectoryPersonCard
              key={p.id}
              person={p}
              primaryPlaceFullName={primaryPlaceFullName}
              thumbUrl={thumbUrl}
              baseUrl={baseUrl}
              eagerPortrait={eagerPortrait}
              storyHook={storyHook}
            />
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <div className={cx(indexStyles, 'index-section-expand-row')}>
          <button
            type="button"
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(indexStyles, 'index-section-expand-btn')
            )}
            onClick={() => {
              onExpandSection(section.id);
            }}
          >
            Show all {section.people.length}
          </button>
        </div>
      )}
    </section>
  );
};

export interface IndexDirectoryContentProps {
  readonly totalPeopleCount: number;
  readonly model: PeopleDirectoryModel;
  readonly view: PeopleDirectoryView;
  readonly query: string;
  readonly onlyWithPhotos: boolean;
  readonly hasActiveQuery: boolean;
  readonly hasActiveFilters: boolean;
  readonly shouldVirtualizeSections: boolean;
  readonly expandedSectionIds: ReadonlySet<string>;
  readonly livingExpanded: boolean;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly canEdit: boolean;
  readonly canManageSite: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly onAddPerson: () => void;
  readonly onClearFilters: () => void;
  readonly onExpandSection: (sectionId: string) => void;
  readonly onSetLivingExpanded: React.Dispatch<React.SetStateAction<boolean>>;
}

export const IndexDirectoryContent: React.FC<IndexDirectoryContentProps> = ({
  totalPeopleCount,
  model,
  view,
  query,
  onlyWithPhotos,
  hasActiveQuery,
  hasActiveFilters,
  shouldVirtualizeSections,
  expandedSectionIds,
  livingExpanded,
  placesById,
  personThumbMap,
  baseUrl,
  canEdit,
  canManageSite,
  onboarding,
  onAddPerson,
  onClearFilters,
  onExpandSection,
  onSetLivingExpanded,
}) => {
  const hasVisibleResults = model.sections.length > 0 || model.livingPeople.length > 0;

  if (!hasVisibleResults) {
    if (totalPeopleCount === 0) {
      return (
        <EmptyArchiveNotice
          canEdit={canEdit}
          canManageSite={canManageSite}
          onboarding={onboarding}
          onAddPerson={onAddPerson}
        />
      );
    }

    return (
      <EmptyStateNotice
        title="No people match the active filters."
        body={buildFilteredEmptyBody(hasActiveQuery, onlyWithPhotos, query)}
        action={
          hasActiveFilters ? (
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(indexStyles, 'index-empty-action-btn')
              )}
              onClick={onClearFilters}
            >
              Clear filters
            </button>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className={cx(indexStyles, 'index-directory-shell')}>
      {model.showJumpStrip && (
        <DirectoryJumpStrip
          ariaLabel={view === 'generation' ? 'Jump to generation' : 'Jump to surname letter'}
          compact={view === 'az'}
          showCounts={view === 'generation'}
          items={model.jumpItems.map((item) => ({
            id: item.id,
            label: item.label,
            count: item.count,
            title: `${item.label} (${item.count})`,
            ...(item.isLiving
              ? {
                  onSelect: () => {
                    onSetLivingExpanded(true);
                  },
                }
              : {}),
          }))}
        />
      )}

      {model.sections.map((section, idx) => (
        <IndexDirectorySectionBlock
          key={section.id}
          section={section}
          index={idx}
          isExpanded={expandedSectionIds.has(section.id)}
          hasActiveQuery={hasActiveQuery}
          shouldVirtualizeSections={shouldVirtualizeSections}
          placesById={placesById}
          personThumbMap={personThumbMap}
          storyHooks={model.storyHooks}
          baseUrl={baseUrl}
          onExpandSection={onExpandSection}
        />
      ))}

      {view === 'generation' && model.livingPeople.length > 0 && (
        <LivingRelativesSection
          people={model.livingPeople}
          autoCollapse={model.autoCollapseLiving}
          expanded={livingExpanded}
          onToggleExpanded={() => {
            onSetLivingExpanded((v) => !v);
          }}
          placesById={placesById}
          personThumbMap={personThumbMap}
          baseUrl={baseUrl}
          virtualize={shouldVirtualizeSections}
        />
      )}
    </div>
  );
};
