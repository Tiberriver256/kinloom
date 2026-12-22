import type { ArchiveBundle, MediaItem, Narrative, Person, Place, SourceRecord } from '@kinloom/core';
import { formatPublicCitation, orderNarrativeSources } from '@kinloom/core';
import type React from 'react';
import { useMemo } from 'react';
import {
  ArchivalMarkdown,
  extractArchivalMarkdownPlainText,
  formatNarrativeDateSpan,
  type OpenMediaOptions,
} from '../../components/ArchivalMarkdown.js';
import atomStyles from '../../components/Atoms.module.css';
import { AnnotatedTextRegion } from '../../components/discussions/AnnotatedTextRegion.js';
import { useOptionalDiscussionMode } from '../../components/discussions/DiscussionModeContext.js';
import discussionStyles from '../../components/discussions/Discussions.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import narrativeStyles from './PersonNarratives.module.css';

interface OrderedNarrativeSource {
  readonly source: SourceRecord;
  readonly footnoteNumber: number | null;
}

export function getNarrativeBodyToggleLabel(isBiography: boolean, isExpanded: boolean): string {
  if (isBiography) {
    return isExpanded ? 'Show less' : 'Read full biography';
  }
  return isExpanded ? 'Hide story' : 'Read story';
}

export function getShowMoreNarrativesLabel(
  isBiography: boolean,
  showAll: boolean,
  hiddenCount: number
): string {
  if (isBiography) {
    if (showAll) {
      return 'Show fewer biographies';
    }
    return `Read ${hiddenCount} more ${hiddenCount === 1 ? 'biography' : 'biographies'}`;
  }
  if (showAll) {
    return 'Show fewer family stories';
  }
  return `Show ${hiddenCount} more family ${hiddenCount === 1 ? 'story' : 'stories'}`;
}

function shouldExpandOnFocusCapture(
  e: React.FocusEvent<HTMLDivElement>,
  isBiography: boolean,
  isLong: boolean,
  isExpanded: boolean
): boolean {
  if (!isBiography || !isLong || isExpanded) {
    return false;
  }
  const target = e.target;
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const containerRect = e.currentTarget.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  return targetRect.bottom > containerRect.bottom - 4;
}

function getNarrativeEntryClassName(isBiography: boolean, hasMarginalia: boolean): string {
  const base = isBiography ? 'person-biography-entry' : 'person-biography-entry person-family-story-entry';
  return hasMarginalia ? `${base} has-marginalia` : base;
}

function getNarrativeBodyClassName(isBiography: boolean, isLong: boolean, isExpanded: boolean): string {
  if (!isBiography) {
    return 'person-biography-body';
  }
  return `person-biography-body ${isLong && !isExpanded ? 'is-collapsed' : ''}`;
}

interface PersonNarrativeSourcesListProps {
  readonly orderedSources: readonly OrderedNarrativeSource[];
  readonly sourcesOpen: boolean;
  readonly onInspectSource: (sourceId: string) => void;
}

