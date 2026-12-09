import type {
  ArchiveBundle,
  ArchiveEvent,
  CoPresenceItem,
  MediaItem,
  Narrative,
  Person,
  PersonCompletenessSummary,
  Place,
  SourceRecord,
} from '@kinloom/core';
import type React from 'react';
import { Suspense } from 'react';
import { Link } from 'react-router-dom';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import type { EntityEditDrawerSection } from '../../components/wiki/EntityEditDrawer.js';
import type { WikiEntityTab } from '../../components/wiki/WikiActionBar.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { cx } from '../../lib/cx.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import personStyles from '../PersonPage.module.css';
import { PersonLifeTimelineSection } from './PersonLifeTimelineSection.js';
import { PersonMediaSection } from './PersonMediaSection.js';
import { PersonNarrativesSection } from './PersonNarrativesSection.js';
import { buildPersonEditInitialData, type TimelineScrubberTick } from './personViewModel.js';

const LazyCreateEntityModal = lazyImport(async () => ({
  default: (await import('../../components/wiki/CreateEntityModal.js')).CreateEntityModal,
}));
const LazyEntityEditDrawer = lazyImport(async () => ({
  default: (await import('../../components/wiki/EntityEditDrawer.js')).EntityEditDrawer,
}));
const LazyMediaUploaderModal = lazyImport(async () => ({
  default: (await import('../../components/wiki/MediaUploaderModal.js')).MediaUploaderModal,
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

export const PersonLoadingView: React.FC = () => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      Loading archive…
    </main>
  </div>
);

export const PersonNotFoundView: React.FC<{
  readonly error: string | null;
  readonly onReload: () => void;
}> = ({ error, onReload }) => (
  <div>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'index-page')}>
      <h1>{KINLOOM_VOCABULARY.person.notFoundHeading}</h1>
      <p>{formatReaderLoadError(error, 'We could not find that person in the archive.')}</p>
      <div className={cx(personStyles, 'person-not-found-actions')}>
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
        <Link to="/" className={cx(controlStyles, 'pill-btn')}>
          {KINLOOM_VOCABULARY.person.returnToPeople}
        </Link>
      </div>
    </main>
    <KinloomFooter />
  </div>
);

function shouldShowCompletenessInvite(options: {
  readonly isReadingView: boolean;
  readonly completeness: PersonCompletenessSummary | null;
  readonly biographyCount: number;
  readonly canEdit: boolean;
  readonly hasTalk: boolean;
}): boolean {
  const { isReadingView, completeness, biographyCount, canEdit, hasTalk } = options;
  if (!isReadingView || !completeness || completeness.inviteCopy === null) {
    return false;
  }
  if (!canEdit && !hasTalk) {
    return false;
  }
  return (
    completeness.tier === 'oral_seed' || (completeness.tier === 'partially_cited' && biographyCount === 0)
  );
}

export const PersonCompletenessInvite: React.FC<{
  readonly isReadingView: boolean;
  readonly completeness: PersonCompletenessSummary | null;
  readonly biographyCount: number;
  readonly canEdit: boolean;
  readonly hasTalk: boolean;
  readonly onOpenEdit: () => void;
  readonly onOpenUpload: () => void;
  readonly onOpenTalk: () => void;
}> = ({
  isReadingView,
  completeness,
  biographyCount,
  canEdit,
  hasTalk,
  onOpenEdit,
  onOpenUpload,
  onOpenTalk,
}) => {
  if (
    !shouldShowCompletenessInvite({ isReadingView, completeness, biographyCount, canEdit, hasTalk }) ||
    !completeness
  ) {
    return null;
  }

  return (
    <div className={cx(personStyles, 'person-completeness-invite print-hide')}>
      <p className={cx(personStyles, 'person-completeness-invite-copy')}>{completeness.inviteCopy}</p>
      <div className={cx(personStyles, 'person-completeness-invite-actions')}>
        {canEdit ? (
          <>
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onOpenEdit}>
              Edit Profile
            </button>
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onOpenUpload}>
              Add Photo
            </button>
          </>
        ) : (
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onOpenTalk}>
            Share a Family Note
          </button>
        )}
      </div>
    </div>
  );
};

export const PersonSectionJumpBar: React.FC<{
  readonly isReadingView: boolean;
  readonly items: readonly { readonly id: string; readonly label: string }[];
}> = ({ isReadingView, items }) => {
  if (!isReadingView || items.length < 2) {
    return null;
  }
  return (
    <nav
      className={cx(personStyles, 'person-section-jump-bar print-hide')}
      aria-label="Jump to profile section"
    >
      {items.map((item) => (
        <a key={item.id} href={`#${item.id}`} className={cx(personStyles, 'person-section-jump-link')}>
          {item.label}
        </a>
      ))}
    </nav>
  );
};

