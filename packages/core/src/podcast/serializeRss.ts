/**
 * Pure RSS 2.0 + iTunes + Podcast Index XML serializer for Kinloom family podcasts.
 *
 * @remarks
 * Always emits `<podcast:locked>yes</podcast:locked>` and `<itunes:block>yes</itunes:block>`
 * so private and family archives are never scraped or indexed by public podcast directories.
 */

import type { PodcastEpisode } from './extractEpisodes.js';

export interface PodcastFeedUrlBuilders {
  readonly buildEnclosureUrl?: (params: {
    readonly siteOrigin: string;
    readonly mediaKey: string;
    readonly token?: string | null | undefined;
  }) => string;
  readonly buildEpisodeArtworkUrl?: (params: {
    readonly siteOrigin: string;
    readonly mediaKey: string;
    readonly token?: string | null | undefined;
  }) => string;
  readonly buildChaptersUrl?: (params: {
    readonly siteOrigin: string;
    readonly episodeId: string;
    readonly token?: string | null | undefined;
  }) => string;
  readonly buildTranscriptUrl?: (params: {
    readonly siteOrigin: string;
    readonly episodeId: string;
    readonly format: 'vtt' | 'plain';
    readonly token?: string | null | undefined;
  }) => string;
  readonly buildItemLink?: (params: {
    readonly siteOrigin: string;
    readonly canonicalPath: string;
  }) => string;
}

