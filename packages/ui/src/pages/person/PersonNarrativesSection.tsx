import type { ArchiveBundle, MediaItem, Narrative, Person, Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import type { OpenMediaOptions } from '../../components/ArchivalMarkdown.js';
import { FolioMarginaliaToggle, useMarginaliaPreference } from '../../components/FolioMarginalia.js';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../../context/ArchiveUiContext.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import { getShowMoreNarrativesLabel, PersonNarrativeEntry } from './PersonNarrativeEntry.js';
import narrativeStyles from './PersonNarratives.module.css';

export interface PersonNarrativesSectionProps {
  readonly variant: 'biography' | 'familyStories';
  readonly sectionId: string;
  readonly heading: string;
  readonly narratives: readonly Narrative[];
  readonly showAll: boolean;
  readonly onToggleShowAll: () => void;
  readonly expandedNarrativeIds: ReadonlySet<string>;
  readonly expandedSourceNarrativeIds: ReadonlySet<string>;
  readonly onToggleNarrativeBody: (narrativeId: string) => void;
  readonly onToggleNarrativeSources: (narrativeId: string) => void;
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
  readonly baseUrl?: string;
  readonly onInspectSource: (sourceId: string) => void;
  readonly onOpenMedia: (media: MediaItem, options?: OpenMediaOptions) => void;
  readonly resolveMediaUrl: (media: MediaItem) => string | null;
}

export const PersonNarrativesSection: React.FC<PersonNarrativesSectionProps> = ({
  variant,
  sectionId,
  heading,
  narratives,
  showAll,
  onToggleShowAll,
  expandedNarrativeIds,
  expandedSourceNarrativeIds,
  onToggleNarrativeBody,
  onToggleNarrativeSources,
  person,
  bundle,
  peopleById,
  placesById,
  sourcesById,
  baseUrl,
  onInspectSource,
  onOpenMedia,
  resolveMediaUrl,
}) => {
  const [marginaliaEnabled] = useMarginaliaPreference();
  const archiveData = useOptionalArchiveData();
  const { openSourceReader } = useArchiveUiActions();
  if (narratives.length === 0) {
    return null;
  }
  const isBiography = variant === 'biography';
  const collapsedLimit = isBiography ? 1 : 3;
  const visibleItems = showAll ? narratives : narratives.slice(0, collapsedLimit);
  const hiddenCount = narratives.length - collapsedLimit;

  return (
    <section
      id={sectionId}
      className={cx(
        narrativeStyles,
        isBiography ? 'person-biography-section' : 'person-biography-section person-family-stories-section'
      )}
      aria-label={heading}
    >
      <div className={cx(narrativeStyles, 'person-biography-header')}>
        <h2>{heading}</h2>
        <div className={cx(narrativeStyles, 'person-biography-header-meta')}>
          {narratives.length > 1 && (
            <span className={cx(narrativeStyles, 'person-biography-count')}>
              {`${narratives.length}\u00A0${isBiography ? 'biographies' : 'stories'}`}
            </span>
          )}
          {isBiography && <FolioMarginaliaToggle />}
        </div>
      </div>

      <div className={cx(narrativeStyles, 'person-biography-list')}>
        {visibleItems.map((narrative) => (
          <PersonNarrativeEntry
            key={narrative.id}
            narrative={narrative}
            isBiography={isBiography}
            isExpanded={expandedNarrativeIds.has(narrative.id)}
            sourcesOpen={expandedSourceNarrativeIds.has(narrative.id)}
            marginaliaEnabled={marginaliaEnabled}
            readableSourceIds={archiveData?.readableSourceIds}
            person={person}
            bundle={bundle}
            peopleById={peopleById}
            placesById={placesById}
            sourcesById={sourcesById}
            baseUrl={baseUrl}
            onToggleNarrativeBody={onToggleNarrativeBody}
            onToggleNarrativeSources={onToggleNarrativeSources}
            onInspectSource={onInspectSource}
            onReadSource={(sourceId) => {
              openSourceReader({ sourceId });
            }}
            onOpenMedia={onOpenMedia}
            resolveMediaUrl={resolveMediaUrl}
          />
        ))}
      </div>

      {hiddenCount > 0 && (
        <div className={cx(narrativeStyles, 'person-biography-more-wrap print-hide')}>
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn')}
            aria-expanded={showAll}
            onClick={onToggleShowAll}
          >
            {getShowMoreNarrativesLabel(isBiography, showAll, hiddenCount)}
          </button>
        </div>
      )}
    </section>
  );
};
