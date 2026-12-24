import type { Person, Place } from '@kinloom/core';
import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import type { ArchivalTreeModel, LineageSpotlight } from '../../lib/archivalTreeModel.js';
import { formatGenerationLabel } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatArchivalEdtfDate } from '../../lib/edtfArchivalFormat.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { formatLineageGroupLabel } from '../../lib/treeNodeDisplay.js';
import { formatPhotoDocumentCount, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { PersonPortrait, resolveAssetUrl } from '../Atoms.js';
import treeFocusStyles from './TreeFocusDrawer.module.css';

function formatCountLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatFocusLifespan(
  person: Pick<Person, 'birth_edtf' | 'death_edtf' | 'birth_year' | 'death_year' | 'is_living'>
): string {
  if (person.is_living) {
    const birthRaw = person.birth_edtf.trim();
    if (birthRaw) {
      return `b. ${formatArchivalEdtfDate(birthRaw)} · Living`;
    }
    return person.birth_year !== null ? `b. ${person.birth_year} · Living` : 'Living';
  }
  const birthRaw = person.birth_edtf.trim() || (person.birth_year !== null ? String(person.birth_year) : '');
  const deathRaw = person.death_edtf.trim() || (person.death_year !== null ? String(person.death_year) : '');
  if (!birthRaw && !deathRaw) {
    return 'Dates unrecorded';
  }
  const birthFmt = birthRaw ? formatArchivalEdtfDate(birthRaw) : '?';
  const deathFmt = deathRaw ? formatArchivalEdtfDate(deathRaw) : '?';
  const hasSpaces = birthFmt.includes(' ') || deathFmt.includes(' ');
  return hasSpaces ? `${birthFmt} – ${deathFmt}` : `${birthFmt}–${deathFmt}`;
}

export function buildKinSummaryParts(spotlight: LineageSpotlight | null): readonly string[] {
  const spouseCount = spotlight?.immediateSpouseIds.size ?? 0;
  const parentCount = spotlight?.immediateParentIds.size ?? 0;
  const childCount = spotlight?.immediateChildIds.size ?? 0;
  const parts: string[] = [];
  if (parentCount > 0) {
    parts.push(formatCountLabel(parentCount, 'parent', 'parents'));
  }
  if (spouseCount > 0) {
    parts.push(
      spouseCount > 1 ? `${spouseCount} marriages` : formatCountLabel(spouseCount, 'spouse', 'spouses')
    );
  }
  if (childCount > 0) {
    parts.push(formatCountLabel(childCount, 'child', 'children'));
  }
  return parts;
}

export interface FocusDrawerDerivedData {
  readonly firstParent: Person | undefined;
  readonly firstChild: Person | undefined;
  readonly isCurrentAnchor: boolean;
  readonly gen: number | undefined;
  readonly isEarlyLoss: boolean;
  readonly kinSummaryParts: readonly string[];
  readonly vitalDates: string;
  readonly primaryPlace: Place | undefined;
  readonly resolvedThumb: string | null;
  readonly mediaCount: number;
}

export function resolveFocusDrawerData(params: {
  readonly person: Person;
  readonly model: ArchivalTreeModel;
  readonly spotlight: LineageSpotlight | null;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
  readonly activeAnchorPersonId: string | null;
}): FocusDrawerDerivedData {
  const { person, model, spotlight, placesById, thumbUrl, baseUrl, activeAnchorPersonId } = params;
  const firstParentId = (model.parentMap.get(person.id) ?? [])[0];
  const firstChildId = (model.childMap.get(person.id) ?? [])[0];
  const effectiveThumb = thumbUrl?.trim() || resolvePersonPortraitUrl(person);
  return {
    firstParent: firstParentId ? model.peopleById.get(firstParentId) : undefined,
    firstChild: firstChildId ? model.peopleById.get(firstChildId) : undefined,
    isCurrentAnchor: activeAnchorPersonId === person.id,
    gen: model.genByPersonId.get(person.id),
    isEarlyLoss: model.earlyLossIds.has(person.id),
    kinSummaryParts: buildKinSummaryParts(spotlight),
    vitalDates: formatFocusLifespan(person),
    primaryPlace: person.primary_place_id ? placesById.get(person.primary_place_id) : undefined,
    resolvedThumb: effectiveThumb ? resolveAssetUrl(effectiveThumb, baseUrl) : null,
    mediaCount: person.media_count ?? 0,
  };
}

export interface TreeFocusLoomBarProps {
  readonly person: Person;
  readonly resolvedThumb: string | null;
  readonly vitalDates: string;
  readonly loomDetailsOpen: boolean;
  readonly firstParent: Person | undefined;
  readonly firstChild: Person | undefined;
  readonly onToggleDetails: () => void;
  readonly onClearFocus: () => void;
  readonly onSelectPerson: (person: Person) => void;
}

export const TreeFocusLoomBar: React.FC<TreeFocusLoomBarProps> = ({
  person,
  resolvedThumb,
  vitalDates,
  loomDetailsOpen,
  firstParent,
  firstChild,
  onToggleDetails,
  onClearFocus,
  onSelectPerson,
}) => (
  <div className={cx(treeFocusStyles, 'tree-focus-loom-bar-controls')}>
    <div className={cx(treeFocusStyles, 'tree-focus-loom-bar-top')}>
      <div className={cx(treeFocusStyles, 'tree-focus-loom-bar-person')}>
        <PersonPortrait
          name={person.full_name}
          src={resolvedThumb}
          variant="print"
          size="sm"
          loading="eager"
          decorative={true}
          className={cx(treeFocusStyles, 'tree-focus-avatar-frame')}
        />
        <div className={cx(treeFocusStyles, 'tree-focus-identity-copy')}>
          <h2 className={cx(treeFocusStyles, 'tree-focus-name')}>{person.full_name}</h2>
          <div className={cx(treeFocusStyles, 'tree-focus-dates')}>{vitalDates}</div>
        </div>
      </div>
      <div className={cx(treeFocusStyles, 'tree-focus-loom-bar-btns')}>
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(treeFocusStyles, 'tree-focus-loom-details-btn')
          )}
          aria-expanded={loomDetailsOpen}
          onClick={onToggleDetails}
        >
          {loomDetailsOpen ? 'Hide ▾' : 'Details ▴'}
        </button>
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-close-btn'))}
          aria-label="Clear focus"
          onClick={onClearFocus}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>
    <div className={cx(treeFocusStyles, 'tree-focus-loom-stepper')}>
      {firstParent && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(treeFocusStyles, 'tree-focus-loom-step-btn')
          )}
          onClick={() => {
            onSelectPerson(firstParent);
          }}
        >
          ↑ {firstParent.given_name || firstParent.full_name}
        </button>
      )}
      <Link
        to={`/person/${person.slug}`}
        className={joinClasses(
          cx(controlStyles, 'pill-btn active'),
          cx(treeFocusStyles, 'tree-focus-timeline-link tree-focus-loom-open-btn')
        )}
      >
        Open →
      </Link>
      {firstChild && (
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(treeFocusStyles, 'tree-focus-loom-step-btn')
          )}
          onClick={() => {
            onSelectPerson(firstChild);
          }}
        >
          ↓ {firstChild.given_name || firstChild.full_name}
        </button>
      )}
    </div>
  </div>
);