const PersonNarrativeSourcesList: React.FC<PersonNarrativeSourcesListProps> = ({
  orderedSources,
  sourcesOpen,
  onInspectSource,
}) => {
  if (orderedSources.length === 0) {
    return null;
  }
  return (
    <div
      className={cx(narrativeStyles, `person-biography-sources${sourcesOpen ? '' : ' is-collapsed-screen'}`)}
    >
      <ul className={cx(narrativeStyles, 'person-biography-source-list')}>
        {orderedSources.map(({ source: src, footnoteNumber }) => (
          <li key={src.id}>
            <button
              type="button"
              className={cx(narrativeStyles, 'person-biography-source-btn')}
              onClick={() => {
                onInspectSource(src.id);
              }}
            >
              {footnoteNumber !== null && (
                <span className={cx(narrativeStyles, 'person-biography-source-num')}>[{footnoteNumber}]</span>
              )}
              <span className={cx(narrativeStyles, 'person-biography-source-text')}>
                {formatPublicCitation(src.citation)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

interface PersonNarrativeActionsProps {
  readonly narrativeId: string;
  readonly isBiography: boolean;
  readonly isLong: boolean;
  readonly isExpanded: boolean;
  readonly sourcesCount: number;
  readonly sourcesOpen: boolean;
  readonly onToggleNarrativeBody: (narrativeId: string) => void;
  readonly onToggleNarrativeSources: (narrativeId: string) => void;
}

const PersonNarrativeActions: React.FC<PersonNarrativeActionsProps> = ({
  narrativeId,
  isBiography,
  isLong,
  isExpanded,
  sourcesCount,
  sourcesOpen,
  onToggleNarrativeBody,
  onToggleNarrativeSources,
}) => {
  const showBodyToggle = !isBiography || isLong;
  if (!showBodyToggle && sourcesCount === 0) {
    return null;
  }
  return (
    <div className={cx(narrativeStyles, 'person-biography-actions print-hide')}>
      {showBodyToggle && (
        <button
          type="button"
          className={joinClasses(
            cx(atomStyles, 'ink-inline-btn'),
            cx(narrativeStyles, 'person-biography-toggle')
          )}
          aria-expanded={isExpanded}
          onClick={() => {
            onToggleNarrativeBody(narrativeId);
          }}
        >
          {getNarrativeBodyToggleLabel(isBiography, isExpanded)}
        </button>
      )}
      {sourcesCount > 0 && (
        <button
          type="button"
          className={cx(narrativeStyles, 'person-biography-sources-toggle')}
          aria-expanded={sourcesOpen}
          onClick={() => {
            onToggleNarrativeSources(narrativeId);
          }}
        >
          <span>Sources ({sourcesCount})</span>
          <span className={cx(narrativeStyles, 'person-biography-chevron')} aria-hidden="true">
            {sourcesOpen ? '▾' : '▸'}
          </span>
        </button>
      )}
    </div>
  );
};

export interface PersonNarrativeEntryProps {
  readonly narrative: Narrative;
  readonly isBiography: boolean;
  readonly isExpanded: boolean;
  readonly sourcesOpen: boolean;
  readonly marginaliaEnabled: boolean;
  readonly readableSourceIds?: ReadonlySet<string> | undefined;
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
  readonly baseUrl?: string | undefined;
  readonly onToggleNarrativeBody: (narrativeId: string) => void;
  readonly onToggleNarrativeSources: (narrativeId: string) => void;
  readonly onInspectSource: (sourceId: string) => void;
  readonly onReadSource: (sourceId: string) => void;
  readonly onOpenMedia: (media: MediaItem, options?: OpenMediaOptions) => void;
  readonly resolveMediaUrl: (media: MediaItem) => string | null;
}

export const PersonNarrativeEntry: React.FC<PersonNarrativeEntryProps> = ({
  narrative,
  isBiography,
  isExpanded,
  sourcesOpen,
  marginaliaEnabled,
  readableSourceIds,
  person,
  bundle,
  peopleById,
  placesById,
  sourcesById,
  baseUrl,
  onToggleNarrativeBody,
  onToggleNarrativeSources,
  onInspectSource,
  onReadSource,
  onOpenMedia,
  resolveMediaUrl,
}) => {
  const discussion = useOptionalDiscussionMode();
  const isDiscussionMode = Boolean(discussion?.isAvailable && discussion.isDiscussionMode);
  const isLong = isBiography ? narrative.body_md.trim().length > 560 : true;
  const dateLabel = formatNarrativeDateSpan(narrative.date_edtf);
  const orderedSources = orderNarrativeSources(narrative.body_md, narrative.source_ids ?? [], sourcesById);
  const showBody = isBiography || isExpanded;
  const hasMarginalia = marginaliaEnabled && !isDiscussionMode && orderedSources.length > 0 && showBody;
  const showDateLabel = Boolean(dateLabel && !narrative.title.includes(dateLabel));
  const plainBodyText = useMemo(
    () => extractArchivalMarkdownPlainText(narrative.body_md, { peopleById, placesById }),
    [narrative.body_md, peopleById, placesById]
  );

  return (
    <article className={cx(narrativeStyles, getNarrativeEntryClassName(isBiography, hasMarginalia))}>
      <div className={cx(narrativeStyles, 'person-biography-entry-head')}>
        <AnnotatedTextRegion
          field={`narrative.${narrative.id}.title`}
          text={narrative.title}
          sectionLabel={narrative.title}
          as="h3"
          hideSectionButton
        />
        {showDateLabel && <span className={cx(narrativeStyles, 'person-biography-date')}>{dateLabel}</span>}
      </div>

      {narrative.summary && (
        <AnnotatedTextRegion
          field={`narrative.${narrative.id}.summary`}
          text={narrative.summary}
          sectionLabel={`${narrative.title} summary`}
          as="p"
          className={cx(narrativeStyles, 'person-biography-summary')}
          hideSectionButton
        />
      )}

      <PluginSlot name="narrativeHeader" person={person} narrative={narrative} />

      {showBody ? (
        <AnnotatedTextRegion
          field={`narrative.${narrative.id}`}
          text={plainBodyText}
          sectionLabel={narrative.title}
        >
          <div
            className={cx(narrativeStyles, getNarrativeBodyClassName(isBiography, isLong, isExpanded))}
            onFocusCapture={(e) => {
              if (shouldExpandOnFocusCapture(e, isBiography, isLong, isExpanded)) {
                onToggleNarrativeBody(narrative.id);
              }
            }}
          >
            <ArchivalMarkdown
              markdown={narrative.body_md}
              sourcesById={sourcesById}
              mediaItems={bundle.media}
              events={bundle.events}
              subjectPersonId={person.id}
              peopleById={peopleById}
              placesById={placesById}
              linkedPersonIds={narrative.person_ids}
              linkedPlaceIds={narrative.place_ids}
              narrativeSourceIds={narrative.source_ids}
              readableSourceIds={readableSourceIds}
              marginaliaMode={hasMarginalia ? 'folio' : 'off'}
              baseUrl={baseUrl}
              onInspectSource={onInspectSource}
              onReadSource={onReadSource}
              onOpenMedia={onOpenMedia}
              resolveMediaUrl={resolveMediaUrl}
            />
          </div>
        </AnnotatedTextRegion>
      ) : (
        isDiscussionMode &&
        discussion?.permissions.canContribute && (
          <div className={cx(discussionStyles, 'annotated-region-toolbar')} data-discussion-ignore="true">
            <button
              type="button"
              className={cx(discussionStyles, 'discussion-section-comment-btn')}
              aria-label={`Comment on section: ${narrative.title}`}
              onClick={(event) => {
                event.stopPropagation();
                discussion.openSectionDraft(`narrative.${narrative.id}`, narrative.title, 'comment');
              }}
            >
              Comment on section
            </button>
          </div>
        )
      )}

      <PersonNarrativeActions
        narrativeId={narrative.id}
        isBiography={isBiography}
        isLong={isLong}
        isExpanded={isExpanded}
        sourcesCount={orderedSources.length}
        sourcesOpen={sourcesOpen}
        onToggleNarrativeBody={onToggleNarrativeBody}
        onToggleNarrativeSources={onToggleNarrativeSources}
      />

      <PersonNarrativeSourcesList
        orderedSources={orderedSources}
        sourcesOpen={sourcesOpen}
        onInspectSource={onInspectSource}
      />
    </article>
  );
};
