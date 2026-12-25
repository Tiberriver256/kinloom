import type { ArchiveBundle, Place, Pronunciation } from '@kinloom/core';
import type React from 'react';
import { Suspense } from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { FolioMarginaliaToggle } from '../../components/FolioMarginalia.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { PronunciationBadge } from '../../components/PronunciationBadge.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import type { EntityEditDrawerSection } from '../../components/wiki/EntityEditDrawer.js';
import type { WikiEntityTab } from '../../components/wiki/WikiActionBar.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatCountWithUnit, formatYearSpan } from '../../lib/timeFormatting.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import placeStyles from '../PlacePage.module.css';
import {
  buildPlaceEditInitialData,
  type PlaceOccupancySummary,
  type PlaceScopeMode,
} from './placeViewModel.js';

const LazyEntityEditDrawer = lazyImport(async () => ({
  default: (await import('../../components/wiki/EntityEditDrawer.js')).EntityEditDrawer,
}));
const LazyRevisionHistoryPanel = lazyImport(async () => ({
  default: (await import('../../components/wiki/RevisionHistoryPanel.js')).RevisionHistoryPanel,
}));
const LazyTalkPanel = lazyImport(async () => ({
  default: (await import('../../components/wiki/TalkPanel.js')).TalkPanel,
}));
const LazyWikiActionBar = lazyImport(async () => ({
  default: (await import('../../components/wiki/WikiActionBar.js')).WikiActionBar,
}));

const SCOPE_MODE_OPTIONS = [
  ['exact', 'Exact Place'],
  ['radius15', '15-Mile Radius'],
  ['county', 'Historical County'],
] as const;

export const PlaceLoadingView: React.FC = () => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'place-page')}>
      <div className={cx(placeStyles, 'place-loading-skeleton')} role="status" aria-label="Loading archive">
        <span className={cx(placeStyles, 'visually-hidden')}>Loading archive…</span>
        <div className={cx(placeStyles, 'place-skeleton-line place-skeleton-line-sm')} />
        <div className={cx(placeStyles, 'place-skeleton-line place-skeleton-line-lg')} />
        <div className={cx(placeStyles, 'place-skeleton-map')} />
      </div>
    </main>
  </div>
);

export const PlaceNotFoundView: React.FC<{
  readonly error: string | null;
  readonly onReload: () => void;
  readonly onOpenSearch: () => void;
}> = ({ error, onReload, onOpenSearch }) => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'place-page')}>
      <h1>{KINLOOM_VOCABULARY.place.notFoundHeading}</h1>
      <p>{formatReaderLoadError(error, 'We could not find that place in the archive.')}</p>
      <div className={cx(placeStyles, 'place-not-found-actions')}>
        {error && (
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn')}
            onClick={() => {
              onReload();
            }}
          >
            Try again
          </button>
        )}
        <Link to="/places" className={cx(controlStyles, 'pill-btn')}>
          {KINLOOM_VOCABULARY.place.returnToPlaces}
        </Link>
        <button
          type="button"
          className={cx(controlStyles, 'pill-btn')}
          aria-label="Search archive"
          onClick={() => {
            onOpenSearch();
          }}
        >
          Search archive{'\u00A0'}
          <kbd className={cx(placeStyles, 'place-kbd')}>/</kbd>
        </button>
      </div>
    </main>
    <KinloomFooter />
  </div>
);

const PlacePronunciationRow: React.FC<{
  readonly placeName: string;
  readonly effectivePronunciation: Pronunciation | null;
  readonly canEdit: boolean;
  readonly baseUrl: string;
  readonly onEditPronunciation: () => void;
}> = ({ placeName, effectivePronunciation, canEdit, baseUrl, onEditPronunciation }) => {
  if (!effectivePronunciation && !canEdit) {
    return null;
  }
  return (
    <div className={'place-pronunciation-row'}>
      {effectivePronunciation ? (
        <>
          <PronunciationBadge
            pronunciation={effectivePronunciation}
            label={placeName}
            baseUrl={baseUrl}
            compact={true}
          />
          {canEdit && (
            <button
              type="button"
              className={'pronunciation-edit-link print-hide'}
              onClick={onEditPronunciation}
              aria-label={`Edit pronunciation for ${placeName}`}
            >
              {KINLOOM_VOCABULARY.person.editPronunciation}
            </button>
          )}
        </>
      ) : (
        <button type="button" className={'pronunciation-edit-link print-hide'} onClick={onEditPronunciation}>
          {KINLOOM_VOCABULARY.person.addPronunciation}
        </button>
      )}
    </div>
  );
};