export interface TreeFocusHeaderProps {
  readonly gen: number | undefined;
  readonly isEarlyLoss: boolean;
  readonly lineageGroup: string;
  readonly isLiving: boolean;
  readonly isCurrentAnchor: boolean;
  readonly isFanSurface?: boolean | undefined;
  readonly onClearFocus: () => void;
}

export const TreeFocusHeader: React.FC<TreeFocusHeaderProps> = ({
  gen,
  isEarlyLoss,
  lineageGroup,
  isLiving,
  isCurrentAnchor,
  isFanSurface = false,
  onClearFocus,
}) => (
  <div className={cx(treeFocusStyles, 'tree-focus-header')}>
    <div className={cx(treeFocusStyles, 'tree-focus-eyebrow-row')}>
      {gen !== undefined && (
        <span className={cx(treeFocusStyles, 'tree-focus-gen-tag')}>{formatGenerationLabel(gen)}</span>
      )}
      {(!isFanSurface || isEarlyLoss) && (
        <span
          className={cx(treeFocusStyles, 'tree-focus-role-label')}
          title={isEarlyLoss ? KINLOOM_VOCABULARY.tree.diedYoungTooltip : undefined}
        >
          {isEarlyLoss ? KINLOOM_VOCABULARY.tree.diedYoung : formatLineageGroupLabel(lineageGroup)}
        </span>
      )}
      {isLiving && (
        <span className={cx(treeFocusStyles, 'tree-focus-living-pill')}>
          {KINLOOM_VOCABULARY.tree.livingBadge}
        </span>
      )}
      {isCurrentAnchor && <span className={cx(treeFocusStyles, 'tree-focus-anchor-pill')}>Fan center</span>}
    </div>
    <button
      type="button"
      className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-close-btn'))}
      aria-label="Clear focus — Esc"
      onClick={onClearFocus}
    >
      <kbd className={joinClasses('kl-kbd', cx(treeFocusStyles, 'tree-focus-close-kbd'))}>Esc</kbd>
      <span className={cx(treeFocusStyles, 'tree-focus-close-glyph')} aria-hidden="true">
        ×
      </span>
    </button>
  </div>
);

