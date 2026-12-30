import type { StoryManifestEntry } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArchivalEmptyState } from '../../components/ArchivalPrimitives.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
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
import {
  formatStoryUnitCount,
  isStoryDraftStorageKey,
  loadStoredStoryDraft,
  STORY_DRAFT_CHANGE_EVENT,
} from './storyDraftHelpers.js';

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

export const StoriesIndexPage: React.FC = () => {
  const { client, basePath, pageTitle, pageDescription } = useStoriesPlugin();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputId = useId();

  const [stories, setStories] = useState<readonly StoryManifestEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [draftRevision, setDraftRevision] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const bumpRevision = (): void => {
      setDraftRevision((prev) => prev + 1);
    };
    const handleStorage = (event: StorageEvent): void => {
      if (isStoryDraftStorageKey(event.key)) {
        bumpRevision();
      }
    };
    window.addEventListener(STORY_DRAFT_CHANGE_EVENT, bumpRevision);
    window.addEventListener('focus', bumpRevision);
    window.addEventListener('storage', handleStorage);
    return (): void => {
      window.removeEventListener(STORY_DRAFT_CHANGE_EVENT, bumpRevision);
      window.removeEventListener('focus', bumpRevision);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const activeFormat = parseStoryFormatFilter(searchParams.get('format'));
  const query = searchParams.get('q') ?? '';

  const updateUrlFilters = useCallback(
    (updates: { readonly format?: StoryFormatFilter; readonly q?: string }) => {
      const next = new URLSearchParams(searchParams);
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
    },
    [searchParams, setSearchParams]
  );

  useEffect(() => {
    void reloadNonce;
    const controller = new AbortController();
    let cancelled = false;
    void client
      .listStories({ signal: controller.signal })
      .then((items) => {
        if (!cancelled) {
          setStories(items);
          setLoadError(null);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStories([]);
          setLoadError(err instanceof Error ? err.message : 'Unable to load family stories right now.');
          setLoading(false);
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, reloadNonce]);

  const { storiesWithLocalDrafts, draftSlugs } = useMemo(() => {
    void draftRevision;
    const slugs = new Set<string>();
    const merged = stories.map((story) => {
      const stored = loadStoredStoryDraft(story.slug);
      if (!stored) {
        return story;
      }
      slugs.add(story.slug);
      return {
        ...story,
        title: stored.title.trim() || story.title,
        summary: stored.summary.trim() || story.summary,
      };
    });
    return { storiesWithLocalDrafts: merged, draftSlugs: slugs };
  }, [stories, draftRevision]);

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
        ) : loadError ? (
          <ArchivalEmptyState
            title="Unable to load family stories"
            description={loadError}
            action={
              <button
                type="button"
                className={cx(styles, 'player-btn')}
                onClick={() => {
                  setLoading(true);
                  setLoadError(null);
                  setReloadNonce((n) => n + 1);
                }}
              >
                Try again
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          <ArchivalEmptyState
            title={hasQuery ? 'No family stories found' : 'No family stories available'}
            description={
              hasQuery
                ? `No stories match \u201C${query.trim()}\u201D. Clear your search or choose All Formats.`
                : activeFormat === 'all'
                  ? 'No stories are published yet, or the archive could not load them. Refresh to try again.'
                  : `No ${formatStoryFormatLabel(activeFormat)} stories are available yet.`
            }
            action={
              hasQuery ? (
                <button
                  type="button"
                  className={cx(styles, 'player-btn')}
                  onClick={() => updateUrlFilters({ format: 'all', q: '' })}
                >
                  {activeFormat === 'all' ? 'Clear search' : 'Clear search & filters'}
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className={cx(styles, 'story-slot-grid')}>
            {filtered.map((story) => {
              const duration = formatStoryDurationLabel(story.durationMs);
              const hasDraft = draftSlugs.has(story.slug);
              const metaParts = [
                formatStoryUnitCount(story.format, story.beatCount),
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
                      {hasDraft && <span className={cx(styles, 'story-draft-badge')}>Tab Preview</span>}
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
      </main>
      <KinloomFooter />
    </div>
  );
};
