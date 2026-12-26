import type { Person, Place } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { ArchivalTreeModel, LineageSpotlight, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import canvasSurfaceStyles from '../CanvasSurfacePrimitives.module.css';
import treeFocusStyles from './TreeFocusDrawer.module.css';
import {
  resolveFocusDrawerData,
  TreeFocusActions,
  TreeFocusBreadcrumb,
  TreeFocusHeader,
  TreeFocusIdentityAndMeta,
  TreeFocusLoomBar,
} from './TreeFocusDrawerParts.js';

export interface TreeFocusDrawerProps {
  readonly person: Person;
  readonly model: ArchivalTreeModel;
  readonly spotlight: LineageSpotlight | null;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly thumbUrl: string | null;
  readonly baseUrl: string;
  readonly surface?: TreeViewSurface;
  readonly focusRequestSeq?: number;
  readonly onSelectPerson: (person: Person) => void;
  readonly onClearFocus: () => void;
  readonly activeAnchorPersonId?: string | null | undefined;
  readonly onSetAnchorPerson?: ((person: Person) => void) | undefined;
  readonly onResetAnchor?: (() => void) | undefined;
}

export const TreeFocusDrawer: React.FC<TreeFocusDrawerProps> = ({
  person,
  model,
  spotlight,
  placesById,
  thumbUrl,
  baseUrl,
  surface = 'diagram',
  focusRequestSeq = 0,
  onSelectPerson,
  onClearFocus,
  activeAnchorPersonId = null,
  onSetAnchorPerson,
  onResetAnchor,
}) => {
  const drawerRef = useRef<HTMLElement | null>(null);
  const loomStateKey = `${person.id}:${surface}`;
  const [openedLoomKey, setOpenedLoomKey] = useState<string | null>(null);
  const loomDetailsOpen = openedLoomKey === loomStateKey;
  const isLoomCompactBar = surface === 'loom' && !loomDetailsOpen;

  useEffect(() => {
    if (focusRequestSeq > 0) {
      drawerRef.current?.focus({ preventScroll: true });
    }
  }, [focusRequestSeq, person.id]);

  const data = resolveFocusDrawerData({
    person,
    model,
    spotlight,
    placesById,
    thumbUrl,
    baseUrl,
    activeAnchorPersonId,
  });

  return (
    <aside
      ref={drawerRef}
      tabIndex={-1}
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
        <TreeFocusLoomBar
          person={person}
          resolvedThumb={data.resolvedThumb}
          vitalDates={data.vitalDates}
          loomDetailsOpen={loomDetailsOpen}
          firstParent={data.firstParent}
          firstChild={data.firstChild}
          onToggleDetails={() => {
            setOpenedLoomKey((prev) => (prev === loomStateKey ? null : loomStateKey));
          }}
          onClearFocus={onClearFocus}
          onSelectPerson={onSelectPerson}
        />
      )}

      <TreeFocusHeader
        gen={data.gen}
        isEarlyLoss={data.isEarlyLoss}
        lineageGroup={person.lineage_group}
        isLiving={person.is_living}
        isCurrentAnchor={data.isCurrentAnchor}
        isFanSurface={surface === 'fan'}
        onClearFocus={onClearFocus}
      />

      {spotlight && spotlight.breadcrumb.length > 1 && (
        <TreeFocusBreadcrumb
          breadcrumb={spotlight.breadcrumb}
          currentPersonId={person.id}
          onSelectPerson={onSelectPerson}
        />
      )}

      <TreeFocusIdentityAndMeta
        person={person}
        resolvedThumb={data.resolvedThumb}
        vitalDates={data.vitalDates}
        spotlight={spotlight}
        primaryPlace={data.primaryPlace}
        kinSummaryParts={data.kinSummaryParts}
        mediaCount={data.mediaCount}
      />

      <TreeFocusActions
        person={person}
        isCurrentAnchor={data.isCurrentAnchor}
        onSetAnchorPerson={onSetAnchorPerson}
        onResetAnchor={onResetAnchor}
        onClearFocus={onClearFocus}
      />
    </aside>
  );
};