export interface TreeFocusBreadcrumbProps {
  readonly breadcrumb: readonly Person[];
  readonly currentPersonId: string;
  readonly onSelectPerson: (person: Person) => void;
}

export const TreeFocusBreadcrumb: React.FC<TreeFocusBreadcrumbProps> = ({
  breadcrumb,
  currentPersonId,
  onSelectPerson,
}) => {
  const breadcrumbRef = useRef<HTMLElement | null>(null);
  const breadcrumbKey = breadcrumb.map((ancestor) => ancestor.id).join('>');

  useEffect(() => {
    const nav = breadcrumbRef.current;
    if (!nav || !breadcrumbKey.includes('>')) {
      return undefined;
    }
    const syncOverflow = (): void => {
      const isOverflowing = nav.scrollWidth > nav.clientWidth + 1;
      nav.setAttribute('data-overflow', isOverflowing ? 'true' : 'false');
      if (isOverflowing) {
        nav.scrollLeft = nav.scrollWidth;
      }
    };
    syncOverflow();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(syncOverflow);
    observer.observe(nav);
    return (): void => {
      observer.disconnect();
    };
  }, [breadcrumbKey]);

  return (
    <nav
      ref={breadcrumbRef}
      className={cx(treeFocusStyles, 'tree-focus-breadcrumb')}
      aria-label="Direct ancestor trail"
    >
      {breadcrumb.map((ancestor, idx) => {
        const isCurrent = ancestor.id === currentPersonId;
        return (
          <React.Fragment key={ancestor.id}>
            {idx > 0 && (
              <span className={cx(treeFocusStyles, 'tree-focus-crumb-sep')} aria-hidden="true">
                ›
              </span>
            )}
            {isCurrent ? (
              <span className={cx(treeFocusStyles, 'tree-focus-crumb-current')} aria-current="location">
                {ancestor.given_name || ancestor.full_name}
              </span>
            ) : (
              <button
                type="button"
                className={cx(treeFocusStyles, 'tree-focus-crumb-btn')}
                onClick={() => {
                  onSelectPerson(ancestor);
                }}
              >
                {ancestor.given_name || ancestor.full_name}
              </button>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
};

export interface TreeFocusIdentityAndMetaProps {
  readonly person: Person;
  readonly resolvedThumb: string | null;
  readonly vitalDates: string;
  readonly spotlight: LineageSpotlight | null;
  readonly primaryPlace: Place | undefined;
  readonly kinSummaryParts: readonly string[];
  readonly mediaCount: number;
}

export const TreeFocusIdentityAndMeta: React.FC<TreeFocusIdentityAndMetaProps> = ({
  person,
  resolvedThumb,
  vitalDates,
  spotlight,
  primaryPlace,
  kinSummaryParts,
  mediaCount,
}) => (
  <>
    <div className={cx(treeFocusStyles, 'tree-focus-identity')}>
      <PersonPortrait
        name={person.full_name}
        src={resolvedThumb}
        variant="print"
        size="sm"
        loading="eager"
        decorative={true}
        className={cx(treeFocusStyles, 'tree-focus-avatar-frame')}
      />
      <div className={cx(treeFocusStyles, 'tree-focus-identity-copy')}>
        <h2 className={cx(treeFocusStyles, 'tree-focus-name')}>{person.full_name}</h2>
        <div className={cx(treeFocusStyles, 'tree-focus-dates')}>{vitalDates}</div>
        {spotlight?.relationshipToPivot && spotlight.pivotName && (
          <div className={cx(treeFocusStyles, 'tree-focus-relation')}>
            {spotlight.relationshipToPivot} {spotlight.pivotName}
          </div>
        )}
      </div>
    </div>

    <div className={cx(treeFocusStyles, 'tree-focus-meta')}>
      <div className={cx(treeFocusStyles, 'tree-focus-place-row')}>
        <span className={cx(treeFocusStyles, 'tree-focus-meta-key')}>
          {KINLOOM_VOCABULARY.tree.primaryPlaceLabel}
        </span>{' '}
        {primaryPlace ? (
          <Link to={`/place/${primaryPlace.slug}`} className={cx(treeFocusStyles, 'tree-focus-place-link')}>
            {primaryPlace.full_name}
          </Link>
        ) : (
          'Unrecorded'
        )}
      </div>
      {kinSummaryParts.length > 0 && (
        <div className={cx(treeFocusStyles, 'tree-focus-kin-summary')}>{kinSummaryParts.join(' · ')}</div>
      )}
      {mediaCount > 0 && (
        <div className={cx(treeFocusStyles, 'tree-focus-media-count')}>
          {formatPhotoDocumentCount(mediaCount)} attached
        </div>
      )}
    </div>
  </>
);

export interface TreeFocusActionsProps {
  readonly person: Person;
  readonly isCurrentAnchor: boolean;
  readonly onSetAnchorPerson?: ((person: Person) => void) | undefined;
  readonly onResetAnchor?: (() => void) | undefined;
  readonly onClearFocus: () => void;
}

export const TreeFocusActions: React.FC<TreeFocusActionsProps> = ({
  person,
  isCurrentAnchor,
  onSetAnchorPerson,
  onResetAnchor,
  onClearFocus,
}) => (
  <div className={cx(treeFocusStyles, 'tree-focus-actions')}>
    <Link
      to={`/person/${person.slug}`}
      className={joinClasses(
        cx(controlStyles, 'pill-btn active'),
        cx(treeFocusStyles, 'tree-focus-timeline-link')
      )}
    >
      {KINLOOM_VOCABULARY.tree.openProfileCta}
    </Link>
    {onSetAnchorPerson && !isCurrentAnchor && (
      <button
        type="button"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-anchor-btn'))}
        onClick={() => {
          onSetAnchorPerson(person);
        }}
      >
        Center fan here
      </button>
    )}
    {onResetAnchor && isCurrentAnchor && (
      <button
        type="button"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-anchor-btn'))}
        onClick={onResetAnchor}
      >
        Reset to default
      </button>
    )}
    <button
      type="button"
      className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-clear-btn'))}
      onClick={onClearFocus}
    >
      {KINLOOM_VOCABULARY.tree.clearFocus}
    </button>
  </div>
);