export interface SerializePodcastFeedOptions {
  readonly title: string;
  readonly description: string;
  readonly siteOrigin: string;
  readonly selfFeedUrl: string;
  readonly author?: string | undefined;
  readonly language?: string | undefined;
  readonly buildDate?: Date | undefined;
  /** Optional capability token appended to each `/api/podcast/...` tokenized URL. */
  readonly token?: string | null | undefined;
  /** Optional square cover artwork URL emitted as `<itunes:image>` and `<image>` at the channel level. */
  readonly artworkUrl?: string | null | undefined;
  /** Optional iTunes top-level category (defaults to `History`). */
  readonly category?: string | undefined;
  /** Optional iTunes subcategory nested inside the top-level `<itunes:category>`. */
  readonly subcategory?: string | undefined;
  /** Optional URL builder overrides (defaults to live `/api/podcast/...` routes). */
  readonly urlBuilders?: PodcastFeedUrlBuilders | undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip illegal XML 1.0 control characters before emitting RSS
const XML_ILLEGAL_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function escapeXml(value: string): string {
  return value
    .replace(XML_ILLEGAL_CONTROL_RE, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function stripTrailingSlashes(value: string): string {
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

function encodeMediaKeyPath(mediaKey: string): string {
  return mediaKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Formats a duration in seconds as `HH:MM:SS` or `MM:SS` for `<itunes:duration>`.
 */
export function formatItunesDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${minutes}:${pad(secs)}`;
}

function formatRfc2822Date(date: Date): string {
  return date.toUTCString();
}

function resolveEpisodePubDate(pubDateIso: string | null, fallbackDate: Date): string {
  if (pubDateIso) {
    const parsed = new Date(pubDateIso);
    if (!Number.isNaN(parsed.getTime())) {
      return formatRfc2822Date(parsed);
    }
  }
  return formatRfc2822Date(fallbackDate);
}

export function buildPodcastEnclosureUrl(params: {
  readonly siteOrigin: string;
  readonly mediaKey: string;
  readonly token?: string | null | undefined;
}): string {
  const cleanOrigin = stripTrailingSlashes(params.siteOrigin);
  const encodedPath = encodeMediaKeyPath(params.mediaKey);
  const baseUrl = `${cleanOrigin}/api/podcast/audio/${encodedPath}`;
  const trimmedToken = params.token?.trim();
  if (trimmedToken) {
    return `${baseUrl}?token=${encodeURIComponent(trimmedToken)}`;
  }
  return baseUrl;
}

export function buildPodcastArtworkUrl(params: {
  readonly siteOrigin: string;
  readonly token?: string | null | undefined;
}): string {
  const cleanOrigin = stripTrailingSlashes(params.siteOrigin);
  const baseUrl = `${cleanOrigin}/api/podcast/artwork.png`;
  const trimmedToken = params.token?.trim();
  if (trimmedToken) {
    return `${baseUrl}?token=${encodeURIComponent(trimmedToken)}`;
  }
  return baseUrl;
}

export function buildPodcastEpisodeArtworkUrl(params: {
  readonly siteOrigin: string;
  readonly mediaKey: string;
  readonly token?: string | null | undefined;
}): string {
  const cleanOrigin = stripTrailingSlashes(params.siteOrigin);
  const encodedPath = encodeMediaKeyPath(params.mediaKey);
  const baseUrl = `${cleanOrigin}/api/podcast/image/${encodedPath}`;
  const trimmedToken = params.token?.trim();
  if (trimmedToken) {
    return `${baseUrl}?token=${encodeURIComponent(trimmedToken)}`;
  }
  return baseUrl;
}

export function buildPodcastChaptersUrl(params: {
  readonly siteOrigin: string;
  readonly episodeId: string;
  readonly token?: string | null | undefined;
}): string {
  const cleanOrigin = stripTrailingSlashes(params.siteOrigin);
  const baseUrl = `${cleanOrigin}/api/podcast/chapters/${encodeURIComponent(params.episodeId)}.json`;
  const trimmedToken = params.token?.trim();
  if (trimmedToken) {
    return `${baseUrl}?token=${encodeURIComponent(trimmedToken)}`;
  }
  return baseUrl;
}

export function buildPodcastTranscriptUrl(params: {
  readonly siteOrigin: string;
  readonly episodeId: string;
  readonly format: 'vtt' | 'plain';
  readonly token?: string | null | undefined;
}): string {
  const cleanOrigin = stripTrailingSlashes(params.siteOrigin);
  const ext = params.format === 'vtt' ? 'vtt' : 'txt';
  const baseUrl = `${cleanOrigin}/api/podcast/transcript/${encodeURIComponent(params.episodeId)}.${ext}`;
  const trimmedToken = params.token?.trim();
  if (trimmedToken) {
    return `${baseUrl}?token=${encodeURIComponent(trimmedToken)}`;
  }
  return baseUrl;
}

/**
 * Serializes extracted {@link PodcastEpisode} records into a standards-compliant
 * RSS 2.0 + iTunes + Podcast Index XML document.
 */
export function serializePodcastFeedXml(
  episodes: readonly PodcastEpisode[],
  options: SerializePodcastFeedOptions
): string {
  const cleanOrigin = stripTrailingSlashes(options.siteOrigin);
  const buildDate = options.buildDate ?? new Date();
  const language = options.language?.trim() || 'en';
  const author = options.author?.trim() || options.title.trim();
  const channelArtworkUrl = options.artworkUrl?.trim() || null;
  const category = options.category?.trim() || 'History';
  const subcategory = options.subcategory?.trim() || null;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeXml(options.title)}</title>`,
    `    <link>${escapeXml(cleanOrigin)}</link>`,
    `    <description>${escapeXml(options.description)}</description>`,
    `    <language>${escapeXml(language)}</language>`,
    `    <lastBuildDate>${escapeXml(formatRfc2822Date(buildDate))}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(options.selfFeedUrl)}" rel="self" type="application/rss+xml" />`,
    '    <podcast:locked>yes</podcast:locked>',
    '    <itunes:block>yes</itunes:block>',
    `    <itunes:author>${escapeXml(author)}</itunes:author>`,
    '    <itunes:explicit>false</itunes:explicit>',
  ];

  if (subcategory) {
    lines.push(`    <itunes:category text="${escapeXml(category)}">`);
    lines.push(`      <itunes:category text="${escapeXml(subcategory)}" />`);
    lines.push('    </itunes:category>');
  } else {
    lines.push(`    <itunes:category text="${escapeXml(category)}" />`);
  }

  if (channelArtworkUrl) {
    lines.push(`    <itunes:image href="${escapeXml(channelArtworkUrl)}" />`);
    lines.push('    <image>');
    lines.push(`      <url>${escapeXml(channelArtworkUrl)}</url>`);
    lines.push(`      <title>${escapeXml(options.title)}</title>`);
    lines.push(`      <link>${escapeXml(cleanOrigin)}</link>`);
    lines.push('    </image>');
  }

  const enclosureUrlBuilder = options.urlBuilders?.buildEnclosureUrl ?? buildPodcastEnclosureUrl;
  const episodeArtworkUrlBuilder =
    options.urlBuilders?.buildEpisodeArtworkUrl ?? buildPodcastEpisodeArtworkUrl;
  const chaptersUrlBuilder = options.urlBuilders?.buildChaptersUrl ?? buildPodcastChaptersUrl;
  const transcriptUrlBuilder = options.urlBuilders?.buildTranscriptUrl ?? buildPodcastTranscriptUrl;
  const itemLinkBuilder = options.urlBuilders?.buildItemLink;

  for (const episode of episodes) {
    const enclosureUrl = enclosureUrlBuilder({
      siteOrigin: cleanOrigin,
      mediaKey: episode.mediaKey,
      token: options.token,
    });
    const itemLink = itemLinkBuilder
      ? itemLinkBuilder({ siteOrigin: cleanOrigin, canonicalPath: episode.canonicalPath })
      : `${cleanOrigin}${episode.canonicalPath}`;
    const pubDate = resolveEpisodePubDate(episode.pubDateIso, buildDate);
    const itemArtworkUrl =
      episode.artworkUrl?.trim() ||
      (episode.artworkMediaKey
        ? episodeArtworkUrlBuilder({
            siteOrigin: cleanOrigin,
            mediaKey: episode.artworkMediaKey,
            token: options.token,
          })
        : null);

    lines.push('    <item>');
    lines.push(`      <title>${escapeXml(episode.title)}</title>`);
    lines.push(`      <description>${escapeXml(episode.description)}</description>`);
    lines.push(`      <link>${escapeXml(itemLink)}</link>`);
    lines.push(`      <guid isPermaLink="false">${escapeXml(episode.guid)}</guid>`);
    lines.push(`      <pubDate>${escapeXml(pubDate)}</pubDate>`);
    lines.push(
      `      <enclosure url="${escapeXml(enclosureUrl)}" length="${String(episode.sizeBytes)}" type="${escapeXml(episode.mimeType)}" />`
    );
    if (episode.durationSeconds !== null) {
      lines.push(
        `      <itunes:duration>${escapeXml(formatItunesDuration(episode.durationSeconds))}</itunes:duration>`
      );
    }
    if (episode.author) {
      lines.push(`      <itunes:author>${escapeXml(episode.author)}</itunes:author>`);
    }
    if (itemArtworkUrl) {
      lines.push(`      <itunes:image href="${escapeXml(itemArtworkUrl)}" />`);
    }
    if (episode.hasChapters) {
      const chaptersUrl = chaptersUrlBuilder({
        siteOrigin: cleanOrigin,
        episodeId: episode.narrativeId,
        token: options.token,
      });
      if (chaptersUrl) {
        lines.push(
          `      <podcast:chapters url="${escapeXml(chaptersUrl)}" type="application/json+chapters" />`
        );
      }
    }
    if (episode.transcriptFormat) {
      const transcriptUrl = transcriptUrlBuilder({
        siteOrigin: cleanOrigin,
        episodeId: episode.narrativeId,
        format: episode.transcriptFormat,
        token: options.token,
      });
      if (transcriptUrl) {
        const transcriptType = episode.transcriptFormat === 'vtt' ? 'text/vtt' : 'text/plain';
        lines.push(`      <podcast:transcript url="${escapeXml(transcriptUrl)}" type="${transcriptType}" />`);
      }
    }
    lines.push('    </item>');
  }

  lines.push('  </channel>');
  lines.push('</rss>');
  lines.push('');

  return lines.join('\n');
}
