import type { ArchiveBundle, ArchiveEvent, CoPresenceItem, MediaItem, Person } from '@kinloom/core';
import { findNearestEventForPerson } from '@kinloom/core';
import type React from 'react';
import { Suspense, useCallback, useEffect, useMemo } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { OpenMediaOptions } from '../components/ArchivalMarkdown.js';
import { resolveAssetUrl } from '../components/Atoms.js';
import {
  DiscussionModeProvider,
  useOptionalDiscussionMode,
} from '../components/discussions/DiscussionModeContext.js';
import discussionStyles from '../components/discussions/Discussions.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { lazyImport } from '../components/lazyImport.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../context/ArchiveUiContext.js';
import { useViewerKinshipLabel } from '../context/viewerKinshipBadge.js';
import { useDocumentTitle } from '../hooks/useDocumentTitle.js';
import { cx } from '../lib/cx.js';
import { resolvePersonPortraitUrl } from '../lib/personPortrait.js';
import { trackedImport } from '../lib/trackedImport.js';
import { isRedactedLivingPlaceholder } from '../lib/tree/types.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { PluginSlot } from '../plugins/PluginContext.js';
import personStyles from './PersonPage.module.css';
import { PersonActionStrip } from './person/PersonActionStrip.js';
import { PersonMediaLightbox } from './person/PersonMediaSection.js';
import {
  PersonCompletenessInvite,
  PersonLoadingView,
  PersonNotFoundView,
  PersonReadingSections,
  PersonSectionJumpBar,
  PersonWikiOverlays,
  PersonWikiTabPanels,
} from './person/PersonPageSections.js';
import { PersonProfileHeader } from './person/PersonProfileHeader.js';
import {
  buildPersonSectionJumpItems,
  countUniqueEventPlaces,
  resolvePortraitLightboxState,
} from './person/personViewModel.js';
import {
  resolveMediaRegionLightboxState,
  usePersonArchiveData,
  usePersonRadarData,
  usePersonUiState,
  useRecordPersonRecentlyViewed,
} from './person/usePersonPageState.js';
import { usePersonTimelineSync } from './person/usePersonTimelineSync.js';

const ArchivalWallPrintModal = lazyImport(async () => {
  const m = await import('../components/ArchivalWallPrintModal.js');
  return { default: m.ArchivalWallPrintModal };
});
const LazyDiscussionMarginRail = lazyImport(async () => {
  const m = await import('../components/discussions/DiscussionMarginRail.js');
  return { default: m.DiscussionMarginRail };
});
const LazyTextSelectionPopover = lazyImport(async () => {
  const m = await import('../components/discussions/TextSelectionPopover.js');
  return { default: m.TextSelectionPopover };
});

function buildPivotPersonUrl(
  bundle: ArchiveBundle,
  person: Person,
  activeEvent: ArchiveEvent | null,
  item: CoPresenceItem
): string {
  const nearest = findNearestEventForPerson(bundle, item.person.id, activeEvent?.time_min ?? null);
  const qs = new URLSearchParams();
  if (nearest) {
    qs.set('event', nearest.id);
  }
  qs.set('from', person.slug);
  return `/person/${item.person.slug}?${qs.toString()}`;
}

function normalizeNamesakeBase(fullName: string): string {
  return fullName
    .replace(/\s*\(\d{4}[^)]*\)\s*$/g, '')
    .trim()
    .toLowerCase();
}

const EMPTY_NAMESAKES: readonly Person[] = [];

function findPersonNamesakes(bundle: ArchiveBundle, person: Person): readonly Person[] {
  if (person.is_living) {
    return EMPTY_NAMESAKES;
  }
  const targetBase = normalizeNamesakeBase(person.full_name);
  return bundle.people.filter(
    (other) =>
      other.id !== person.id &&
      !other.is_living &&
      other.full_name !== 'Living' &&
      normalizeNamesakeBase(other.full_name) === targetBase
  );
}

