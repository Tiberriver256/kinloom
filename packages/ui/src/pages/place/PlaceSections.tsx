import type { ArchiveEvent, MediaItem, Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DateStamp, PersonPortrait, SourceCitationTag } from '../../components/Atoms.js';
import { FolioMarginaliaRail, useMarginaliaPreference } from '../../components/FolioMarginalia.js';
import { MediaPlayer } from '../../components/MediaPlayer.js';
import milestoneStyles from '../../components/MilestoneStoryCard.module.css';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../../context/ArchiveUiContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { buildEventMarginaliaItems } from '../../lib/marginaliaModel.js';
import { formatArchivalProse, formatYearSpan } from '../../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import marginaliaStyles from '../../styles/FolioMarginalia.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import placeStyles from '../PlacePage.module.css';
import {
  hasHistoricalProfileContent,
  PlaceHistoricalCopy,
  PlaceHistoricalMarginaliaRail,
} from './PlaceHistoricalProfileParts.js';
import type { PlaceOccupancySummary } from './placeViewModel.js';
import { computeOccupancyDecadeTicks } from './placeViewModel.js';

const EMPTY_READABLE_IDS: ReadonlySet<string> = new Set();

export const PlaceHistoricalProfileSection: React.FC<{
  readonly place: Place;
  readonly placePhotoSrc: string;
  readonly placePhotoMedia: MediaItem | null;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly baseUrl: string;
}> = memo(({ place, placePhotoSrc, placePhotoMedia, sourcesById, baseUrl }) => {
  const [marginaliaEnabled] = useMarginaliaPreference();
  const archiveData = useOptionalArchiveData();
  const { openSourceInspector, openSourceReader } = useArchiveUiActions();
  const readableSourceIds = archiveData?.readableSourceIds ?? EMPTY_READABLE_IDS;

  const marginaliaItems = useMemo(
    () =>
      buildEventMarginaliaItems({
        sources: place.sources ?? [],
        sourcesById,
        readableSourceIds,
      }),
    [place.sources, sourcesById, readableSourceIds]
  );

  if (!hasHistoricalProfileContent(place, placePhotoSrc)) {
    return null;
  }

  const hasPhoto = Boolean(placePhotoSrc && placePhotoMedia);
  const showMarginalia = marginaliaEnabled && marginaliaItems.length > 0;

  const marginaliaRail = showMarginalia ? (
    <PlaceHistoricalMarginaliaRail
      placeName={place.name}
      items={marginaliaItems}
      onInspect={openSourceInspector}
      onReadSource={(sourceId) => {
        openSourceReader({ sourceId });
      }}
    />
  ) : null;

  const copyContent = (
    <PlaceHistoricalCopy
      place={place}
      sourcesById={sourcesById}
      showMarginalia={showMarginalia}
      hasPhoto={hasPhoto}
    />
  );

  return (
    <section className={cx(layoutStyles, 'place-map-box place-history-section')}>
      <h2 className={cx(placeStyles, 'place-section-heading')}>Historical Profile</h2>
      {hasPhoto && placePhotoMedia ? (
        <div className={cx(placeStyles, `place-history-grid${showMarginalia ? ' has-marginalia' : ''}`)}>
          {copyContent}
          <div className={cx(placeStyles, 'place-history-aside')}>
            <figure className={cx(placeStyles, 'place-history-figure')}>
              <MediaPlayer media={placePhotoMedia} baseUrl={baseUrl} variant="full" />
              {place.photo_caption && <figcaption>{formatArchivalProse(place.photo_caption)}</figcaption>}
            </figure>
            {marginaliaRail}
          </div>
        </div>
      ) : showMarginalia ? (
        <div className={cx(marginaliaStyles, 'folio-marginalia-row')}>
          {copyContent}
          {marginaliaRail}
        </div>
      ) : (
        copyContent
      )}
    </section>
  );
});

PlaceHistoricalProfileSection.displayName = 'PlaceHistoricalProfileSection';

const INITIAL_OCCUPANCY_LIMIT = 40;
const OCCUPANCY_STEP = 60;

