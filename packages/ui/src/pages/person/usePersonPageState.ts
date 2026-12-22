import type {
  ArchiveBundle,
  ArchiveEvent,
  CoPresenceItem,
  KinloomSiteConfig,
  MediaItem,
  Person,
  Place,
  SourceRecord,
} from '@kinloom/core';
import {
  buildPersonThumbMap,
  computeCoPresenceForEvent,
  computePersonCompleteness,
  getEventsForPerson,
  partitionPersonNarratives,
} from '@kinloom/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { recordRecentlyViewed } from '../../browser/recentlyViewed.js';
import type { LightboxInitialCallout } from '../../components/ArchivalLightbox.js';
import type { OpenMediaOptions } from '../../components/ArchivalMarkdown.js';
import type { RelativeCreateContext } from '../../components/wiki/CreateEntityModal.js';
import type { EntityEditDrawerSection } from '../../components/wiki/EntityEditDrawer.js';
import type { WikiEntityTab } from '../../components/wiki/WikiActionBar.js';
import { isRedactedLivingPlaceholder } from '../../lib/tree/types.js';
import {
  buildImmediateFamily,
  buildTimelineScrubberTicks,
  collectPersonMedia,
  collectPersonResidenceSpans,
  type ImmediateFamilySummary,
  type PersonLightboxState,
} from './personViewModel.js';

const EMPTY_IMMEDIATE_FAMILY: ImmediateFamilySummary = {
  parents: [],
  spouses: [],
  children: [],
  livingParentCount: 0,
  livingSpouseCount: 0,
  livingChildCount: 0,
};

const EMPTY_CO_PRESENCE: readonly CoPresenceItem[] = [];

function formatRecentlyViewedPersonMeta(person: Person): string {
  if (person.is_living) {
    return person.birth_year ? `b. ${person.birth_year}` : 'Living';
  }
  if (!person.birth_year && !person.death_year) {
    return 'Dates unknown';
  }
  return `${person.birth_year || '?'}–${person.death_year || '?'}`;
}

