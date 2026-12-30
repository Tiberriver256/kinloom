import type { ArchiveBundle, KinloomSiteConfig, SearchResultKind } from '@kinloom/core';
import type React from 'react';

export const RESULT_GROUP_ORDER: readonly SearchResultKind[] = ['person', 'place', 'event', 'reading'];

export interface HighlightMatcher {
  readonly regex: RegExp;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeEllipsis(text: string): string {
  return text.includes('...') ? text.replaceAll('...', '…') : text;
}

export function normalizeSouthernCoordinateSubtitle(text: string): string {
  return text.replace(/-(\d+(?:\.\d+)?)°N/g, '$1°S');
}

export function compileHighlightMatcher(rawQuery: string): HighlightMatcher | null {
  const normalizedQuery = rawQuery.trim().replace(/\s+/g, ' ');
  if (normalizedQuery.length < 2) {
    return null;
  }
  const longTerms = normalizedQuery.split(' ').filter((t) => t.length >= 2);
  const terms = longTerms.length > 0 ? longTerms : [normalizedQuery];
  return {
    regex: new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi'),
  };
}

export function renderHighlightedTextWithMatcher(
  rawText: string,
  matcher: HighlightMatcher | null,
  markClassName: string
): React.ReactNode {
  const text = normalizeEllipsis(rawText);
  if (!matcher) {
    return text;
  }
  const parts = text.split(matcher.regex);
  if (parts.length <= 1) {
    return text;
  }
  let offset = 0;
  return parts.map((part, idx) => {
    const start = offset;
    offset += part.length;
    if ((idx & 1) === 1) {
      return (
        <mark key={`m-${start}-${part}`} className={markClassName}>
          {part}
        </mark>
      );
    }
    return part;
  });
}

export function renderHighlightedText(
  rawText: string,
  rawQuery: string,
  markClassName: string
): React.ReactNode {
  return renderHighlightedTextWithMatcher(rawText, compileHighlightMatcher(rawQuery), markClassName);
}

export function buildQuickQueries(
  bundle: ArchiveBundle | null,
  anchorYears: KinloomSiteConfig['anchorYears']
): string[] {
  const suggestions: string[] = [];
  const seen = new Set<string>();
  const add = (label: string | undefined): void => {
    const trimmed = label?.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    suggestions.push(trimmed);
  };

  if (bundle) {
    const topPeople = [...bundle.people]
      .filter((p) => !(p.is_living && p.full_name === 'Living'))
      .toSorted((a, b) => b.event_count - a.event_count)
      .slice(0, 3);
    for (const p of topPeople) {
      add(p.full_name);
    }

    const topPlaces = bundle.places
      .filter((pl) => pl.place_type === 'town' || pl.place_type === 'county')
      .slice(0, 2);
    for (const pl of topPlaces) {
      add(pl.name);
    }
  }

  add(anchorYears?.[0]?.label);
  return suggestions.slice(0, 6);
}

export function buildLiveCountAnnouncement(
  searchable: boolean,
  resultsLength: number,
  trimmedQuery: string
): string {
  if (!searchable) {
    return '';
  }
  if (resultsLength === 0) {
    return `No results for ${trimmedQuery}`;
  }
  return `${resultsLength} matching ${resultsLength === 1 ? 'result' : 'results'} for ${trimmedQuery}`;
}

export function buildFooterCountLabel(
  searchable: boolean,
  resultsLength: number,
  hasReadings: boolean,
  totalSourcePages: number,
  trimmedQueryLength = 0
): string {
  if (searchable) {
    return resultsLength === 0
      ? 'No matching results'
      : `${resultsLength} ${resultsLength === 1 ? 'result' : 'results'}`;
  }
  if (trimmedQueryLength === 1) {
    return 'Type at least 2 characters to search';
  }
  return hasReadings && totalSourcePages > 0
    ? `${totalSourcePages} source pages searchable`
    : 'Type to search · Esc to close';
}
