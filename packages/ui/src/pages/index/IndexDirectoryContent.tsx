import type { Person, Place } from '@kinloom/core';
import type React from 'react';
import { memo, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice, PersonPortrait } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import { lazyImport } from '../../components/lazyImport.js';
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
  formatNonBreakingCount,
  formatPersonDirectoryLifespan,
} from '../../lib/peopleDirectoryModel.js';
import { formatEventCount, formatPhotoDocumentCount } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import indexStyles from '../IndexPage.module.css';

const LazyDirectoryJumpStrip = lazyImport(async () => {
  const module = await import('../../components/atoms/DirectoryJumpStrip.js');
  return { default: module.DirectoryJumpStrip };
});

const GroupChevron: React.FC = () => (
  <svg
    className={cx(indexStyles, 'index-group-chevron')}
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 18 6-6-6-6" />
  </svg>
);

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
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onToggle: () => void;
}

const LivingRelativesSection: React.FC<LivingRelativesSectionProps> = ({
  people,
  placesById,
  personThumbMap,
  baseUrl,
  onToggle,
}) => (
  <details
    id={buildDirectoryJumpTargetId('living')}
    data-directory-group="true"
    className={cx(indexStyles, 'index-directory-section index-group-card index-living-section')}
    onToggle={onToggle}
  >
    <summary className={cx(indexStyles, 'index-group-summary')}>
      <GroupChevron />
      <span className={cx(indexStyles, 'index-group-label')}>
        <span className={cx(indexStyles, 'index-group-title')}>Living relatives</span>
      </span>
      <span className={cx(indexStyles, 'index-group-count')}>
        {formatNonBreakingCount(people.length, 'person', 'people')}
      </span>
    </summary>
    <div className={cx(indexStyles, 'index-group-body')}>
      <ul className={cx(indexStyles, 'living-row-list')}>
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
    </div>
  </details>
);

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
  readonly isExpanded: boolean;
  readonly hasActiveQuery: boolean;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly storyHooks: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onExpandSection: (sectionId: string) => void;
  readonly onToggle: () => void;
}