function resolvePersonBySlugOrId(
  slug: string | undefined,
  peopleBySlug: ReadonlyMap<string, Person>,
  peopleById: ReadonlyMap<string, Person>
): Person | undefined {
  if (!slug) {
    return undefined;
  }
  return peopleBySlug.get(slug) ?? peopleById.get(slug);
}

function resolvePersonPageTitle(
  loading: boolean,
  error: string | null,
  bundle: ArchiveBundle | null,
  person: Person | undefined
): string | undefined {
  if (loading) {
    return undefined;
  }
  if (error || !bundle || !person) {
    return KINLOOM_VOCABULARY.person.notFoundHeading;
  }
  if (person.is_living || isRedactedLivingPlaceholder(person)) {
    return 'Living Person';
  }
  return person.full_name;
}

const PersonDiscussionWorkspace: React.FC<{
  readonly isReadingView: boolean;
  readonly children: React.ReactNode;
}> = ({ isReadingView, children }) => {
  const discussion = useOptionalDiscussionMode();
  const showRail = Boolean(isReadingView && discussion?.isAvailable && discussion.isDiscussionMode);
  if (!showRail) {
    return <>{children}</>;
  }
  return (
    <div className={cx(discussionStyles, 'discussion-split-layout-active')}>
      <div className={cx(discussionStyles, 'discussion-main-column')}>{children}</div>
      <Suspense fallback={null}>
        <LazyDiscussionMarginRail />
      </Suspense>
      <Suspense fallback={null}>
        <LazyTextSelectionPopover />
      </Suspense>
    </div>
  );
};

function resolveNextMediaRegionLightboxState(
  prev: ReturnType<typeof usePersonUiState>['lightbox'],
  personMedia: readonly MediaItem[],
  bundleMedia: readonly MediaItem[] | undefined,
  mediaId: string
): ReturnType<typeof usePersonUiState>['lightbox'] {
  if (
    (prev.kind === 'gallery' && personMedia[prev.index]?.id === mediaId) ||
    (prev.kind === 'single' && prev.media.id === mediaId)
  ) {
    return prev;
  }
  return resolveMediaRegionLightboxState(personMedia, bundleMedia, mediaId) ?? prev;
}

interface PersonPageLoadedViewProps {
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly siteConfig: ReturnType<typeof useArchiveData>['siteConfig'];
  readonly baseUrl: string;
  readonly capabilities: ReturnType<typeof useArchiveData>['capabilities'];
  readonly peopleById: ReturnType<typeof useArchiveData>['peopleById'];
  readonly placesById: ReturnType<typeof useArchiveData>['placesById'];
  readonly sourcesById: ReturnType<typeof useArchiveData>['sourcesById'];
  readonly pronunciations: ReturnType<typeof useArchiveData>['pronunciations'];
  readonly data: ReturnType<typeof usePersonArchiveData>;
  readonly ui: ReturnType<typeof usePersonUiState>;
  readonly activeEvent: ArchiveEvent | null;
  readonly setActiveEventId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly timelineStore: ReturnType<typeof usePersonTimelineSync>['timelineStore'];
  readonly alsoHereByEventId: ReturnType<typeof usePersonRadarData>['alsoHereByEventId'];
  readonly alsoHere: ReturnType<typeof usePersonRadarData>['alsoHere'];
  readonly personNamesakes: readonly Person[];
  readonly onOpenCitationMedia: (media: MediaItem, options?: OpenMediaOptions) => void;
  readonly onOpenMediaRegion: (mediaId: string) => void;
  readonly resolveCitationMediaUrl: (media: MediaItem) => string | null;
  readonly onPivotPerson: (item: CoPresenceItem) => void;
  readonly onExportPersonGedcom: () => void;
  readonly onInspectSource: (sourceId: string) => void;
}

