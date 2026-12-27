import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { findKinshipPath } from '@kinloom/core';
import type React from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { resolveDefaultFanFocalPerson } from '../../lib/tree/fanChartLayout.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { ShareInviteModal } from '../ShareInviteModal.js';
import { formatKinshipShareSubject, type ShareContentKind } from '../shareHelpers.js';

function decodeRouteSlug(rawSlug: string): string | null {
  try {
    return decodeURIComponent(rawSlug);
  } catch {
    return null;
  }
}

export function resolveSharePageContext(
  shareModalMode: 'archive' | 'page' | null,
  pathname: string,
  search: string,
  peopleBySlug: ReadonlyMap<string, Person>,
  placesBySlug: ReadonlyMap<string, Place>,
  peopleById?: ReadonlyMap<string, Person>,
  bundle?: ArchiveBundle | null,
  placesById?: ReadonlyMap<string, Place>
): {
  readonly targetPath: string;
  readonly pageTitle?: string;
  readonly shareKind?: ShareContentKind;
  readonly isLiving: boolean;
} {
  if (shareModalMode !== 'page') {
    return { targetPath: '/', isLiving: false };
  }
  const targetPath = `${pathname}${search}`;
  const personMatch = /^\/person\/([^/]+)\/?$/.exec(pathname);
  if (personMatch?.[1]) {
    const slug = decodeRouteSlug(personMatch[1]);
    const person = slug ? peopleBySlug.get(slug) : undefined;
    if (person) {
      return {
        targetPath,
        pageTitle: person.full_name,
        shareKind: 'person',
        isLiving: Boolean(person.is_living),
      };
    }
    return { targetPath, isLiving: false };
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
    const params = new URLSearchParams(search);
    const fromParam = params.get('from')?.trim() ?? '';
    const toParam = params.get('to')?.trim() ?? '';
    const resolvePerson = (key: string): Person | undefined =>
      key ? (peopleBySlug.get(key) ?? peopleById?.get(key)) : undefined;
    const personA = resolvePerson(fromParam);
    const personB = resolvePerson(toParam);
    const isLiving = Boolean(
      personA?.is_living ||
        personB?.is_living ||
        (personA && isRedactedLivingPlaceholder(personA)) ||
        (personB && isRedactedLivingPlaceholder(personB))
    );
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
  if (/^\/tree\/?$/.test(pathname)) {
    const params = new URLSearchParams(search);
    const surfaceParam = params.get('surface')?.trim().toLowerCase();
    const viewParam = params.get('view')?.trim().toLowerCase();
    const isFan = surfaceParam === 'fan' || viewParam === 'fan';
    const anchorParam = params.get('anchor')?.trim() ?? '';
    const focusParam = params.get('focus')?.trim() ?? '';
    const resolvePerson = (key: string): Person | undefined =>
      key ? (peopleBySlug.get(key) ?? peopleById?.get(key)) : undefined;
    const anchorPerson = resolvePerson(anchorParam);
    const focusPerson = resolvePerson(focusParam);
    const defaultFanPerson =
      isFan && !anchorPerson && !focusPerson && bundle
        ? resolveDefaultFanFocalPerson({ people: bundle.people, kinship: bundle.kinship })
        : null;
    const fanPerson = anchorPerson ?? focusPerson ?? defaultFanPerson;
    const isLiving = Boolean(
      anchorPerson?.is_living ||
        focusPerson?.is_living ||
        (isFan && fanPerson?.is_living) ||
        (anchorPerson && isRedactedLivingPlaceholder(anchorPerson)) ||
        (focusPerson && isRedactedLivingPlaceholder(focusPerson)) ||
        (isFan && fanPerson && isRedactedLivingPlaceholder(fanPerson))
    );
    if (isFan) {
      const pageTitle =
        !isLiving && fanPerson
          ? `${fanPerson.full_name} — ${KINLOOM_VOCABULARY.tree.fanPageTitleSuffix}`
          : KINLOOM_VOCABULARY.tree.fanPageTitleSuffix;
      return { targetPath, pageTitle, shareKind: 'fan', isLiving };
    }
    if (!isLiving && focusPerson) {
      return {
        targetPath,
        pageTitle: `${focusPerson.full_name} — ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`,
        shareKind: 'tree',
        isLiving: false,
      };
    }
    return { targetPath, shareKind: 'tree', isLiving };
  }
  if (/^\/map\/?$/.test(pathname)) {
    return { targetPath, shareKind: 'map', isLiving: false };
  }
  if (/^\/books\/?$/.test(pathname)) {
    return { targetPath, pageTitle: 'Family Book', shareKind: 'book', isLiving: false };
  }
  if (/^\/podcast\/?$/.test(pathname)) {
    return { targetPath, pageTitle: 'Family Podcast', shareKind: 'podcast', isLiving: false };
  }
  return { targetPath, isLiving: false };
}

export interface TopBarShareModalProps {
  readonly mode: 'archive' | 'page';
  readonly pathname: string;
  readonly search: string;
  readonly onClose: () => void;
}

export const TopBarShareModal: React.FC<TopBarShareModalProps> = ({ mode, pathname, search, onClose }) => {
  const { bundle, peopleById, peopleBySlug, placesById, placesBySlug } = useArchiveData();
  const sharePageContext = resolveSharePageContext(
    mode,
    pathname,
    search,
    peopleBySlug,
    placesBySlug,
    peopleById,
    bundle,
    placesById
  );

  return (
    <ShareInviteModal
      open={true}
      mode={mode}
      shareKind={sharePageContext.shareKind}
      targetPath={sharePageContext.targetPath}
      pageTitle={sharePageContext.pageTitle}
      isLiving={sharePageContext.isLiving}
      onClose={onClose}
    />
  );
};
