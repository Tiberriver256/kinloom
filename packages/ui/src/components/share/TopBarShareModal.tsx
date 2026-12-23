import type { ArchiveBundle, Person, Place } from '@kinloom/core';
import { findKinshipPath, formatKinshipHeadline, formatKinshipPresentation } from '@kinloom/core';
import type React from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { ShareInviteModal } from '../ShareInviteModal.js';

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
): { readonly targetPath: string; readonly pageTitle?: string; readonly isLiving: boolean } {
  if (shareModalMode !== 'page') {
    return { targetPath: '/', isLiving: false };
  }
  const targetPath = `${pathname}${search}`;
  const personMatch = /^\/person\/([^/]+)\/?$/.exec(pathname);
  if (personMatch?.[1]) {
    const slug = decodeRouteSlug(personMatch[1]);
    const person = slug ? peopleBySlug.get(slug) : undefined;
    if (person) {
      return { targetPath, pageTitle: person.full_name, isLiving: Boolean(person.is_living) };
    }
    return { targetPath, isLiving: false };
  }
  const placeMatch = /^\/place\/([^/]+)\/?$/.exec(pathname);
  if (placeMatch?.[1]) {
    const slug = decodeRouteSlug(placeMatch[1]);
    const place = slug ? placesBySlug.get(slug) : undefined;
    if (place) {
      return { targetPath, pageTitle: place.full_name, isLiving: false };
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
        if (result.connected) {
          const presentation = formatKinshipPresentation({
            fromId: personA.id,
            toId: personB.id,
            personAName: personA.full_name,
            personBName: personB.full_name,
            result,
          });
          pageTitle = formatKinshipHeadline(presentation);
        } else {
          pageTitle = `${personA.full_name} & ${personB.full_name} — ${KINLOOM_VOCABULARY.kinship.heading}`;
        }
      } else {
        pageTitle = `${personA.full_name} & ${personB.full_name} — ${KINLOOM_VOCABULARY.kinship.heading}`;
      }
    }
    return { targetPath, pageTitle, isLiving };
  }
  if (/^\/books\/?$/.test(pathname)) {
    return { targetPath, pageTitle: 'Family Book', isLiving: false };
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
      targetPath={sharePageContext.targetPath}
      pageTitle={sharePageContext.pageTitle}
      isLiving={sharePageContext.isLiving}
      onClose={onClose}
    />
  );
};
