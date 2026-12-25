import { resolvePlacePronunciation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { resolveAssetUrl } from '../components/Atoms.js';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { LocalSurveyMap } from '../components/LocalSurveyMap.js';
import type { EntityEditDrawerSection } from '../components/wiki/EntityEditDrawer.js';
import type { WikiEntityTab } from '../components/wiki/WikiActionBar.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../context/ArchiveUiContext.js';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import { cx, joinClasses } from '../lib/cx.js';
import { formatGeographicCoordinates } from '../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { PluginSlot } from '../plugins/PluginContext.js';
import layoutStyles from '../styles/Layout.module.css';
import placeStyles from './PlacePage.module.css';
import {
  hasAnyPlaceWikiCapability,
  PlaceEditDrawerSlot,
  PlaceLoadingView,
  PlaceNotFoundView,
  PlacePageHeader,
  PlaceScopeBar,
  PlaceWikiActionBarSlot,
  PlaceWikiTabPanels,
} from './place/PlacePageHeader.js';
import {
  PlaceHistoricalProfileSection,
  PlaceLocalHistorySection,
  PlaceOccupancySection,
} from './place/PlaceSections.js';
import {
  buildPlaceDetailSearchParams,
  buildPlacePhotoMedia,
  type PlaceScopeMode,
  parsePlaceDetailSearchParams,
} from './place/placeViewModel.js';
import {
  hasPlaceMarginaliaData,
  usePlacePageData,
  useRecordPlaceRecentlyViewed,
} from './place/usePlacePageData.js';

export const PlacePage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    siteConfig,
    bundle,
    baseUrl,
    capabilities,
    placesBySlug,
    placesById,
    peopleById,
    sourcesById,
    pronunciations,
    loading,
    error,
    reloadArchive,
  } = useArchiveData();
  const { openSearch } = useArchiveUiActions();

  const { scope: scopeMode, decade: decadeFilter } = useMemo(
    () => parsePlaceDetailSearchParams(searchParams),
    [searchParams]
  );

  const [wikiTab, setWikiTab] = useState<WikiEntityTab>('read');
  const [editInitialSection, setEditInitialSection] = useState<EntityEditDrawerSection | undefined>(
    undefined
  );

  const handleSelectScope = useCallback(
    (nextScope: PlaceScopeMode) => {
      setSearchParams(
        buildPlaceDetailSearchParams(searchParams, { scope: nextScope, decade: decadeFilter }),
        { replace: false }
      );
    },
    [searchParams, decadeFilter, setSearchParams]
  );

  const handleSelectDecade = useCallback(
    (nextDecade: string) => {
      setSearchParams(buildPlaceDetailSearchParams(searchParams, { scope: scopeMode, decade: nextDecade }), {
        replace: false,
      });
    },
    [searchParams, scopeMode, setSearchParams]
  );

  const handleSelectWikiTab = useCallback((nextTab: WikiEntityTab) => {
    if (nextTab === 'edit') {
      setEditInitialSection(undefined);
    }
    setWikiTab(nextTab);
  }, []);

  const handleEditPronunciation = useCallback(() => {
    setEditInitialSection('pronunciation');
    setWikiTab('edit');
  }, []);

  const handleCloseEditDrawer = useCallback(() => {
    setEditInitialSection(undefined);
    setWikiTab('read');
  }, []);

  const place = slug ? (placesBySlug.get(slug) ?? placesById.get(slug)) : undefined;
  useRecordPlaceRecentlyViewed(place);

  const placePageTitle = loading
    ? undefined
    : error || !bundle || !place
      ? KINLOOM_VOCABULARY.place.notFoundHeading
      : place.name;
  useDocumentTitle(placePageTitle, {
    siteTitle: siteConfig.site.title,
    enabled: !loading,
  });

  const {
    ancestorIds,
    occupancyRows,
    personThumbMap,
    scopeLocalRecords,
    recordDecades,
    effectiveDecadeFilter,
    localRecords,
  } = usePlacePageData({ bundle, place, scopeMode, decadeFilter, placesById, peopleById });

  if (loading) {
    return <PlaceLoadingView />;
  }
  if (error || !bundle || !place) {
    return <PlaceNotFoundView error={error} onReload={reloadArchive} onOpenSearch={openSearch} />;
  }

  const placePhotoSrc = place.photo_url ? resolveAssetUrl(place.photo_url, baseUrl) : '';
  const placePhotoMedia = buildPlacePhotoMedia(place);
  const effectivePronunciation = resolvePlacePronunciation(place, pronunciations);
  const isReadingProfile = wikiTab !== 'history' && wikiTab !== 'talk';
  const showHeaderShareButton = !hasAnyPlaceWikiCapability(capabilities);
  const hasPlaceMarginalia = hasPlaceMarginaliaData(place, scopeLocalRecords);
  const dmsCoords = formatGeographicCoordinates(place.lat, place.lng, 'dms');

  return (
    <div>
      <ExplorerTopBar />
      <main
        id="main-content"
        className={joinClasses(cx(layoutStyles, 'place-page'), cx(placeStyles, 'place-folio-shell'))}
      >
        <section className={cx(layoutStyles, 'place-map-box')}>
          <PlacePageHeader
            place={place}
            occupancyRows={occupancyRows}
            dmsCoords={dmsCoords}
            isReadingProfile={isReadingProfile}
            effectivePronunciation={effectivePronunciation}
            canEdit={capabilities.canEdit}
            showShareButton={showHeaderShareButton}
            baseUrl={baseUrl}
            hasPlaceMarginalia={hasPlaceMarginalia}
            onEditPronunciation={handleEditPronunciation}
          />

          <PlaceWikiActionBarSlot
            capabilities={capabilities}
            wikiTab={wikiTab}
            entityLabel={place.full_name}
            onSelectTab={handleSelectWikiTab}
          />

          <PluginSlot name="placeDetail" place={place} />

          <PlaceWikiTabPanels wikiTab={wikiTab} place={place} />

          {isReadingProfile && (
            <div className={cx(placeStyles, 'place-survey-stage')}>
              <PlaceScopeBar scopeMode={scopeMode} onSelectScope={handleSelectScope} />
              <LocalSurveyMap
                center={place}
                allPlaces={bundle.places}
                scopeMode={scopeMode}
                excludeIds={ancestorIds}
              />
            </div>
          )}
        </section>

        {isReadingProfile && (
          <>
            <PlaceHistoricalProfileSection
              place={place}
              placePhotoSrc={placePhotoSrc}
              placePhotoMedia={placePhotoMedia}
              sourcesById={sourcesById}
              baseUrl={baseUrl}
            />
            <PlaceOccupancySection
              occupancyRows={occupancyRows}
              personThumbMap={personThumbMap}
              baseUrl={baseUrl}
            />
            <PlaceLocalHistorySection
              localRecords={localRecords}
              totalScopeRecordCount={scopeLocalRecords.length}
              recordDecades={recordDecades}
              effectiveDecadeFilter={effectiveDecadeFilter}
              sourcesById={sourcesById}
              onSelectDecade={handleSelectDecade}
            />
          </>
        )}
      </main>
      <PlaceEditDrawerSlot
        wikiTab={wikiTab}
        editInitialSection={editInitialSection}
        place={place}
        bundle={bundle}
        onClose={handleCloseEditDrawer}
      />
      <KinloomFooter />
    </div>
  );
};
