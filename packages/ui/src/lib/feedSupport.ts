import type { ArchiveDataSource } from '@kinloom/core';

export interface CalendarFeedSupport {
  readonly supportsCalendarFeeds: boolean;
  readonly isStaticCalendarFeed: boolean;
  readonly staticCalendarUrl: string | null;
}

export interface PodcastFeedSupport {
  readonly supportsPodcastFeeds: boolean;
  readonly isStaticPodcastFeed: boolean;
  readonly staticPodcastUrl: string | null;
}

/**
 * Resolves whether the active archive data source supports subscribable calendar feeds
 * via live tokenized endpoints (`getCalendarToken`) or pre-rendered static `/calendar.ics` files.
 */
export function resolveCalendarFeedSupport(
  dataSource: ArchiveDataSource | null | undefined,
  canonicalUrl?: string | null | undefined
): CalendarFeedSupport {
  if (!dataSource) {
    return {
      supportsCalendarFeeds: false,
      isStaticCalendarFeed: false,
      staticCalendarUrl: null,
    };
  }
  if (dataSource.getCalendarToken) {
    return {
      supportsCalendarFeeds: true,
      isStaticCalendarFeed: false,
      staticCalendarUrl: null,
    };
  }
  const staticCalendarUrl = dataSource.getStaticFeeds?.({ canonicalUrl }).calendarUrl?.trim() || null;
  return {
    supportsCalendarFeeds: Boolean(staticCalendarUrl),
    isStaticCalendarFeed: Boolean(staticCalendarUrl),
    staticCalendarUrl,
  };
}

/**
 * Resolves whether the active archive data source supports subscribable podcast feeds
 * via live tokenized endpoints (`getPodcastToken`) or pre-rendered static `/podcast.xml` files.
 */
export function resolvePodcastFeedSupport(
  dataSource: ArchiveDataSource | null | undefined,
  canonicalUrl?: string | null | undefined
): PodcastFeedSupport {
  if (!dataSource) {
    return {
      supportsPodcastFeeds: false,
      isStaticPodcastFeed: false,
      staticPodcastUrl: null,
    };
  }
  if (dataSource.getPodcastToken) {
    return {
      supportsPodcastFeeds: true,
      isStaticPodcastFeed: false,
      staticPodcastUrl: null,
    };
  }
  const staticPodcastUrl = dataSource.getStaticFeeds?.({ canonicalUrl }).podcastUrl?.trim() || null;
  return {
    supportsPodcastFeeds: Boolean(staticPodcastUrl),
    isStaticPodcastFeed: Boolean(staticPodcastUrl),
    staticPodcastUrl,
  };
}