function buildDecadeHairlineBackground(
  decadeTicks: readonly number[],
  minYear: number,
  spanYears: number
): string | undefined {
  if (decadeTicks.length === 0) {
    return undefined;
  }
  const layers: string[] = [];
  for (let i = 0; i < decadeTicks.length; i += 1) {
    const decade = decadeTicks[i];
    if (decade === undefined) {
      continue;
    }
    const pct = ((decade - minYear) / spanYears) * 100;
    const rounded = pct.toFixed(3);
    layers.push(
      `linear-gradient(to right, transparent ${rounded}%, var(--border-decorative) ${rounded}%, var(--border-decorative) calc(${rounded}% + 1px), transparent calc(${rounded}% + 1px))`
    );
  }
  return layers.join(', ');
}

export const PlaceOccupancySection: React.FC<{
  readonly occupancyRows: PlaceOccupancySummary;
  readonly personThumbMap?: ReadonlyMap<string, string>;
  readonly baseUrl?: string;
}> = memo(({ occupancyRows, personThumbMap, baseUrl }) => {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_OCCUPANCY_LIMIT);
  const spanYears = Math.max(1, occupancyRows.maxYear - occupancyRows.minYear);
  const decadeTicks = useMemo(
    () => computeOccupancyDecadeTicks(occupancyRows.minYear, occupancyRows.maxYear),
    [occupancyRows.minYear, occupancyRows.maxYear]
  );
  const trackHairlineBackground = useMemo(
    () => buildDecadeHairlineBackground(decadeTicks, occupancyRows.minYear, spanYears),
    [decadeTicks, occupancyRows.minYear, spanYears]
  );
  const firstDecade = decadeTicks[0];
  const firstDecadePct =
    firstDecade !== undefined ? ((firstDecade - occupancyRows.minYear) / spanYears) * 100 : 0;
  const showStartBoundaryTick =
    firstDecade !== undefined && firstDecade - occupancyRows.minYear > 5 && firstDecadePct >= 18;
  const visibleRows =
    occupancyRows.rows.length > visibleLimit ? occupancyRows.rows.slice(0, visibleLimit) : occupancyRows.rows;
  const remaining = occupancyRows.rows.length - visibleRows.length;

  return (
    <section className={cx(layoutStyles, 'place-map-box')}>
      <div className={cx(placeStyles, 'place-section-header')}>
        <h2 className={cx(placeStyles, 'place-section-heading')}>Who Passed Through</h2>
        <span className={cx(placeStyles, 'occupancy-span-readout')}>
          {formatYearSpan(occupancyRows.minYear, occupancyRows.maxYear)}
        </span>
      </div>

      {occupancyRows.rows.length === 0 ? (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          No family residency records found in this area.
        </p>
      ) : (
        <div>
          {decadeTicks.length > 0 && (
            <div className={cx(placeStyles, 'occupancy-axis-row')} aria-hidden="true">
              <span />
              <div className={cx(placeStyles, 'occupancy-axis-track')}>
                {showStartBoundaryTick && (
                  <span
                    key={`start-${occupancyRows.minYear}`}
                    className={cx(placeStyles, 'occupancy-axis-tick tick-start tick-boundary')}
                    style={{ left: '0%' }}
                  >
                    {occupancyRows.minYear}
                  </span>
                )}
                {decadeTicks.map((decade) => {
                  const pct = ((decade - occupancyRows.minYear) / spanYears) * 100;
                  let alignClass = 'occupancy-axis-tick';
                  if (pct <= 4) {
                    alignClass = 'occupancy-axis-tick tick-start';
                  } else if (pct >= 96) {
                    alignClass = 'occupancy-axis-tick tick-end';
                  }
                  return (
                    <span key={decade} className={cx(placeStyles, alignClass)} style={{ left: `${pct}%` }}>
                      <span className={cx(placeStyles, 'occupancy-decade-hairline')} />
                      {decade}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {visibleRows.map((row) => {
            const rawLeftPct = ((row.startYear - occupancyRows.minYear) / spanYears) * 100;
            const widthPct = Math.max(4, (Math.max(1, row.endYear - row.startYear) / spanYears) * 100);
            const leftPct = Math.max(0, Math.min(100 - widthPct, rawLeftPct));
            const yearLabel = formatYearSpan(row.startYear, row.endYear);
            return (
              <Link
                key={row.person.id}
                to={`/person/${row.person.slug}?event=${row.firstEventId}`}
                className={cx(placeStyles, 'occupancy-row')}
              >
                <span className={cx(placeStyles, 'occupancy-row-header')}>
                  <span className={cx(placeStyles, 'occupancy-person-identity')}>
                    <PersonPortrait
                      name={row.person.full_name}
                      src={personThumbMap?.get(row.person.id) || row.person.portrait_url}
                      baseUrl={baseUrl}
                      variant="circle"
                      size="xs"
                      loading="lazy"
                    />
                    <span className={cx(placeStyles, 'occupancy-person-name')}>{row.person.full_name}</span>
                  </span>{' '}
                  <span className={cx(placeStyles, 'occupancy-year-label')}>{yearLabel}</span>
                </span>
                <span
                  className={cx(placeStyles, 'occupancy-track')}
                  aria-hidden="true"
                  style={trackHairlineBackground ? { backgroundImage: trackHairlineBackground } : undefined}
                >
                  <span
                    className={cx(placeStyles, `occupancy-bar ${row.tier.toLowerCase()}`)}
                    style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                  />
                </span>
              </Link>
            );
          })}
          {remaining > 0 && (
            <div style={{ marginTop: '0.75rem' }}>
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                onClick={() => {
                  setVisibleLimit((prev) => prev + OCCUPANCY_STEP);
                }}
              >
                Show {Math.min(OCCUPANCY_STEP, remaining)} more ({remaining} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
});

PlaceOccupancySection.displayName = 'PlaceOccupancySection';

export const PlaceLocalHistorySection: React.FC<{
  readonly localRecords: readonly ArchiveEvent[];
  readonly totalScopeRecordCount?: number;
  readonly recordDecades: readonly number[];
  readonly effectiveDecadeFilter: string;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly onSelectDecade: (decade: string) => void;
}> = memo(
  ({
    localRecords,
    totalScopeRecordCount,
    recordDecades,
    effectiveDecadeFilter,
    sourcesById,
    onSelectDecade,
  }) => {
    const [marginaliaEnabled] = useMarginaliaPreference();
    const archiveData = useOptionalArchiveData();
    const { openSourceInspector, openSourceReader } = useArchiveUiActions();
    const readableSourceIds = archiveData?.readableSourceIds ?? EMPTY_READABLE_IDS;

    if (totalScopeRecordCount === 0) {
      return null;
    }
    return (
      <section className={cx(layoutStyles, 'place-map-box')}>
        <div className={cx(placeStyles, 'place-section-header')}>
          <h2 className={cx(placeStyles, 'place-section-heading')}>
            {KINLOOM_VOCABULARY.place.localHistoryHeading}
          </h2>
          <div
            className={joinClasses(
              cx(controlStyles, 'filter-bar place-decade-bar print-hide'),
              cx(placeStyles, 'place-decade-bar')
            )}
          >
            <button
              type="button"
              className={cx(controlStyles, `pill-btn ${effectiveDecadeFilter === 'all' ? 'active' : ''}`)}
              aria-pressed={effectiveDecadeFilter === 'all'}
              onClick={() => {
                onSelectDecade('all');
              }}
            >
              All Decades
            </button>
            {recordDecades.map((d) => (
              <button
                key={d}
                type="button"
                className={cx(
                  controlStyles,
                  `pill-btn ${effectiveDecadeFilter === String(d) ? 'active' : ''}`
                )}
                aria-pressed={effectiveDecadeFilter === String(d)}
                onClick={() => {
                  onSelectDecade(String(d));
                }}
              >
                {d}s
              </button>
            ))}
          </div>
        </div>

        {localRecords.length === 0 ? (
          <p className={cx(controlStyles, 'empty-ring-note')}>{KINLOOM_VOCABULARY.place.localHistoryEmpty}</p>
        ) : (
          <div className={cx(placeStyles, 'place-local-records-grid')}>
            {localRecords.map((ev) => {
              const marginaliaItems = buildEventMarginaliaItems({
                sources: ev.sources,
                alternateDates: ev.alternate_dates,
                alternatePlaces: ev.alternate_places,
                factConflicts: ev.fact_conflicts,
                sourcesById,
                readableSourceIds,
              });
              const showMarginalia = marginaliaEnabled && marginaliaItems.length > 0;
              const mainContent = (
                <>
                  <div className={cx(milestoneStyles, 'story-card-top')}>
                    <DateStamp displayDate={ev.display_date} edtf={ev.edtf_date} />
                  </div>
                  <h3 className={cx(placeStyles, 'place-local-card-title')}>
                    {formatArchivalProse(ev.title)}
                  </h3>
                  <p className={cx(placeStyles, 'place-local-card-summary')}>
                    {formatArchivalProse(ev.summary)}
                  </p>
                  {ev.source_url && (
                    <div className={joinClasses('print-hide', cx(placeStyles, 'place-external-link-row'))}>
                      <a
                        href={ev.source_url}
                        target="_blank"
                        rel="noreferrer"
                        className={joinClasses(
                          cx(controlStyles, 'pill-btn'),
                          cx(placeStyles, 'place-external-link')
                        )}
                      >
                        View External Record ↗
                      </a>
                    </div>
                  )}
                  <div
                    className={
                      showMarginalia ? cx(marginaliaStyles, 'folio-marginalia-inline-fallback') : undefined
                    }
                  >
                    <SourceCitationTag
                      sources={ev.sources}
                      alternateDates={ev.alternate_dates}
                      alternatePlaces={ev.alternate_places}
                      factConflicts={ev.fact_conflicts}
                      sourcesById={sourcesById}
                      eventId={ev.id}
                    />
                  </div>
                </>
              );

              return (
                <article
                  key={ev.id}
                  className={joinClasses(
                    cx(milestoneStyles, 'story-card'),
                    cx(placeStyles, 'place-local-card')
                  )}
                >
                  {showMarginalia ? (
                    <div className={cx(marginaliaStyles, 'folio-marginalia-row')}>
                      <div className={cx(marginaliaStyles, 'folio-marginalia-main')}>{mainContent}</div>
                      <FolioMarginaliaRail
                        items={marginaliaItems}
                        ariaLabel={`Citations and notes for ${ev.title}`}
                        onInspectCitation={(item) => {
                          openSourceInspector({
                            sourceId: item.sourceId,
                            eventId: ev.id,
                            citationDetail: item.callNumberOrDetail ?? undefined,
                            claimedDate: item.claimedDate ?? undefined,
                            scanUrl: item.scanUrl ?? undefined,
                            scanTitle: item.scanTitle ?? undefined,
                            confidence: item.confidence,
                          });
                        }}
                        onInspectDiscrepancy={(item) => {
                          openSourceInspector({
                            sourceId: item.sourceId,
                            eventId: ev.id,
                            citationDetail: item.note,
                            claimedDate: item.category === 'date' ? item.claim : undefined,
                          });
                        }}
                        onReadSource={(sourceId) => {
                          openSourceReader({ sourceId, eventId: ev.id });
                        }}
                        onOpenScan={(item) => {
                          openSourceInspector({
                            sourceId: item.sourceId,
                            eventId: ev.id,
                            citationDetail: item.callNumberOrDetail ?? undefined,
                            claimedDate: item.claimedDate ?? undefined,
                            scanUrl: item.scanUrl ?? undefined,
                            scanTitle: item.scanTitle ?? undefined,
                            confidence: item.confidence,
                          });
                        }}
                      />
                    </div>
                  ) : (
                    mainContent
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    );
  }
);

PlaceLocalHistorySection.displayName = 'PlaceLocalHistorySection';