export const PlacePageHeader: React.FC<{
  readonly place: Place;
  readonly occupancyRows: PlaceOccupancySummary;
  readonly dmsCoords: string;
  readonly isReadingProfile: boolean;
  readonly effectivePronunciation: Pronunciation | null;
  readonly canEdit: boolean;
  readonly showShareButton?: boolean | undefined;
  readonly baseUrl: string;
  readonly hasPlaceMarginalia: boolean;
  readonly onEditPronunciation: () => void;
}> = ({
  place,
  occupancyRows,
  dmsCoords,
  isReadingProfile,
  effectivePronunciation,
  canEdit,
  showShareButton = false,
  baseUrl,
  hasPlaceMarginalia,
  onEditPronunciation,
}) => (
  <div className={cx(placeStyles, 'place-header-top')}>
    <nav className={cx(placeStyles, 'place-breadcrumb print-hide')} aria-label="Breadcrumb">
      <Link to="/places">Places</Link>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{place.name}</span>
    </nav>
    <div className={cx(placeStyles, 'place-header-lead')}>
      <h1 className={cx(placeStyles, 'place-dossier-title')}>{place.full_name}</h1>
      <div className={cx(placeStyles, 'place-header-meta')}>
        <p className={cx(placeStyles, 'place-front-door-summary')}>
          {occupancyRows.rows.length > 0 ? (
            <>
              {formatCountWithUnit(occupancyRows.rows.length, 'relative')} ·{' '}
              {formatYearSpan(occupancyRows.minYear, occupancyRows.maxYear)}
              {!isReadingProfile && (
                <>
                  {' · '}
                  <span className={cx(placeStyles, 'place-coords-inline')} translate="no">
                    {dmsCoords}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className={cx(placeStyles, 'place-coords-inline')} translate="no">
              {dmsCoords}
            </span>
          )}
        </p>
        {(effectivePronunciation || canEdit) && (
          <span className={cx(placeStyles, 'place-meta-sep')} aria-hidden="true">
            ·
          </span>
        )}
        <PlacePronunciationRow
          placeName={place.name}
          effectivePronunciation={effectivePronunciation}
          canEdit={canEdit}
          baseUrl={baseUrl}
          onEditPronunciation={onEditPronunciation}
        />
      </div>
    </div>

    <div className={cx(placeStyles, 'place-utility-actions print-hide')}>
      {occupancyRows.rows.length > 0 && (
        <Link to={`/time?year=${occupancyRows.minYear}`} className={cx(atomStyles, 'ink-link-btn')}>
          See Family in {occupancyRows.minYear} →
        </Link>
      )}
      <Link to={`/map?place=${place.slug}`} className={cx(atomStyles, 'ink-link-btn')}>
        Migration Map →
      </Link>
      {hasPlaceMarginalia && <FolioMarginaliaToggle />}
      {showShareButton && (
        <SharePageButton
          shareKind="place"
          pageTitle={place.full_name}
          className={cx(controlStyles, 'pill-btn')}
        />
      )}
    </div>
  </div>
);

export const PlaceScopeBar: React.FC<{
  readonly scopeMode: PlaceScopeMode;
  readonly onSelectScope: (mode: PlaceScopeMode) => void;
}> = ({ scopeMode, onSelectScope }) => (
  <div
    className={joinClasses(cx(controlStyles, 'filter-bar print-hide'), cx(placeStyles, 'place-scope-bar'))}
  >
    <div className="kl-cluster" role="group" aria-label="Map area filter">
      {SCOPE_MODE_OPTIONS.map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          aria-pressed={scopeMode === mode}
          className={cx(controlStyles, `pill-btn ${scopeMode === mode ? 'active' : ''}`)}
          onClick={() => {
            onSelectScope(mode);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  </div>
);

export interface PlaceWikiCapabilities {
  readonly canEdit: boolean;
  readonly hasRevisionHistory: boolean;
  readonly hasTalk: boolean;
  readonly canUploadMedia: boolean;
}

export function hasAnyPlaceWikiCapability(capabilities: PlaceWikiCapabilities): boolean {
  return (
    capabilities.canEdit ||
    capabilities.hasRevisionHistory ||
    capabilities.hasTalk ||
    capabilities.canUploadMedia
  );
}

export const PlaceWikiActionBarSlot: React.FC<{
  readonly capabilities: PlaceWikiCapabilities;
  readonly wikiTab: WikiEntityTab;
  readonly entityLabel: string;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
}> = ({ capabilities, wikiTab, entityLabel, onSelectTab }) => {
  if (!hasAnyPlaceWikiCapability(capabilities)) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyWikiActionBar
        activeTab={wikiTab}
        onSelectTab={onSelectTab}
        entityLabel={entityLabel}
        shareKind="place"
      />
    </Suspense>
  );
};

export const PlaceWikiTabPanels: React.FC<{
  readonly wikiTab: WikiEntityTab;
  readonly place: Place;
}> = ({ wikiTab, place }) => {
  if (wikiTab === 'history') {
    return (
      <Suspense fallback={null}>
        <LazyRevisionHistoryPanel entityType="place" entityId={place.id} />
      </Suspense>
    );
  }
  if (wikiTab === 'talk') {
    return (
      <Suspense fallback={null}>
        <LazyTalkPanel entityType="place" entityId={place.id} entityTitle={place.full_name} />
      </Suspense>
    );
  }
  return null;
};

export const PlaceEditDrawerSlot: React.FC<{
  readonly wikiTab: WikiEntityTab;
  readonly editInitialSection: EntityEditDrawerSection | undefined;
  readonly place: Place;
  readonly bundle: ArchiveBundle;
  readonly onClose: () => void;
}> = ({ wikiTab, editInitialSection, place, bundle, onClose }) => {
  if (wikiTab !== 'edit') {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyEntityEditDrawer
        open={true}
        initialSection={editInitialSection}
        entityType="place"
        entityId={place.id}
        revisionId={bundle.meta.max_revision_id ?? 1}
        initialData={buildPlaceEditInitialData(place)}
        hasPrimarySource={place.has_primary_source ?? true}
        title={place.full_name}
        onClose={onClose}
      />
    </Suspense>
  );
};
