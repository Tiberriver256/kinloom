import type { StoryManifestEntry } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArchivalEmptyState } from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { StatusAnnouncer, useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import { cx } from '../../lib/cx.js';
import {
  filterStorySummaries,
  formatStoryDurationLabel,
  formatStoryFormatLabel,
  parseStoryFormatFilter,
  type StoryFormatFilter,
} from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { useStoriesPlugin } from './StoriesContext.js';
import { hasStoredStoryDraft, loadStoredStoryDraft } from './storyDraftHelpers.js';

const FORMAT_FILTERS: readonly { readonly value: StoryFormatFilter; readonly label: string }[] = [
  { value: 'all', label: 'All Formats' },
  { value: 'documentary', label: 'Documentary' },
  { value: 'scroll', label: 'Scroll Story' },
  { value: 'map', label: 'Journey Map' },
];

/**
 * Optically centered Play icon (`points="5,2.8 14,8 5,13.2"` in `0 0 16 16`)
 * shifted +16.67% rightward so its centroid sits dead-center at `(8, 8)`.
 */
const CardPlayIcon: React.FC = () => (
  <span className={cx(styles, 'story-card-play-disc')} aria-hidden="true">
    <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <polygon points="5,2.8 14,8 5,13.2" />
    </svg>
  </span>
);

function formatStoryCountAnnouncement(count: number, format: StoryFormatFilter, query: string): string {
  const trimmed = query.trim();
  if (count === 0) {
    return trimmed ? `No family stories match ${trimmed}.` : 'No family stories found.';
  }
  const noun = count === 1 ? 'family story' : 'family stories';
  const formatSuffix = format === 'all' ? '' : ` in ${formatStoryFormatLabel(format)}`;
  const querySuffix = trimmed ? ` matching ${trimmed}` : '';
  return `${count} ${noun}${formatSuffix}${querySuffix}.`;
}

export const StoriesIndexPage: React.FC = () => {
  const { client, basePath, pageTitle, pageDescription } = useStoriesPlugin();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputId = useId();

  const [stories, setStories] = useState<readonly StoryManifestEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const { message: statusAnnouncement, announce: announceStatus } = useStatusAnnouncement({
    debounceMs: 250,
  });

  const activeFormat = parseStoryFormatFilter(searchParams.get('format'));
  const query = searchParams.get('q') ?? '';

  const storiesWithLocalDrafts = useMemo(
    () =>
      stories.map((story) => {
        const stored = loadStoredStoryDraft(story.slug);
        if (!stored) {
          return story;
        }
        return {
          ...story,
          title: stored.title.trim() || story.title,
          summary: stored.summary.trim() || story.summary,
        };
      }),
    [stories]
  );

  const updateUrlFilters = useCallback(
    (updates: { readonly format?: StoryFormatFilter; readonly q?: string }) => {
      const next = new URLSearchParams(searchParams);
      const nextFormat = updates.format !== undefined ? updates.format : activeFormat;
      const nextQuery = updates.q !== undefined ? updates.q : query;
      if (updates.format !== undefined) {
        if (updates.format === 'all') {
          next.delete('format');
        } else {
          next.set('format', updates.format);
        }
      }
      if (updates.q !== undefined) {
        if (updates.q.trim().length > 0) {
          next.set('q', updates.q);
        } else {
          next.delete('q');
        }
      }
      setSearchParams(next, { replace: true });
      if (!loading) {
        const nextFiltered = filterStorySummaries(storiesWithLocalDrafts, {
          format: nextFormat,
          query: nextQuery,
        });
        const isFormatClickOnly = updates.format !== undefined && updates.q === undefined;
        announceStatus(formatStoryCountAnnouncement(nextFiltered.length, nextFormat, nextQuery), {
          immediate: isFormatClickOnly,
        });
      }
    },
    [activeFormat, announceStatus, loading, query, searchParams, setSearchParams, storiesWithLocalDrafts]
  );

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    announceStatus('Loading family stories…', { immediate: true });
    void client
      .listStories({ signal: controller.signal })
      .then((items) => {
        if (!cancelled) {
          setStories(items);
          setLoading(false);
          const count = items.length;
          announceStatus(
            count === 0
              ? 'No family stories found.'
              : `${count} ${count === 1 ? 'family story' : 'family stories'} loaded.`
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStories([]);
          setLoading(false);
          announceStatus('No family stories found.');
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [announceStatus, client]);

  const filtered = useMemo(
    () => filterStorySummaries(storiesWithLocalDrafts, { format: activeFormat, query }),
    [storiesWithLocalDrafts, activeFormat, query]
  );

  const hasQuery = query.trim().length > 0;

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" tabIndex={-1} className={cx(styles, 'stories-page')}>
        <header className={cx(styles, 'stories-header')}>
          <h1 className={cx(styles, 'stories-title')}>{pageTitle}</h1>
          <p className={cx(styles, 'stories-subtitle')}>{pageDescription}</p>
        </header>

        <div className={cx(styles, 'stories-toolbar')}>
          <div
            className={cx(styles, 'stories-filter-row')}
            role="group"
            aria-label="Filter stories by format"
          >
            {FORMAT_FILTERS.map((item) => {
              const active = activeFormat === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateUrlFilters({ format: item.value })}
                  className={cx(
                    styles,
                    active ? 'stories-filter-btn stories-filter-btn-active' : 'stories-filter-btn'
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {(stories.length > 0 || hasQuery) && (
            <div className={cx(styles, 'stories-search-wrap')}>
              <input
                id={searchInputId}
                type="search"
                value={query}
                aria-label="Search family stories"
                placeholder="Search stories by title or person…"
                className={cx(styles, 'stories-search-input')}
                onChange={(e) => {
                  updateUrlFilters({ q: e.target.value });
                }}
              />
            </div>
          )}
        </div>

        {loading ? (
          <p className={cx(styles, 'stories-subtitle')}>Loading family stories…</p>
        ) : filtered.length === 0 ? (
          <ArchivalEmptyState
            title="No family stories found"
            description={
              hasQuery
                ? `No stories match \u201C${query.trim()}\u201D. Try clearing your search or choosing All Formats.`
                : activeFormat === 'all'
                  ? 'No family stories have been published yet. Published documentaries, scroll chapters, and journey maps will appear here.'
                  : `No ${formatStoryFormatLabel(activeFormat)} stories have been published yet.`
            }
            action={
              hasQuery ? (
                <button
                  type="button"
                  className={cx(styles, 'player-btn')}
                  onClick={() => updateUrlFilters({ format: 'all', q: '' })}
                >
                  Clear search
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className={cx(styles, 'story-slot-grid')}>
            {filtered.map((story) => {
              const duration = formatStoryDurationLabel(story.durationMs);
              const hasDraft = hasStoredStoryDraft(story.slug);
              const metaParts = [
                `${story.beatCount}\u00A0${story.beatCount === 1 ? 'beat' : 'beats'}`,
                duration || undefined,
                `${story.citationCount}\u00A0${story.citationCount === 1 ? 'source' : 'sources'}`,
              ].filter(Boolean);
              return (
                <Link
                  key={story.id}
                  to={`${basePath}/${encodeURIComponent(story.slug)}`}
                  className={cx(styles, 'story-card')}
                >
                  <span className={cx(styles, 'story-card-top')}>
                    <span className={cx(styles, 'story-card-badges')}>
                      <span className={cx(styles, 'story-format-badge')}>
                        {formatStoryFormatLabel(story.format)}
                      </span>
                      {hasDraft && <span className={cx(styles, 'story-draft-badge')}>Draft</span>}
                    </span>
                    <span className={cx(styles, 'story-meta')}>{metaParts.join(' · ')}</span>
                  </span>
                  <span className={cx(styles, 'story-card-title')}>{story.title}</span>
                  <p className={cx(styles, 'story-card-summary')}>{story.summary}</p>
                  <span className={cx(styles, 'story-card-cta')}>
                    {story.format === 'documentary' ? <CardPlayIcon /> : null}
                    <span>{story.personName ? `About ${story.personName} · Open →` : 'Open story →'}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        )}
        <StatusAnnouncer message={statusAnnouncement} politeness="polite" />
      </main>
      <KinloomFooter />
    </div>
  );
};