export interface PersonWikiCapabilities {
  readonly canEdit: boolean;
  readonly hasRevisionHistory: boolean;
  readonly hasTalk: boolean;
  readonly canUploadMedia: boolean;
}

export const PersonWikiActionBarSlot: React.FC<{
  readonly capabilities: PersonWikiCapabilities;
  readonly wikiTab: WikiEntityTab;
  readonly entityLabel: string;
  readonly isLiving?: boolean | undefined;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
  readonly onUploadMedia: () => void;
}> = ({ capabilities, wikiTab, entityLabel, isLiving = false, onSelectTab, onUploadMedia }) => {
  const hasAnyCapability =
    capabilities.canEdit ||
    capabilities.hasRevisionHistory ||
    capabilities.hasTalk ||
    capabilities.canUploadMedia;
  const effectiveIsLiving = isLiving || entityLabel.trim().toLowerCase() === 'living';
  if (!hasAnyCapability) {
    return (
      <div
        className={cx(wikiChromeStyles, 'wiki-action-bar print-hide')}
        role="region"
        aria-label={effectiveIsLiving ? 'Page actions' : `Actions for ${entityLabel}`}
      >
        <div className={cx(wikiChromeStyles, 'wiki-action-secondary')}>
          <SharePageButton
            pageTitle={entityLabel}
            isLiving={effectiveIsLiving}
            className={cx(controlStyles, 'pill-btn')}
          />
        </div>
      </div>
    );
  }
  return (
    <Suspense fallback={null}>
      <LazyWikiActionBar
        activeTab={wikiTab}
        onSelectTab={onSelectTab}
        onUploadMedia={onUploadMedia}
        entityLabel={entityLabel}
        isLiving={effectiveIsLiving}
      />
    </Suspense>
  );
};

export const PersonWikiTabPanels: React.FC<{
  readonly wikiTab: WikiEntityTab;
  readonly person: Person;
}> = ({ wikiTab, person }) => {
  if (wikiTab === 'history') {
    return (
      <Suspense fallback={null}>
        <LazyRevisionHistoryPanel entityType="person" entityId={person.id} />
      </Suspense>
    );
  }
  if (wikiTab === 'talk') {
    return (
      <Suspense fallback={null}>
        <LazyTalkPanel entityType="person" entityId={person.id} entityTitle={person.full_name} />
      </Suspense>
    );
  }
  return null;
};

