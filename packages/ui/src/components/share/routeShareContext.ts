import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { findKinshipPath, parseTimeYearParam, pickDefaultSnapshotYear } from '@kinloom/core';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import {
  formatTreeLabelWithSuffix,
  KINLOOM_VOCABULARY,
  normalizeFamilyPrefix,
} from '../../lib/vocabulary.js';
import { formatKinshipShareSubject, type ShareContentKind } from '../shareHelpers.js';

export interface SharePageContext {
  readonly targetPath: string;
  readonly pageTitle?: string;
  readonly shareKind?: ShareContentKind;
  readonly isLiving: boolean;
}

export interface ResolveSharePageContextOptions {
  readonly siteConfig?: ArchiveDataContextValue['siteConfig'] | null | undefined;
  readonly documentTitle?: string | null | undefined;
}

function decodeRouteSlug(rawSlug: string): string | null {
  try {
    return decodeURIComponent(rawSlug);
  } catch {
    return null;
  }
}

function isLivingOrRedactedPerson(person: Person | null | undefined): boolean {
  return Boolean(person && (person.is_living || isRedactedLivingPlaceholder(person)));
}

function resolvePersonByKey(
  key: string | null | undefined,
  peopleBySlug: ReadonlyMap<string, Person>,
  peopleById?: ReadonlyMap<string, Person>
): Person | undefined {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    return undefined;
  }
  return peopleBySlug.get(trimmed) ?? peopleById?.get(trimmed);
}

function resolvePlaceByKey(
  key: string | null | undefined,
  placesBySlug: ReadonlyMap<string, Place>,
  placesById?: ReadonlyMap<string, Place>
): Place | undefined {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    return undefined;
  }
  return placesBySlug.get(trimmed) ?? placesById?.get(trimmed);
}

function stripDocumentSiteTitle(
  documentTitle: string | null | undefined,
  siteTitle: string | null | undefined,
  ignoredTitles: ReadonlySet<string>
): string | null {
  const raw = documentTitle?.trim() ?? '';
  if (!raw) {
    return null;
  }
  const normalizedSite = siteTitle?.trim() ?? '';
  let candidate = raw;
  if (normalizedSite) {
    if (candidate === normalizedSite) {
      return null;
    }
    const suffixes = [` — ${normalizedSite}`, ` - ${normalizedSite}`, ` | ${normalizedSite}`];
    for (const suffix of suffixes) {
      if (candidate.endsWith(suffix)) {
        candidate = candidate.slice(0, -suffix.length).trim();
        break;
      }
    }
  }
  if (!candidate || ignoredTitles.has(candidate)) {
    return null;
  }
  return candidate;
}