const PersonPageLoadedView: React.FC<PersonPageLoadedViewProps> = ({
  person,
  bundle,
  siteConfig,
  baseUrl,
  capabilities,
  peopleById,
  placesById,
  sourcesById,
  pronunciations,
  data,
  ui,
  activeEvent,
  setActiveEventId,
  cardRefs,
  timelineStore,
  alsoHereByEventId,
  alsoHere,
  personNamesakes,
  onOpenCitationMedia,
  onOpenMediaRegion,
  resolveCitationMediaUrl,
  onPivotPerson,
  onExportPersonGedcom,
  onInspectSource,
}) => {
  const branchLabel = person.branch ? (data.branchLabelById.get(person.branch) ?? person.branch) : null;
  const viewerKinship = useViewerKinshipLabel(person.id);
  const resolvedPortraitUrl = resolvePersonPortraitUrl(person, data.personThumbMap, {
    preferFullResolution: true,
  });
  const isReadingView = ui.wikiTab !== 'history' && ui.wikiTab !== 'talk';
  const isRedactedPerson = isRedactedLivingPlaceholder(person);
  const canUploadPersonMedia = Boolean(capabilities.canUploadMedia && !person.is_living && !isRedactedPerson);
  const sectionJumpItems = buildPersonSectionJumpItems({
    biographyCount: data.personBiographies.length,
    familyStoryCount: data.familyStories.length,
    mediaCount: data.personMedia.length,
    eventCount: data.personEvents.length,
  });

  return (
    <DiscussionModeProvider
      entityType="person"
      entityId={person.id}
      fallbackRevisionId={bundle.meta.max_revision_id ?? 1}
      onOpenMediaRegion={onOpenMediaRegion}
    >
      <div>
        <ExplorerTopBar />

        <div className={cx(personStyles, 'explorer-split')}>
          <main id="main-content" className={cx(personStyles, 'narrative-pane')}>
            <PersonProfileHeader
              person={person}
              portraitUrl={resolvedPortraitUrl}
              baseUrl={baseUrl}
              branchLabel={branchLabel}
              completeness={data.personCompleteness}
              routePlaceCount={countUniqueEventPlaces(data.personEvents)}
              canEdit={capabilities.canEdit}
              pronunciations={pronunciations}
              immediateFamily={data.immediateFamily}
              residenceSpans={data.personResidenceSpans}
              placesById={placesById}
              namesakes={personNamesakes}
              actionControls={
                <PersonActionStrip
                  capabilities={capabilities}
                  wikiTab={ui.wikiTab}
                  entityLabel={person.full_name}
                  isLiving={person.is_living}
                  isRedactedPerson={isRedactedPerson}
                  mediaCount={data.personMedia.length}
                  onSelectTab={ui.selectWikiTab}
                  onUploadMedia={() => {
                    ui.setUploadModalOpen(true);
                  }}
                  onExportGedcom={onExportPersonGedcom}
                />
              }
              onOpenPortraitLightbox={() => {
                const next = resolvePortraitLightboxState(person, data.personMedia, resolvedPortraitUrl);
                if (next) {
                  ui.setLightbox(next);
                }
              }}
              onEditPronunciation={() => {
                ui.openEditDrawer('pronunciation');
              }}
              onExportGedcom={onExportPersonGedcom}
              onOpenWallPrint={() => {
                ui.setWallPrintOpen(true);
              }}
              onOpenRelativeModal={ui.setRelativeModal}
            />

            {viewerKinship && (
              <div className={cx(personStyles, 'person-viewer-kinship-bar')}>
                <Link
                  to={viewerKinship.kinshipHref}
                  className={cx(personStyles, 'person-viewer-kinship-chip')}
                  data-testid="person-viewer-kinship-chip"
                >
                  <span>{viewerKinship.chipText}</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            )}

            <PersonCompletenessInvite
              isReadingView={isReadingView}
              completeness={data.personCompleteness}
              biographyCount={data.personBiographies.length}
              canEdit={capabilities.canEdit}
              hasTalk={capabilities.hasTalk}
              onOpenEdit={() => {
                ui.openEditDrawer(undefined);
              }}
              onOpenUpload={() => {
                ui.setUploadModalOpen(true);
              }}
              onOpenTalk={() => {
                ui.setWikiTab('talk');
              }}
            />

            <PersonWikiTabPanels wikiTab={ui.wikiTab} person={person} />

            <PersonSectionJumpBar isReadingView={isReadingView} items={sectionJumpItems} />

            <PersonDiscussionWorkspace isReadingView={isReadingView}>
              <PersonReadingSections
                isReadingView={isReadingView}
                person={person}
                bundle={bundle}
                baseUrl={baseUrl}
                peopleById={peopleById}
                placesById={placesById}
                sourcesById={sourcesById}
                personBiographies={data.personBiographies}
                familyStories={data.familyStories}
                personMedia={data.personMedia}
                personEvents={data.personEvents}
                activeEvent={activeEvent}
                timelineStore={timelineStore}
                scrubberItems={data.scrubberItems}
                alsoHereByEventId={alsoHereByEventId}
                alsoHere={alsoHere}
                canEdit={capabilities.canEdit}
                canUploadMedia={canUploadPersonMedia}
                cardRefs={cardRefs}
                showAllNarratives={ui.showAllNarratives}
                showAllFamilyStories={ui.showAllFamilyStories}
                showAllMedia={ui.showAllMedia}
                expandedNarrativeIds={ui.expandedNarrativeIds}
                expandedSourceNarrativeIds={ui.expandedSourceNarrativeIds}
                onToggleShowAllNarratives={() => {
                  ui.setShowAllNarratives((v) => !v);
                }}
                onToggleShowAllFamilyStories={() => {
                  ui.setShowAllFamilyStories((v) => !v);
                }}
                onToggleShowAllMedia={() => {
                  ui.setShowAllMedia((v) => !v);
                }}
                onToggleNarrativeBody={ui.toggleNarrativeBody}
                onToggleNarrativeSources={ui.toggleNarrativeSources}
                onInspectSource={onInspectSource}
                onOpenMedia={onOpenCitationMedia}
                onOpenGalleryIndex={(index) => {
                  ui.setLightbox({ kind: 'gallery', index });
                }}
                onUploadMedia={() => {
                  ui.setUploadModalOpen(true);
                }}
                resolveMediaUrl={resolveCitationMediaUrl}
                onSelectEventId={setActiveEventId}
                onPivotPerson={onPivotPerson}
                onOpenEdit={() => {
                  ui.openEditDrawer(undefined);
                }}
              />
            </PersonDiscussionWorkspace>

            <div className={cx(personStyles, 'person-archival-footer-meta')}>
              <PluginSlot name="personDetail" person={person} />
            </div>
          </main>
        </div>

        <PersonWikiOverlays
          person={person}
          bundle={bundle}
          wikiTab={ui.wikiTab}
          editInitialSection={ui.editInitialSection}
          uploadModalOpen={ui.uploadModalOpen}
          relativeModal={ui.relativeModal}
          onCloseEdit={ui.closeEditDrawer}
          onCloseUpload={() => {
            ui.setUploadModalOpen(false);
          }}
          onCloseRelativeModal={() => {
            ui.setRelativeModal(null);
          }}
        />

        <PersonMediaLightbox
          lightbox={ui.lightbox}
          personMedia={data.personMedia}
          baseUrl={baseUrl}
          shareIsLiving={person.is_living || isRedactedPerson}
          onSetLightbox={ui.setLightbox}
          onChangeCallout={ui.changeLightboxCallout}
        />
        {ui.wallPrintOpen && (
          <Suspense fallback={null}>
            <ArchivalWallPrintModal
              open={ui.wallPrintOpen}
              bundle={bundle}
              familyName={siteConfig.site.familyName}
              baseUrl={baseUrl}
              branches={siteConfig.branches}
              initialFocalPersonId={person.id}
              onClose={() => {
                ui.setWallPrintOpen(false);
              }}
            />
          </Suspense>
        )}
        <KinloomFooter />
      </div>
    </DiscussionModeProvider>
  );
};

