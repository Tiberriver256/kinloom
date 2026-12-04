import type { Person, Place } from '@kinloom/core';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ArchivalTreeModel, LineageSpotlight, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { formatGenerationLabel } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatArchivalEdtfDate } from '../../lib/edtfArchivalFormat.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { formatLineageGroupLabel } from '../../lib/treeNodeDisplay.js';
import { formatPhotoDocumentCount, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { PersonPortrait, resolveAssetUrl } from '../Atoms.js';
import canvasSurfaceStyles from '../CanvasSurfacePrimitives.module.css';
import treeFocusStyles from './TreeFocusDrawer.module.css';

export interface TreeFocusDrawerProps {
  readonly person: Person;
  readonly model: ArchivalTreeModel;
  readonly spotlight: LineageSpotlight | null;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
  readonly surface?: TreeViewSurface;
  readonly onSelectPerson: (person: Person) => void;
  readonly onClearFocus: () => void;
  readonly activeAnchorPersonId?: string | null;
  readonly onSetAnchorPerson?: (person: Person) => void;
  readonly onResetAnchor?: () => void;
}

function formatCountLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatFocusLifespan(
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

export const TreeFocusDrawer: React.FC<TreeFocusDrawerProps> = ({
  person,
  model,
  spotlight,
  placesById,
  thumbUrl,
  baseUrl,
  surface = 'roll',
  onSelectPerson,
  onClearFocus,
  activeAnchorPersonId = null,
  onSetAnchorPerson,
  onResetAnchor,
}) => {
  const breadcrumbRef = useRef<HTMLElement | null>(null);
  const breadcrumbKey = spotlight?.breadcrumb.map((ancestor) => ancestor.id).join('>') ?? '';
  const [loomDetailsOpen, setLoomDetailsOpen] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: collapse mobile Loom focus bar when switching to a new person
  useEffect(() => {
    setLoomDetailsOpen(false);
  }, [person.id, surface]);

  const isLoomCompactBar = surface === 'loom' && !loomDetailsOpen;
  const firstParentId = (model.parentMap.get(person.id) ?? [])[0];
  const firstParent = firstParentId ? model.peopleById.get(firstParentId) : undefined;
  const firstChildId = (model.childMap.get(person.id) ?? [])[0];
  const firstChild = firstChildId ? model.peopleById.get(firstChildId) : undefined;

  useEffect(() => {
    const nav = breadcrumbRef.current;
    if (!nav || !breadcrumbKey.includes('>')) {
      return undefined;
    }
    const syncOverflow = (): void => {
      const isOverflowing = nav.scrollWidth > nav.clientWidth + 1;
      nav.dataset['overflow'] = isOverflowing ? 'true' : 'false';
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

  const isCurrentAnchor = activeAnchorPersonId === person.id;
  const gen = model.genByPersonId.get(person.id);
  const isEarlyLoss = model.earlyLossIds.has(person.id);
  const spouseCount = spotlight?.immediateSpouseIds.size ?? 0;
  const parentCount = spotlight?.immediateParentIds.size ?? 0;
  const childCount = spotlight?.immediateChildIds.size ?? 0;

  const kinSummaryParts: string[] = [];
  if (parentCount > 0) {
    kinSummaryParts.push(formatCountLabel(parentCount, 'parent', 'parents'));
  }
  if (spouseCount > 0) {
    kinSummaryParts.push(
      spouseCount > 1 ? `${spouseCount} marriages` : formatCountLabel(spouseCount, 'spouse', 'spouses')
    );
  }
  if (childCount > 0) {
    kinSummaryParts.push(formatCountLabel(childCount, 'child', 'children'));
  }

  const vitalDates = formatFocusLifespan(person);

  const primaryPlace = person.primary_place_id ? placesById.get(person.primary_place_id) : undefined;
  const primaryPlaceName = primaryPlace?.full_name ?? 'Unrecorded';

  const effectiveThumb = thumbUrl?.trim() || resolvePersonPortraitUrl(person);
  const resolvedThumb = effectiveThumb ? resolveAssetUrl(effectiveThumb, baseUrl) : null;

  return (
    <aside
      className={joinClasses(
        cx(canvasSurfaceStyles, 'tree-popover'),
        cx(
          treeFocusStyles,
          `tree-focus-drawer tree-focus-drawer-${surface}${isLoomCompactBar ? ' is-loom-compact' : ''}`
        )
      )}
      aria-label={`Lineage focus for ${person.full_name}`}
    >
      {surface === 'loom' && (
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
              <Link
                to={`/person/${person.slug}`}
                className={joinClasses(
                  cx(controlStyles, 'pill-btn active'),
                  cx(treeFocusStyles, 'tree-focus-timeline-link tree-focus-loom-open-btn')
                )}
              >
                Open →
              </Link>
              <button
                type="button"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(treeFocusStyles, 'tree-focus-loom-details-btn')
                )}
                aria-expanded={loomDetailsOpen}
                onClick={() => {
                  setLoomDetailsOpen((prev) => !prev);
                }}
              >
                {loomDetailsOpen ? 'Hide ▾' : 'Details ▴'}
              </button>
              <button
                type="button"
                className={joinClasses(
                  cx(controlStyles, 'pill-btn'),
                  cx(treeFocusStyles, 'tree-focus-close-btn')
                )}
                aria-label="Clear focus"
                onClick={onClearFocus}
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
          </div>
          {(firstParent || firstChild) && (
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
          )}
        </div>
      )}
      <div className={cx(treeFocusStyles, 'tree-focus-header')}>
        <div className={cx(treeFocusStyles, 'tree-focus-eyebrow-row')}>
          {gen !== undefined && (
            <span className={cx(treeFocusStyles, 'tree-focus-gen-tag')}>{formatGenerationLabel(gen)}</span>
          )}
          <span
            className={cx(treeFocusStyles, 'tree-focus-role-label')}
            title={isEarlyLoss ? KINLOOM_VOCABULARY.tree.diedYoungTooltip : undefined}
          >
            {isEarlyLoss ? KINLOOM_VOCABULARY.tree.diedYoung : formatLineageGroupLabel(person.lineage_group)}
          </span>
          {person.is_living && (
            <span className={cx(treeFocusStyles, 'tree-focus-living-pill')}>
              {KINLOOM_VOCABULARY.tree.livingBadge}
            </span>
          )}
          {isCurrentAnchor && (
            <span className={cx(treeFocusStyles, 'tree-focus-anchor-pill')}>Spine anchor</span>
          )}
        </div>
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(treeFocusStyles, 'tree-focus-close-btn'))}
          aria-label="Clear focus"
          onClick={onClearFocus}
        >
          <kbd className={joinClasses('kl-kbd', cx(treeFocusStyles, 'tree-focus-close-kbd'))}>Esc</kbd>
          <span className={cx(treeFocusStyles, 'tree-focus-close-glyph')} aria-hidden="true">
            ×
          </span>
        </button>
      </div>

      {spotlight && spotlight.breadcrumb.length > 1 && (
        <nav
          ref={breadcrumbRef}
          className={cx(treeFocusStyles, 'tree-focus-breadcrumb')}
          aria-label="Direct ancestor trail"
        >
          {spotlight.breadcrumb.map((ancestor, idx) => {
            const isCurrent = ancestor.id === person.id;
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
      )}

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
            primaryPlaceName
          )}
        </div>
        {kinSummaryParts.length > 0 && (
          <div className={cx(treeFocusStyles, 'tree-focus-kin-summary')}>{kinSummaryParts.join(' · ')}</div>
        )}
        {(person.media_count ?? 0) > 0 && (
          <div className={cx(treeFocusStyles, 'tree-focus-media-count')}>
            {formatPhotoDocumentCount(person.media_count ?? 0)} attached
          </div>
        )}
      </div>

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
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(treeFocusStyles, 'tree-focus-anchor-btn')
            )}
            onClick={() => {
              onSetAnchorPerson(person);
            }}
          >
            Trace ancestors from here
          </button>
        )}
        {onResetAnchor && isCurrentAnchor && (
          <button
            type="button"
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(treeFocusStyles, 'tree-focus-anchor-btn')
            )}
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
    </aside>
  );
};