function toggleStringSetItem(prev: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(prev);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function useRecordPersonRecentlyViewed(person: Person | undefined): void {
  useEffect(() => {
    if (!person || isRedactedLivingPlaceholder(person)) {
      return;
    }
    recordRecentlyViewed({
      kind: 'person',
      slug: person.slug,
      label: person.full_name,
      meta: formatRecentlyViewedPersonMeta(person),
    });
  }, [person]);
}

export function usePersonUiState(slug: string | undefined) {
  const [lightbox, setLightbox] = useState<PersonLightboxState>({ kind: 'closed' });
  const [showAllMedia, setShowAllMedia] = useState(false);
  const [showAllNarratives, setShowAllNarratives] = useState(false);
  const [showAllFamilyStories, setShowAllFamilyStories] = useState(false);
  const [expandedNarrativeIds, setExpandedNarrativeIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedSourceNarrativeIds, setExpandedSourceNarrativeIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [wikiTab, setWikiTab] = useState<WikiEntityTab>('read');
  const [editInitialSection, setEditInitialSection] = useState<EntityEditDrawerSection | undefined>(
    undefined
  );
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [wallPrintOpen, setWallPrintOpen] = useState(false);
  const [relativeModal, setRelativeModal] = useState<RelativeCreateContext | null>(null);

  const [prevSlug, setPrevSlug] = useState(slug);
  if (slug !== prevSlug) {
    setPrevSlug(slug);
    setLightbox({ kind: 'closed' });
    setShowAllMedia(false);
    setShowAllNarratives(false);
    setShowAllFamilyStories(false);
    setExpandedNarrativeIds(new Set());
    setExpandedSourceNarrativeIds(new Set());
    setWikiTab('read');
    setEditInitialSection(undefined);
    setWallPrintOpen(false);
    setRelativeModal(null);
  }

  const toggleNarrativeBody = useCallback((narrativeId: string) => {
    setExpandedNarrativeIds((prev) => toggleStringSetItem(prev, narrativeId));
  }, []);

  const toggleNarrativeSources = useCallback((narrativeId: string) => {
    setExpandedSourceNarrativeIds((prev) => toggleStringSetItem(prev, narrativeId));
  }, []);

  const openEditDrawer = useCallback((section?: EntityEditDrawerSection) => {
    setEditInitialSection(section);
    setWikiTab('edit');
  }, []);

  const closeEditDrawer = useCallback(() => {
    setEditInitialSection(undefined);
    setWikiTab('read');
  }, []);

  const selectWikiTab = useCallback((nextTab: WikiEntityTab) => {
    if (nextTab === 'edit') {
      setEditInitialSection(undefined);
    }
    setWikiTab(nextTab);
  }, []);

  const calloutNonceRef = useRef(0);
  const openCitationMedia = useCallback(
    (personMedia: readonly MediaItem[], media: MediaItem, options?: OpenMediaOptions) => {
      calloutNonceRef.current += 1;
      setLightbox(resolveCitationMediaLightboxState(personMedia, media, options, calloutNonceRef.current));
    },
    []
  );

  return {
    lightbox,
    setLightbox,
    openCitationMedia,
    showAllMedia,
    setShowAllMedia,
    showAllNarratives,
    setShowAllNarratives,
    showAllFamilyStories,
    setShowAllFamilyStories,
    expandedNarrativeIds,
    expandedSourceNarrativeIds,
    wikiTab,
    setWikiTab,
    editInitialSection,
    uploadModalOpen,
    setUploadModalOpen,
    wallPrintOpen,
    setWallPrintOpen,
    relativeModal,
    setRelativeModal,
    toggleNarrativeBody,
    toggleNarrativeSources,
    openEditDrawer,
    closeEditDrawer,
    selectWikiTab,
  };
}

export function usePersonArchiveData(options: {
  readonly bundle: ArchiveBundle | null;
  readonly person: Person | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly sourcesById: ReadonlyMap<string, SourceRecord>;
}) {
  const { bundle, person, siteConfig, peopleById, sourcesById } = options;

  const branchLabelById = useMemo(
    () => new Map(siteConfig.branches.map((branch) => [branch.id, branch.label])),
    [siteConfig.branches]
  );

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );

  const personEvents = useMemo(
    () => (bundle && person ? getEventsForPerson(bundle, person.id) : []),
    [bundle, person]
  );

  const personResidenceSpans = useMemo(
    () => (bundle && person ? collectPersonResidenceSpans(bundle, person.id) : []),
    [bundle, person]
  );

  const personMedia = useMemo(
    () => (bundle && person ? collectPersonMedia(bundle, person.id) : []),
    [bundle, person]
  );

  const { biographies: personBiographies, familyStories } = useMemo(
    () =>
      bundle && person
        ? partitionPersonNarratives(bundle.narratives ?? [], person.id)
        : { biographies: [], familyStories: [] },
    [bundle, person]
  );

  const personCompleteness = useMemo(
    () =>
      bundle && person
        ? computePersonCompleteness({
            person,
            personEvents,
            biographyCount: personBiographies.length,
            mediaCount: personMedia.length,
            sourcesById,
          })
        : null,
    [bundle, person, personEvents, personBiographies.length, personMedia.length, sourcesById]
  );

  const immediateFamily = useMemo(
    () => (bundle && person ? buildImmediateFamily(bundle, person.id, peopleById) : EMPTY_IMMEDIATE_FAMILY),
    [bundle, person, peopleById]
  );

  const scrubberItems = useMemo(() => buildTimelineScrubberTicks(personEvents), [personEvents]);

  return {
    branchLabelById,
    personThumbMap,
    personEvents,
    personResidenceSpans,
    personMedia,
    personBiographies,
    familyStories,
    personCompleteness,
    immediateFamily,
    scrubberItems,
  };
}

export function usePersonRadarData(options: {
  readonly bundle: ArchiveBundle | null;
  readonly person: Person | undefined;
  readonly personEvents: readonly ArchiveEvent[];
  readonly activeEvent: ArchiveEvent | null;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
}) {
  const { bundle, person, personEvents, activeEvent, peopleById, placesById } = options;

  const alsoHereByEventId = useMemo(() => {
    const map = new Map<string, readonly CoPresenceItem[]>();
    if (!bundle || !person) {
      return map;
    }
    for (const ev of personEvents) {
      const items = computeCoPresenceForEvent(bundle, ev, person.id, peopleById, placesById);
      if (items.length > 0) {
        map.set(ev.id, items);
      }
    }
    return map;
  }, [bundle, person, personEvents, peopleById, placesById]);

  const alsoHere = activeEvent
    ? (alsoHereByEventId.get(activeEvent.id) ?? EMPTY_CO_PRESENCE)
    : EMPTY_CO_PRESENCE;

  return { alsoHereByEventId, alsoHere };
}

export function resolveCitationMediaLightboxState(
  personMedia: readonly MediaItem[],
  media: MediaItem,
  options?: OpenMediaOptions,
  calloutNonce?: number
): PersonLightboxState {
  const initialCallout: LightboxInitialCallout | undefined =
    options && (options.calloutIndex !== undefined || options.calloutId || options.bbox)
      ? {
          key: `${media.id}:${options.calloutId ?? options.calloutIndex ?? options.bbox?.join(',') ?? ''}:${calloutNonce ?? 0}`,
          calloutIndex: options.calloutIndex,
          calloutId: options.calloutId,
          bbox: options.bbox,
        }
      : undefined;
  const idx = personMedia.findIndex((item) => item.id === media.id);
  return idx !== -1
    ? { kind: 'gallery', index: idx, ...(initialCallout ? { initialCallout } : {}) }
    : { kind: 'single', media, ...(initialCallout ? { initialCallout } : {}) };
}

export function resolveMediaRegionLightboxState(
  personMedia: readonly MediaItem[],
  bundleMedia: readonly MediaItem[] | undefined,
  mediaId: string
): PersonLightboxState | null {
  const galleryIndex = personMedia.findIndex((item) => item.id === mediaId);
  if (galleryIndex !== -1) {
    return { kind: 'gallery', index: galleryIndex };
  }
  const fallbackMedia = bundleMedia?.find((item) => item.id === mediaId);
  if (fallbackMedia) {
    return { kind: 'single', media: fallbackMedia };
  }
  return null;
}