const IndexDirectorySectionBlock: React.FC<IndexDirectorySectionBlockProps> = ({
  section,
  isExpanded,
  hasActiveQuery,
  placesById,
  personThumbMap,
  storyHooks,
  baseUrl,
  onExpandSection,
  onToggle,
}) => {
  const { visible, hiddenCount } = computeVisibleSectionPeople({
    people: section.people,
    isExpanded,
    hasActiveQuery,
  });

  return (
    <details
      id={buildDirectoryJumpTargetId(section.id)}
      data-directory-group="true"
      className={cx(indexStyles, 'index-directory-section index-group-card')}
      onToggle={onToggle}
    >
      <summary className={cx(indexStyles, 'index-group-summary')}>
        <GroupChevron />
        <span className={cx(indexStyles, 'index-group-label')}>
          <span className={cx(indexStyles, 'index-group-title')}>{section.heading}</span>
          {section.kind === 'generation' && section.subtitle && (
            <span className={cx(indexStyles, 'index-group-subtitle')}>{section.subtitle}</span>
          )}
        </span>
        <span className={cx(indexStyles, 'index-group-count')}>
          {formatNonBreakingCount(section.people.length, 'person', 'people')}
        </span>
      </summary>

      <div className={cx(indexStyles, 'index-group-body')}>
        {section.kind === 'generation' && section.snapshotYear !== null && (
          <div className={cx(indexStyles, 'index-group-body-header')}>
            <Link
              to={`/time?year=${section.snapshotYear}`}
              className={cx(indexStyles, 'index-era-snapshot-link')}
            >
              {section.snapshotYear} snapshot →
            </Link>
          </div>
        )}

        <div className={cx(indexStyles, 'person-grid')}>
          {visible.map((p) => {
            const primaryPlaceFullName = p.primary_place_id
              ? (placesById.get(p.primary_place_id)?.full_name ?? null)
              : null;
            const thumbUrl = personThumbMap.get(p.id) || p.portrait_url;
            const storyHook = storyHooks.get(p.id) ?? null;

            return (
              <DirectoryPersonCard
                key={p.id}
                person={p}
                primaryPlaceFullName={primaryPlaceFullName}
                thumbUrl={thumbUrl}
                baseUrl={baseUrl}
                eagerPortrait={false}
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
      </div>
    </details>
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
  readonly expandedSectionIds: ReadonlySet<string>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly canEdit: boolean;
  readonly canManageSite: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly accordionRef: React.RefObject<HTMLElement | null>;
  readonly onSyncAllExpanded: () => void;
  readonly onAddPerson: () => void;
  readonly onClearFilters: () => void;
  readonly onExpandSection: (sectionId: string) => void;
}

export const IndexDirectoryContent = memo<IndexDirectoryContentProps>(function IndexDirectoryContent({
  totalPeopleCount,
  model,
  view,
  query,
  onlyWithPhotos,
  hasActiveQuery,
  hasActiveFilters,
  expandedSectionIds,
  placesById,
  personThumbMap,
  baseUrl,
  canEdit,
  canManageSite,
  onboarding,
  accordionRef,
  onSyncAllExpanded,
  onAddPerson,
  onClearFilters,
  onExpandSection,
}) {
  const prevHasActiveQueryRef = useRef<boolean>(false);
  const syncExpandedFromEffect = useEffectEvent(onSyncAllExpanded);

  const groupIdsKey = useMemo(() => {
    const ids: string[] = [];
    if (view === 'generation' && model.livingPeople.length > 0) {
      ids.push(buildDirectoryJumpTargetId('living'));
    }
    for (const sec of model.sections) {
      ids.push(buildDirectoryJumpTargetId(sec.id));
    }
    return ids.join('|');
  }, [view, model.livingPeople.length, model.sections]);

  const handleOpenJumpTarget = useCallback(
    (targetId: string): void => {
      const container = accordionRef.current;
      if (!container) {
        return;
      }
      const target = Array.from(
        container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')
      ).find((item) => item.id === targetId);
      if (target && !target.open) {
        target.open = true;
        onSyncAllExpanded();
      }
    },
    [accordionRef, onSyncAllExpanded]
  );

  // Open matching groups automatically while searching; collapse back when the search query clears.
  useEffect(() => {
    const container = accordionRef.current;
    if (!container) {
      prevHasActiveQueryRef.current = hasActiveQuery;
      return;
    }
    const items = container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]');
    if (hasActiveQuery) {
      const visibleIds = new Set(groupIdsKey ? groupIdsKey.split('|') : []);
      for (const item of items) {
        if (visibleIds.has(item.id)) {
          item.open = true;
        }
      }
      syncExpandedFromEffect();
    } else if (prevHasActiveQueryRef.current) {
      for (const item of items) {
        item.open = false;
      }
      syncExpandedFromEffect();
    }
    prevHasActiveQueryRef.current = hasActiveQuery;
  }, [accordionRef, hasActiveQuery, groupIdsKey]);

  // Expand collapsed groups before printing and restore them afterwards.
  useEffect(() => {
    const openedForPrint = new Set<HTMLDetailsElement>();

    const handleBeforePrint = (): void => {
      const container = accordionRef.current;
      if (!container) {
        return;
      }
      for (const item of container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')) {
        if (!item.open) {
          openedForPrint.add(item);
          item.open = true;
        }
      }
    };

    const handleAfterPrint = (): void => {
      for (const item of openedForPrint) {
        item.open = false;
      }
      openedForPrint.clear();
      syncExpandedFromEffect();
    };

    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [accordionRef]);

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
      {view === 'az' && model.showJumpStrip && (
        <Suspense fallback={null}>
          <LazyDirectoryJumpStrip
            ariaLabel="Jump to surname letter"
            compact
            showCounts={false}
            items={model.jumpItems.map((item) => ({
              id: item.id,
              label: item.label,
              count: item.count,
              title: `${item.label} (${item.count})`,
              onSelect: () => {
                handleOpenJumpTarget(item.id);
              },
            }))}
          />
        </Suspense>
      )}

      <section
        ref={accordionRef}
        className={cx(indexStyles, 'index-directory-accordion')}
        aria-labelledby="directory-groups-heading"
      >
        <h2 id="directory-groups-heading" className="visually-hidden">
          {view === 'generation' ? 'Browse by generation' : 'Browse alphabetically'}
        </h2>

        <div key={view} className={cx(indexStyles, 'index-directory-groups')}>
          {view === 'generation' && model.livingPeople.length > 0 && (
            <LivingRelativesSection
              people={model.livingPeople}
              placesById={placesById}
              personThumbMap={personThumbMap}
              baseUrl={baseUrl}
              onToggle={onSyncAllExpanded}
            />
          )}

          {model.sections.map((section) => (
            <IndexDirectorySectionBlock
              key={section.id}
              section={section}
              isExpanded={expandedSectionIds.has(section.id)}
              hasActiveQuery={hasActiveQuery}
              placesById={placesById}
              personThumbMap={personThumbMap}
              storyHooks={model.storyHooks}
              baseUrl={baseUrl}
              onExpandSection={onExpandSection}
              onToggle={onSyncAllExpanded}
            />
          ))}
        </div>
      </section>
    </div>
  );
});