export const PersonReadingSections: React.FC<{
  readonly isReadingView: boolean;
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly baseUrl: string;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly personBiographies: readonly Narrative[];
  readonly familyStories: readonly Narrative[];
  readonly personMedia: readonly MediaItem[];
  readonly personEvents: readonly ArchiveEvent[];
  readonly activeEvent: ArchiveEvent | null;
  readonly scrubberItems: readonly TimelineScrubberTick[];
  readonly alsoHereByEventId: ReadonlyMap<string, readonly CoPresenceItem[]>;
  readonly alsoHere: readonly CoPresenceItem[];
  readonly canEdit: boolean;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly showAllNarratives: boolean;
  readonly showAllFamilyStories: boolean;
  readonly showAllMedia: boolean;
  readonly expandedNarrativeIds: ReadonlySet<string>;
  readonly expandedSourceNarrativeIds: ReadonlySet<string>;
  readonly onToggleShowAllNarratives: () => void;
  readonly onToggleShowAllFamilyStories: () => void;
  readonly onToggleShowAllMedia: () => void;
  readonly onToggleNarrativeBody: (narrativeId: string) => void;
  readonly onToggleNarrativeSources: (narrativeId: string) => void;
  readonly onInspectSource: (sourceId: string) => void;
  readonly onOpenMedia: (media: MediaItem) => void;
  readonly onOpenGalleryIndex: (index: number) => void;
  readonly resolveMediaUrl: (media: MediaItem) => string | null;
  readonly onSelectEventId: (eventId: string) => void;
  readonly onPivotPerson: (item: CoPresenceItem) => void;
  readonly onOpenEdit: () => void;
}> = ({
  isReadingView,
  person,
  bundle,
  baseUrl,
  peopleById,
  placesById,
  sourcesById,
  personBiographies,
  familyStories,
  personMedia,
  personEvents,
  activeEvent,
  scrubberItems,
  alsoHereByEventId,
  alsoHere,
  canEdit,
  cardRefs,
  showAllNarratives,
  showAllFamilyStories,
  showAllMedia,
  expandedNarrativeIds,
  expandedSourceNarrativeIds,
  onToggleShowAllNarratives,
  onToggleShowAllFamilyStories,
  onToggleShowAllMedia,
  onToggleNarrativeBody,
  onToggleNarrativeSources,
  onInspectSource,
  onOpenMedia,
  onOpenGalleryIndex,
  resolveMediaUrl,
  onSelectEventId,
  onPivotPerson,
  onOpenEdit,
}) => {
  if (!isReadingView) {
    return null;
  }
  const showRelatedSlot = !person.is_living && person.full_name !== 'Living';
  return (
    <>
      <PersonNarrativesSection
        variant="biography"
        sectionId="person-biography"
        heading={KINLOOM_VOCABULARY.person.biographyHeading}
        narratives={personBiographies}
        showAll={showAllNarratives}
        onToggleShowAll={onToggleShowAllNarratives}
        expandedNarrativeIds={expandedNarrativeIds}
        expandedSourceNarrativeIds={expandedSourceNarrativeIds}
        onToggleNarrativeBody={onToggleNarrativeBody}
        onToggleNarrativeSources={onToggleNarrativeSources}
        person={person}
        bundle={bundle}
        peopleById={peopleById}
        placesById={placesById}
        sourcesById={sourcesById}
        baseUrl={baseUrl}
        onInspectSource={onInspectSource}
        onOpenMedia={onOpenMedia}
        resolveMediaUrl={resolveMediaUrl}
      />

      <PersonNarrativesSection
        variant="familyStories"
        sectionId="person-family-stories"
        heading="Family Stories"
        narratives={familyStories}
        showAll={showAllFamilyStories}
        onToggleShowAll={onToggleShowAllFamilyStories}
        expandedNarrativeIds={expandedNarrativeIds}
        expandedSourceNarrativeIds={expandedSourceNarrativeIds}
        onToggleNarrativeBody={onToggleNarrativeBody}
        onToggleNarrativeSources={onToggleNarrativeSources}
        person={person}
        bundle={bundle}
        peopleById={peopleById}
        placesById={placesById}
        sourcesById={sourcesById}
        baseUrl={baseUrl}
        onInspectSource={onInspectSource}
        onOpenMedia={onOpenMedia}
        resolveMediaUrl={resolveMediaUrl}
      />

      <PersonMediaSection
        personMedia={personMedia}
        baseUrl={baseUrl}
        showAllMedia={showAllMedia}
        onToggleShowAll={onToggleShowAllMedia}
        onOpenGalleryIndex={onOpenGalleryIndex}
      />

      {showRelatedSlot && <PluginSlot name="personRelated" person={person} />}

      <PersonLifeTimelineSection
        person={person}
        personEvents={personEvents}
        activeEvent={activeEvent}
        scrubberItems={scrubberItems}
        placesById={placesById}
        sourcesById={sourcesById}
        alsoHereByEventId={alsoHereByEventId}
        alsoHere={alsoHere}
        canEdit={canEdit}
        cardRefs={cardRefs}
        onSelectEventId={onSelectEventId}
        onPivotPerson={onPivotPerson}
        onOpenEdit={onOpenEdit}
      />
    </>
  );
};

export const PersonWikiOverlays: React.FC<{
  readonly person: Person;
  readonly bundle: ArchiveBundle;
  readonly wikiTab: WikiEntityTab;
  readonly editInitialSection: EntityEditDrawerSection | undefined;
  readonly uploadModalOpen: boolean;
  readonly relativeModal: RelativeCreateContext | null;
  readonly onCloseEdit: () => void;
  readonly onCloseUpload: () => void;
  readonly onCloseRelativeModal: () => void;
}> = ({
  person,
  bundle,
  wikiTab,
  editInitialSection,
  uploadModalOpen,
  relativeModal,
  onCloseEdit,
  onCloseUpload,
  onCloseRelativeModal,
}) => (
  <>
    {wikiTab === 'edit' && (
      <Suspense fallback={null}>
        <LazyEntityEditDrawer
          open={true}
          initialSection={editInitialSection}
          entityType="person"
          entityId={person.id}
          revisionId={bundle.meta.max_revision_id ?? 1}
          initialData={buildPersonEditInitialData(person)}
          hasPrimarySource={person.has_primary_source ?? true}
          title={person.full_name}
          onClose={onCloseEdit}
        />
      </Suspense>
    )}
    {uploadModalOpen && (
      <Suspense fallback={null}>
        <LazyMediaUploaderModal open={true} defaultPersonId={person.id} onClose={onCloseUpload} />
      </Suspense>
    )}
    {relativeModal !== null && (
      <Suspense fallback={null}>
        <LazyCreateEntityModal open={true} relativeContext={relativeModal} onClose={onCloseRelativeModal} />
      </Suspense>
    )}
  </>
);
