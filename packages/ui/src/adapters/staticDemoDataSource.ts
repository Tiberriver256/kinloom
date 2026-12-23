import type {
  ArchiveBundle,
  ArchiveCapabilities,
  ArchiveDataSource,
  ArchiveSessionState,
  MediaChecklistItem,
  OnboardingSessionResponse,
  ReadingsBundle,
  StaticFeedConfig,
} from '@kinloom/core';
import {
  createDefaultOnboardingSessionResponse,
  tryValidateArchiveBundle,
  tryValidateMediaChecklistItems,
  tryValidateReadingsBundle,
} from '@kinloom/core';
import { trackedImport } from '../lib/trackedImport.js';

declare global {
  var __KINLOOM_ARCHIVE_PROMISE__: Promise<Response> | null | undefined;
}

const STATIC_ANONYMOUS_SESSION: ArchiveSessionState = {
  authenticated: false,
  principal_kind: 'anonymous',
};

export const STATIC_READONLY_CAPABILITIES: ArchiveCapabilities = {
  canEdit: false,
  canUploadMedia: false,
  hasRevisionHistory: false,
  hasTalk: false,
  canManageSite: false,
  canCreateInvites: false,
};

function normalizeBaseUrl(raw?: string): string {
  const envBase = typeof import.meta !== 'undefined' ? import.meta.env?.BASE_URL : undefined;
  const fallback = raw || envBase || '/';
  return fallback.endsWith('/') ? fallback : `${fallback}/`;
}

function normalizeCanonicalPathPrefix(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

function resolveStaticFeedBaseUrl(baseUrl: string, canonicalUrl?: string | null): string {
  const trimmedCanonical = canonicalUrl?.trim();
  if (trimmedCanonical) {
    try {
      const parsed = new URL(trimmedCanonical);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0) {
        const canonicalPath = normalizeCanonicalPathPrefix(parsed.pathname);
        const pathPrefix = canonicalPath === '/' && baseUrl !== '/' ? baseUrl : canonicalPath;
        return `${parsed.origin}${pathPrefix}`;
      }
    } catch {
      // Fall back to runtime window origin below.
    }
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    return `${window.location.origin}${baseUrl}`;
  }
  return `https://archive.example.org${baseUrl}`;
}

function readDocumentRssFeedHref(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const link = document.querySelector<HTMLLinkElement>(
    'link[rel~="alternate"][type="application/rss+xml"][href]'
  );
  const href = link?.getAttribute('href')?.trim();
  if (href && /^https?:\/\//i.test(href)) {
    return href;
  }
  return null;
}

export interface StaticDemoFeedOptions {
  readonly calendar?: boolean | undefined;
  readonly podcast?: boolean | undefined;
}

/**
 * Read-only ArchiveDataSource for static deployments (examples/demo and GitHub Pages).
 */
export class StaticDemoDataSource implements ArchiveDataSource {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly staticFeeds: StaticDemoFeedOptions | undefined;

  constructor(baseUrl?: string, fetchImpl: typeof fetch = fetch, staticFeeds?: StaticDemoFeedOptions) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.fetchImpl = fetchImpl;
    this.staticFeeds = staticFeeds;
  }

  async loadArchive(): Promise<{
    bundle: ArchiveBundle;
    etag: string | null;
    notModified: boolean;
  }> {
    const preloaded = globalThis.__KINLOOM_ARCHIVE_PROMISE__;
    let res: Response | null = null;
    if (preloaded) {
      globalThis.__KINLOOM_ARCHIVE_PROMISE__ = null;
      try {
        const candidate = await preloaded;
        if (candidate.ok) {
          res = candidate;
        }
      } catch {
        res = null;
      }
    }
    if (!res) {
      res = await this.fetchImpl(`${this.baseUrl}data/archive.json`);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading archive.json`);
    }
    const raw: unknown = await res.json();
    const fast = tryValidateArchiveBundle(raw);
    if (fast !== null) {
      return {
        bundle: fast,
        etag: res.headers.get('etag'),
        notModified: false,
      };
    }
    const { ArchiveBundleSchema } = await trackedImport(() => import('@kinloom/core/schemas/bundle-lazy'));
    const bundle = ArchiveBundleSchema.parse(raw);
    return {
      bundle,
      etag: res.headers.get('etag'),
      notModified: false,
    };
  }

  async loadReadings(): Promise<ReadingsBundle | null> {
    const res = await this.fetchImpl(`${this.baseUrl}data/readings.json`);
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading readings.json`);
    }
    const raw: unknown = await res.json();
    const fast = tryValidateReadingsBundle(raw);
    if (fast !== null) {
      return fast;
    }
    const { ReadingsBundleSchema } = await trackedImport(() => import('@kinloom/core/schemas/bundle-lazy'));
    return ReadingsBundleSchema.parse(raw);
  }

  async loadMediaChecklist(): Promise<MediaChecklistItem[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}data/media-checklist.json`);
    } catch {
      return [];
    }
    if (!res.ok) {
      return [];
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      return [];
    }
    if (typeof raw !== 'object' || raw === null || !('items' in raw) || !Array.isArray(raw.items)) {
      throw new Error('Invalid media-checklist.json payload: expected object with items array');
    }
    const fast = tryValidateMediaChecklistItems(raw.items);
    if (fast !== null) {
      return fast;
    }
    const { MediaChecklistItemSchema } = await trackedImport(
      () => import('@kinloom/core/schemas/bundle-lazy')
    );
    return raw.items.map((item) => MediaChecklistItemSchema.parse(item));
  }

  async getSession(): Promise<{
    session: ArchiveSessionState;
    capabilities: ArchiveCapabilities;
  }> {
    return {
      session: { ...STATIC_ANONYMOUS_SESSION },
      capabilities: { ...STATIC_READONLY_CAPABILITIES },
    };
  }

  async getOnboardingState(): Promise<OnboardingSessionResponse> {
    return createDefaultOnboardingSessionResponse();
  }

  getStaticFeeds(options?: { readonly canonicalUrl?: string | null | undefined }): StaticFeedConfig {
    const resolvedBase = resolveStaticFeedBaseUrl(this.baseUrl, options?.canonicalUrl);
    const calendarUrl = this.staticFeeds?.calendar === false ? null : `${resolvedBase}calendar.ics`;
    const podcastUrl =
      this.staticFeeds?.podcast === false
        ? null
        : (readDocumentRssFeedHref() ?? `${resolvedBase}podcast.xml`);
    return {
      calendarUrl,
      podcastUrl,
    };
  }
}

export function createStaticArchiveDataSource(
  baseUrl?: string,
  fetchImpl?: typeof fetch,
  staticFeeds?: StaticDemoFeedOptions
): ArchiveDataSource {
  return new StaticDemoDataSource(baseUrl, fetchImpl, staticFeeds);
}
