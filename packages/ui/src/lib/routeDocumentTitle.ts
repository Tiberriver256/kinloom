import type { Person, Place } from '@kinloom/core';
import { KINLOOM_VOCABULARY } from './vocabulary.js';

export interface RouteDocumentTitleParams {
  readonly pathname: string;
  readonly siteTitle: string;
  readonly loading: boolean;
  readonly peopleBySlug: ReadonlyMap<string, Person>;
  readonly placesBySlug: ReadonlyMap<string, Place>;
}

const STATIC_ROUTE_LABELS: Readonly<Record<string, string>> = {
  '/places': KINLOOM_VOCABULARY.nav.places,
  '/time': KINLOOM_VOCABULARY.nav.time,
  '/tree': KINLOOM_VOCABULARY.tree.pageTitleSuffix,
  '/map': KINLOOM_VOCABULARY.map.title,
  '/kinship': KINLOOM_VOCABULARY.kinship.heading,
  '/evidence': KINLOOM_VOCABULARY.evidence.heading,
  '/changes': KINLOOM_VOCABULARY.nav.recentChanges,
  '/admin': KINLOOM_VOCABULARY.nav.siteSettings,
};

function decodeRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function formatDocumentTitle(pageLabel: string, trimmedSiteTitle: string): string {
  return trimmedSiteTitle ? `${pageLabel} — ${trimmedSiteTitle}` : pageLabel;
}

export function resolveRouteDocumentTitle({
  pathname,
  siteTitle,
  loading,
  peopleBySlug,
  placesBySlug,
}: RouteDocumentTitleParams): string | null {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
  const trimmedSiteTitle = siteTitle.trim();

  if (normalizedPath === '/' || normalizedPath === '/people') {
    return trimmedSiteTitle || null;
  }

  const staticLabel = STATIC_ROUTE_LABELS[normalizedPath];
  if (staticLabel) {
    return formatDocumentTitle(staticLabel, trimmedSiteTitle);
  }

  const personMatch = /^\/person\/([^/]+)$/.exec(normalizedPath);
  if (personMatch?.[1]) {
    const slug = decodeRouteSegment(personMatch[1]);
    const person = peopleBySlug.get(slug);
    const label =
      person?.full_name.trim() ||
      (loading ? KINLOOM_VOCABULARY.nav.people : KINLOOM_VOCABULARY.person.notFoundHeading);
    return formatDocumentTitle(label, trimmedSiteTitle);
  }

  const placeMatch = /^\/place\/([^/]+)$/.exec(normalizedPath);
  if (placeMatch?.[1]) {
    const slug = decodeRouteSegment(placeMatch[1]);
    const place = placesBySlug.get(slug);
    const label =
      place?.full_name.trim() ||
      place?.name.trim() ||
      (loading ? KINLOOM_VOCABULARY.nav.places : KINLOOM_VOCABULARY.place.notFoundHeading);
    return formatDocumentTitle(label, trimmedSiteTitle);
  }

  return null;
}