export const PersonPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (location.search.includes('item=') || location.search.includes('discussion=')) {
      void trackedImport(() => import('./person/PersonMediaLightboxContent.js'));
    }
  }, [location.search]);
  const {
    siteConfig,
    baseUrl,
    bundle,
    capabilities,
    loading,
    error,
    peopleById,
    peopleBySlug,
    placesById,
    sourcesById,
    pronunciations,
    reloadArchive,
  } = useArchiveData();
  const { openSourceInspector } = useArchiveUiActions();

  const person = resolvePersonBySlugOrId(slug, peopleBySlug, peopleById);
  useRecordPersonRecentlyViewed(person);

  useDocumentTitle(resolvePersonPageTitle(loading, error, bundle, person), {
    siteTitle: siteConfig.site.title,
    enabled: !loading,
  });

  const data = usePersonArchiveData({ bundle, person, siteConfig, peopleById, sourcesById });
  const ui = usePersonUiState(slug, {
    personMedia: data.personMedia,
    bundleMedia: bundle?.media,
    bundle: bundle ?? undefined,
  });
  const { activeEvent, setActiveEventId, cardRefs, timelineStore } = usePersonTimelineSync(
    slug,
    person,
    data.personEvents,
    { subscribeActiveEvent: false }
  );
  const { alsoHereByEventId, alsoHere } = usePersonRadarData({
    bundle,
    person,
    personEvents: data.personEvents,
    activeEvent,
    peopleById,
    placesById,
  });
  const personNamesakes = useMemo(
    () => (bundle && person ? findPersonNamesakes(bundle, person) : EMPTY_NAMESAKES),
    [bundle, person]
  );

  const handleOpenCitationMedia = useCallback(
    (media: MediaItem, options?: OpenMediaOptions) => {
      ui.openCitationMedia(data.personMedia, media, options);
    },
    [data.personMedia, ui.openCitationMedia]
  );

  const handleOpenMediaRegion = useCallback(
    (mediaId: string) => {
      if (!bundle) {
        return;
      }
      ui.setLightbox((prev) =>
        resolveNextMediaRegionLightboxState(prev, data.personMedia, bundle.media, mediaId)
      );
    },
    [bundle, data.personMedia, ui.setLightbox]
  );

  const resolveCitationMediaUrl = useCallback(
    (media: MediaItem): string | null => resolveAssetUrl(media.thumb_file || media.file, baseUrl) || null,
    [baseUrl]
  );

  const handlePivotPerson = useCallback(
    (item: CoPresenceItem) => {
      if (!bundle || !person) {
        return;
      }
      void navigate(buildPivotPersonUrl(bundle, person, timelineStore.getActiveEvent(), item));
    },
    [bundle, person, timelineStore, navigate]
  );

  const handleExportPersonGedcom = useCallback(() => {
    if (!bundle || !person) {
      return;
    }
    void trackedImport(() => import('../browser/download.js')).then(({ triggerPersonGedcomDownload }) => {
      triggerPersonGedcomDownload({ person, bundle, placesById, sourcesById, siteConfig });
    });
  }, [bundle, person, placesById, sourcesById, siteConfig]);

  const handleInspectSource = useCallback(
    (sourceId: string) => {
      openSourceInspector({ sourceId });
    },
    [openSourceInspector]
  );

  if (loading) {
    return <PersonLoadingView />;
  }
  if (error || !bundle || !person) {
    return <PersonNotFoundView error={error} onReload={reloadArchive} />;
  }

  return (
    <PersonPageLoadedView
      person={person}
      bundle={bundle}
      siteConfig={siteConfig}
      baseUrl={baseUrl}
      capabilities={capabilities}
      peopleById={peopleById}
      placesById={placesById}
      sourcesById={sourcesById}
      pronunciations={pronunciations}
      data={data}
      ui={ui}
      activeEvent={activeEvent}
      setActiveEventId={setActiveEventId}
      cardRefs={cardRefs}
      timelineStore={timelineStore}
      alsoHereByEventId={alsoHereByEventId}
      alsoHere={alsoHere}
      personNamesakes={personNamesakes}
      onOpenCitationMedia={handleOpenCitationMedia}
      onOpenMediaRegion={handleOpenMediaRegion}
      resolveCitationMediaUrl={resolveCitationMediaUrl}
      onPivotPerson={handlePivotPerson}
      onExportPersonGedcom={handleExportPersonGedcom}
      onInspectSource={handleInspectSource}
    />
  );
};