function formatReadableSlugFallback(slug: string): string | null {
  const words = slug
    .replaceAll(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return null;
  }
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

const IGNORED_STORY_TITLES = new Set(['Story Not Found']);
const IGNORED_RECIPE_TITLES = new Set(['Recipe Not Found']);

function resolvePersonRouteContext(
  targetPath: string,
  rawSlug: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  peopleById?: ReadonlyMap<string, Person>
): SharePageContext {
  const slug = decodeRouteSlug(rawSlug);
  const person = slug ? resolvePersonByKey(slug, peopleBySlug, peopleById) : undefined;
  if (!person) {
    return { targetPath, isLiving: false };
  }
  if (isLivingOrRedactedPerson(person)) {
    return {
      targetPath,
      shareKind: 'person',
      isLiving: true,
    };
  }
  return {
    targetPath,
    pageTitle: person.full_name,
    shareKind: 'person',
    isLiving: false,
  };
}

function resolveKinshipRouteContext(
  targetPath: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  peopleById?: ReadonlyMap<string, Person>,
  bundle?: ArchiveBundle | null,
  placesById?: ReadonlyMap<string, Place>
): SharePageContext {
  const params = new URLSearchParams(search);
  const personA = resolvePersonByKey(params.get('from'), peopleBySlug, peopleById);
  const personB = resolvePersonByKey(params.get('to'), peopleBySlug, peopleById);
  const isLiving = isLivingOrRedactedPerson(personA) || isLivingOrRedactedPerson(personB);
  let pageTitle: string = KINLOOM_VOCABULARY.kinship.heading;
  if (!isLiving && personA && personB) {
    if (bundle && personA.id !== personB.id) {
      const result = findKinshipPath({
        fromId: personA.id,
        toId: personB.id,
        bundle,
        placesById: placesById ?? new Map(),
      });
      pageTitle = result.connected
        ? formatKinshipShareSubject(personA.full_name, personB.full_name, result.relationshipLabel)
        : formatKinshipShareSubject(personA.full_name, personB.full_name);
    } else {
      pageTitle = formatKinshipShareSubject(personA.full_name, personB.full_name);
    }
  }
  return { targetPath, pageTitle, shareKind: 'kinship', isLiving };
}

function resolveTreeRouteContext(
  targetPath: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  peopleById?: ReadonlyMap<string, Person>,
  siteConfig?: ArchiveDataContextValue['siteConfig'] | null
): SharePageContext {
  const params = new URLSearchParams(search);
  const focusPerson = resolvePersonByKey(params.get('focus'), peopleBySlug, peopleById);
  const anchorPerson = resolvePersonByKey(params.get('anchor'), peopleBySlug, peopleById);
  const isLiving = isLivingOrRedactedPerson(focusPerson) || isLivingOrRedactedPerson(anchorPerson);

  const rawBranch = params.get('branch')?.trim() ?? '';
  const branchFilter = rawBranch.length > 0 ? rawBranch : 'all';
  const activeBranchConfig = siteConfig?.branches.find((b) => b.id === branchFilter);
  const activeBranchLabel =
    branchFilter === 'all'
      ? (siteConfig?.site.familyName ?? '')
      : (activeBranchConfig?.label ?? branchFilter);

  const selectedPerson = focusPerson ?? anchorPerson ?? null;
  const pageTitle =
    selectedPerson && !isLiving
      ? `${selectedPerson.full_name} - ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`
      : formatTreeLabelWithSuffix(activeBranchLabel, KINLOOM_VOCABULARY.tree.pageTitleSuffix);

  return { targetPath, pageTitle, shareKind: 'tree', isLiving };
}

function resolveMapRouteContext(
  targetPath: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  placesBySlug: ReadonlyMap<string, Place>,
  peopleById?: ReadonlyMap<string, Person>,
  placesById?: ReadonlyMap<string, Place>,
  siteConfig?: ArchiveDataContextValue['siteConfig'] | null
): SharePageContext {
  const params = new URLSearchParams(search);
  const person = resolvePersonByKey(params.get('person'), peopleBySlug, peopleById);
  const place = resolvePlaceByKey(params.get('place'), placesBySlug, placesById);
  const isLiving = isLivingOrRedactedPerson(person);

  const familyPrefix = normalizeFamilyPrefix(siteConfig?.site.familyName);
  const defaultMapTitle = familyPrefix
    ? `${familyPrefix} ${KINLOOM_VOCABULARY.map.title}`
    : KINLOOM_VOCABULARY.map.title;

  let pageTitle = defaultMapTitle;
  if (person && !isLiving) {
    pageTitle = `${person.full_name} — ${KINLOOM_VOCABULARY.map.title}`;
  } else if (!isLiving && place) {
    pageTitle = `${place.full_name} — ${KINLOOM_VOCABULARY.map.title}`;
  }

  return { targetPath, pageTitle, shareKind: 'map', isLiving };
}

function resolveTimeRouteContext(
  targetPath: string,
  search: string,
  bundle?: ArchiveBundle | null,
  placesById?: ReadonlyMap<string, Place>,
  siteConfig?: ArchiveDataContextValue['siteConfig'] | null
): SharePageContext {
  const params = new URLSearchParams(search);
  const urlYear = parseTimeYearParam(params.get('year'));
  const defaultYear =
    urlYear === null && bundle
      ? pickDefaultSnapshotYear(bundle, placesById ?? new Map(), siteConfig?.anchorYears)
      : null;
  const activeYear = urlYear ?? defaultYear;
  const pageTitle = activeYear !== null ? `Historical Snapshot ${activeYear}` : 'Historical Snapshot';
  return { targetPath, pageTitle, shareKind: 'time', isLiving: false };
}

function resolveAsyncSlugRouteContext(
  targetPath: string,
  rawSlug: string,
  shareKind: 'story' | 'recipe',
  ignoredTitles: ReadonlySet<string>,
  options?: ResolveSharePageContextOptions
): SharePageContext {
  const decodedSlug = decodeRouteSlug(rawSlug);
  const docTitle = stripDocumentSiteTitle(
    options?.documentTitle,
    options?.siteConfig?.site.title,
    ignoredTitles
  );
  const pageTitle = docTitle ?? (decodedSlug ? formatReadableSlugFallback(decodedSlug) : null);
  return pageTitle
    ? { targetPath, pageTitle, shareKind, isLiving: false }
    : { targetPath, shareKind, isLiving: false };
}

/**
 * Pure, synchronous route share context resolver used by `TopBarShareModal`.
 * Enforces fail-closed living-person privacy across `/person/:slugOrId`, `/kinship`, `/tree`, and `/map`.
 */
export function resolveSharePageContext(
  shareModalMode: 'archive' | 'page' | null,
  pathname: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  placesBySlug: ReadonlyMap<string, Place>,
  peopleById?: ReadonlyMap<string, Person>,
  bundle?: ArchiveBundle | null,
  placesById?: ReadonlyMap<string, Place>,
  options?: ResolveSharePageContextOptions
): SharePageContext {
  if (shareModalMode !== 'page') {
    return { targetPath: '/', isLiving: false };
  }
  const targetPath = `${pathname}${search}`;

  const personMatch = /^\/person\/([^/]+)\/?$/.exec(pathname);
  if (personMatch?.[1]) {
    return resolvePersonRouteContext(targetPath, personMatch[1], peopleBySlug, peopleById);
  }

  const placeMatch = /^\/place\/([^/]+)\/?$/.exec(pathname);
  if (placeMatch?.[1]) {
    const slug = decodeRouteSlug(placeMatch[1]);
    const place = slug ? placesBySlug.get(slug) : undefined;
    if (place) {
      return { targetPath, pageTitle: place.full_name, shareKind: 'place', isLiving: false };
    }
    return { targetPath, isLiving: false };
  }

  if (/^\/kinship\/?$/.test(pathname)) {
    return resolveKinshipRouteContext(targetPath, search, peopleBySlug, peopleById, bundle, placesById);
  }

  if (/^\/tree\/?$/.test(pathname)) {
    return resolveTreeRouteContext(targetPath, search, peopleBySlug, peopleById, options?.siteConfig);
  }

  if (/^\/map\/?$/.test(pathname)) {
    return resolveMapRouteContext(
      targetPath,
      search,
      peopleBySlug,
      placesBySlug,
      peopleById,
      placesById,
      options?.siteConfig
    );
  }

  if (/^\/time\/?$/.test(pathname)) {
    return resolveTimeRouteContext(targetPath, search, bundle, placesById, options?.siteConfig);
  }

  if (/^\/evidence\/?$/.test(pathname)) {
    return {
      targetPath,
      pageTitle: KINLOOM_VOCABULARY.evidence.heading,
      shareKind: 'evidence',
      isLiving: false,
    };
  }

  const storyMatch = /^\/stories\/([^/]+)\/?$/.exec(pathname);
  if (storyMatch?.[1] && storyMatch[1] !== 'new') {
    return resolveAsyncSlugRouteContext(targetPath, storyMatch[1], 'story', IGNORED_STORY_TITLES, options);
  }

  const recipeMatch = /^\/recipes\/([^/]+)\/?$/.exec(pathname);
  if (recipeMatch?.[1] && recipeMatch[1] !== 'new') {
    return resolveAsyncSlugRouteContext(targetPath, recipeMatch[1], 'recipe', IGNORED_RECIPE_TITLES, options);
  }

  if (/^\/books\/?$/.test(pathname)) {
    return { targetPath, pageTitle: 'Family Book', shareKind: 'book', isLiving: false };
  }

  return { targetPath, isLiving: false };
}
