import type { ArchivalMediaKind, PronunciationCoverage, SearchResultKind } from '@kinloom/core';

/**
 * Canonical DDD Ubiquitous Language for Kinloom UI surfaces.
 * See `docs/ubiquitous-language.md` for definitions and deprecated synonyms.
 */
export const MEDIA_KIND_LABELS: Readonly<Record<ArchivalMediaKind, string>> = {
  portrait: 'Portrait',
  family_photo: 'Family Photo',
  headstone: 'Headstone',
  record_scan: 'Record Scan',
  document_scan: 'Document Scan',
  milestone: 'Milestone Photo',
  video_story: 'Video Story',
  audio_oral_history: 'Oral History',
};

export const LINEAGE_GROUP_LABELS: Readonly<Record<string, string>> = {
  pivot_ancestor: 'Focus Ancestor',
  ancestor: 'Ancestor',
  colonial_sibling: 'Sibling Line',
  descendant: 'Descendant',
  descendant_spouse: 'Spouse',
  spouse: 'Spouse',
  collateral: 'Extended Relative',
  extended: 'Extended Relative',
};

export const SEARCH_KIND_LABELS: Readonly<Record<SearchResultKind, string>> = {
  person: 'People',
  place: 'Places',
  event: 'Events',
  reading: 'Source Pages',
};

export const KINLOOM_VOCABULARY = {
  nav: {
    people: 'People',
    places: 'Places',
    time: 'Time',
    tree: 'Tree',
    map: 'Map',
    kinship: 'Kinship',
    kinshipFull: 'Kinship Finder',
    evidence: 'Evidence',
    evidenceFull: 'Evidence & Sources',
    sources: 'Sources',
    sourceReader: 'Source Reader',
    searchDesktop: 'Search (/)',
    searchAria: 'Search archive',
    searchTooltip: 'Search people, places, events, and source pages (/ or ⌘K)',
    signInForLastingAccess: 'Sign in for lasting access',
    /** @deprecated Use `signInForLastingAccess`; scheduled for removal in v2.0.0. */
    signInToEdit: 'Sign in to edit',
    recentChanges: 'Revision History',
    researchQueue: 'Research Queue',
    siteSettings: 'Site Administration',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    signOut: 'Sign Out',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    signingOut: 'Signing out…',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    archiveMenu: 'Archive menu',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    accountOptions: 'Account options',
  },
  onboarding: {
    archiveGuide: 'Archive Guide',
    gettingStartedChecklist: 'Getting Started Checklist',
  },
  tree: {
    pageTitleSuffix: 'Family Tree',
    fanPageTitleSuffix: 'Ancestor Fan Chart',
    loading: 'Loading family tree…',
    toolbarAria: 'Family tree view controls',
    branchSelectAria: 'Select family branch',
    allBranches: 'All Branches',
    fullTree: 'Full Tree',
    layoutGroupAria: 'Tree layout',
    treeViewShort: 'Tree',
    fanViewShort: 'Fan',
    chartCanvasSuffix: 'family tree chart',
    addPerson: '+ Add Person',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    findPersonPlaceholder: 'Find person…',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    findPersonMobilePlaceholder: 'Find person by name or year…',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    findPersonLabel: 'Find person in family tree',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    findPersonButtonAria: 'Find person in tree',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    noMatchingPeoplePrefix: 'No matching people for',
    moreSiblingsTag: 'Other children',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    otherChildrenAria: 'Other children',
    diedYoung: 'Died young',
    diedYoungTooltip: 'Children who died at age 5 or younger',
    marriageLabel: 'Marriage',
    livingBadge: 'Living',
    primaryPlaceLabel: 'Primary place:',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    unrecordedPlace: 'Unrecorded',
    openProfileCta: 'Open Profile →',
    clearFocus: 'Clear focus',
    zoomControlsAria: 'Chart zoom controls',
  },
  person: {
    notFoundHeading: 'Person Not Found',
    returnToPeople: 'Return to people',
    biographyHeading: 'Biography',
    familyStoriesHeading: 'Family Stories',
    photosAndDocumentsHeading: 'Photos & Documents',
    photosAndDocumentsAria: 'Photos and documents',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    readFullBiography: 'Read full biography',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    showLess: 'Show less',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    readStory: 'Read story',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    hideStory: 'Hide story',
    lifeTimelineAria: 'Life timeline',
    emptyEventsPrefix: 'No dated events recorded yet for',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    exportGedcom: 'Export GEDCOM',
    addPronunciation: '+ Add pronunciation',
    editPronunciation: 'Edit',
    alsoRecordedAs: 'Also recorded as:',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    immediateFamilyAria: 'Immediate family connections',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    residencesAria: 'Documented residence spans',
    mediaLightboxAria: 'Photo and document lightbox',
  },
  place: {
    notFoundHeading: 'Place Not Found',
    returnToPlaces: 'Return to places',
    placesFilterAll: 'All Places',
    placeProfileCta: 'Place Profile →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    openMigrationMapCta: 'Open Migration Map →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    migrationMapCta: 'Migration Map →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    historicalProfileHeading: 'Historical Profile',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    whoPassedThroughHeading: 'Who Passed Through',
    localHistoryHeading: 'Local History',
    localHistoryEmpty: 'No archived local weather records or newspaper notices for this place and decade.',
    emptyPlacesFilter: 'No documented places match that filter.',
    filterPlaceholder: 'Filter town, county, or person…',
    filterAria: 'Filter places by name or person',
  },
  time: {
    heading: 'Historical Snapshot',
    lead: 'See where relatives alive in this year stood.',
    unlocatedHeadingPrefix: 'Also Alive in',
    unlocatedHeadingSuffix: 'Place Unrecorded',
    unlocatedAria: 'Relatives alive in this year without a documented place',
    emptyStatePrefix: 'No archived people have a documented place in',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    localHistoryHeading: 'Local weather and news',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    milestoneYearsTitle: 'Milestone years',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    widerWorldLabel: 'Wider world',
  },
  map: {
    title: 'Migration Map',
    loading: 'Loading migration map…',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    errorHeading: 'Unable to load migration map',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    filterByPersonAria: 'Trace: filter migration map by person',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    filterByEraAria: 'Stage: filter migration map by migration stage',
    allEras: 'All Stages',
    byPersonMode: 'By person',
    chronologicalMode: 'Chronological',
    historicalBorders: 'Historical borders',
    placeProfileCta: 'Place Profile →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    playRoute: '▶ Play Route',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    pauseRoute: '❚❚ Pause',
  },
  kinship: {
    heading: 'Kinship Finder',
    lead: 'Trace documented kinship paths, lifespan overlap, and shared places.',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    familyTreeCta: 'Family Tree →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    migrationMapCta: 'Migration Map →',
    shortestPathHint: 'Documented family line:',
    sharedPlacesHeading: 'SHARED PLACES:',
  },
  evidence: {
    heading: 'Evidence & Sources',
    loading: 'Loading evidence and sources…',
    tablistAria: 'Evidence and sources sections',
    discrepanciesTab: 'Source Discrepancies',
    sourcesTab: 'Sources & Citations',
    needsCitationTab: 'Needs Citation',
    mediaTab: 'Photos & Documents',
    sourceRegistryHeading: 'Source Registry',
    unverifiedHeading: 'Entries Needing Original Source Citation',
    mediaGalleryHeading: 'Photos & Documents',
    allMediaItems: 'All Items',
    loadMoreMedia: 'Load More Items',
    mediaSearchPlaceholder: 'Search photos & documents…',
    mediaSearchAria: 'Search photos and documents',
    mediaEmpty: 'No photos or documents match your search.',
    openProfileCta: 'Open Profile →',
  },
  sources: {
    inspectorAria: 'Source Inspector',
    readerAria: 'Source Reader',
    readerFallbackTitle: 'Source Reader',
    openReaderCta: 'Open Source Reader →',
    readSourceCta: 'Read Source →',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    inspectSourceCta: 'Inspect Source →',
    viewInEvidenceCta: 'View in Evidence & Sources →',
    previewScanCta: 'Preview Record Scan',
    hideScanCta: 'Hide Record Scan',
    viewRecordScanCta: 'View Record Scan ↗',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    copyCitationCta: 'Copy Citation',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    copiedCta: 'Copied',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    textMode: 'Text',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    splitMode: 'Side-by-Side',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    scanMode: 'Original Scan',
  },
  search: {
    dialogAria: 'Search archive',
    inputAria: 'Search the archive',
    placeholder: 'Search people, places, or events…',
    emptyPrefix: 'No matching people, places, events, or source pages for',
  },
  pronunciation: {
    surnameScopePrefix: 'Surname',
    partialScopePrefix: 'Partial',
    variantsAria: 'Pronunciation variants',
    defaultSourceLabel: 'Source',
  },
  wiki: {
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    backToProfile: '← Back to Profile',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    editPage: 'Edit Page',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    addPhoto: 'Add Photo',
    familyNotes: 'Family Notes',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    history: 'History',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    citedBadge: 'Cited',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    familyMemoryBadge: 'Family memory',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    editConflictBadge: 'Conflict',
    livingPrivacyRuleTitle: 'Living Privacy Rule:',
    uploadDialogTitle: 'Add a Photo or Document',
    uploadDialogAria: 'Upload photo or document',
  },
  epistemic: {
    legendTitle: 'How we weigh evidence',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    citedLabel: 'Cited',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    inferredLabel: 'Family memory / Inferred',
    /** @deprecated Unused internally in Kinloom UI; scheduled for removal in v2.0.0. */
    openQuestionLabel: 'Discrepancy / Open question',
    inspectRegistryCta: 'Inspect full Source Registry →',
  },
  stewardship: {
    completenessPrefix: 'Archival completeness',
    markReviewed: 'Mark as Reviewed',
    markingReviewed: 'Saving review…',
    clearReview: 'Clear review',
    clearReviewAria: 'Clear review stamp',
    needsReviewLabel: 'Needs review',
    fieldReportsHeading: 'Revision History',
  },
} as const;

export function isGenericFamilyName(familyName: string | undefined): boolean {
  const trimmed = familyName?.trim();
  return !trimmed || trimmed.toLowerCase() === 'family';
}

export function normalizeFamilyPrefix(familyName: string | undefined): string {
  const trimmed = familyName?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'family') {
    return '';
  }
  let stripped = trimmed;
  if (stripped.toLowerCase().endsWith('family') && stripped.length > 'family'.length) {
    const beforeSuffix = stripped.slice(0, -'family'.length);
    const trimmedBefore = beforeSuffix.trimEnd();
    if (trimmedBefore.length < beforeSuffix.length) {
      stripped = trimmedBefore;
    }
  }
  if (!stripped || stripped.toLowerCase() === 'family') {
    return '';
  }
  return stripped;
}

export function formatEventCount(count: number): string {
  return `${count} ${count === 1 ? 'event' : 'events'}`;
}

export function formatTreeLabelWithSuffix(label: string, suffix: string): string {
  const trimmedLabel = label.trim();
  const trimmedSuffix = suffix.trim();
  if (!trimmedLabel) {
    return trimmedSuffix;
  }
  if (!trimmedSuffix) {
    return trimmedLabel;
  }
  const lowerLabel = trimmedLabel.toLowerCase();
  const lowerSuffix = trimmedSuffix.toLowerCase();
  if (lowerLabel === lowerSuffix || lowerLabel.endsWith(` ${lowerSuffix}`)) {
    return trimmedLabel;
  }
  if (/^family\b/i.test(trimmedSuffix) && /(?:^|\s)family$/i.test(trimmedLabel)) {
    const baseLabel = trimmedLabel.replace(/(?:^|\s)family$/i, '').trim();
    return baseLabel ? `${baseLabel} ${trimmedSuffix}` : trimmedSuffix;
  }
  return `${trimmedLabel} ${trimmedSuffix}`;
}

export function formatPhotoDocumentCount(count: number): string {
  return `${count} ${count === 1 ? 'photo or document' : 'photos & documents'}`;
}

export function formatReaderLoadError(rawError: string | null | undefined, fallback: string): string {
  const trimmed = rawError?.trim();
  if (!trimmed) {
    return fallback;
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes('404') || lower.includes('not found')) {
    return fallback;
  }
  if (
    lower.includes('apiclienterror') ||
    /^http\s+\d{3}\b/i.test(trimmed) ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror')
  ) {
    return 'Unable to load archive records right now. Please try again.';
  }
  return trimmed;
}

export function formatPronunciationScopePrefix(coverage?: PronunciationCoverage): string | undefined {
  if (!coverage || coverage === 'full') {
    return undefined;
  }
  if (coverage === 'surname') {
    return KINLOOM_VOCABULARY.pronunciation.surnameScopePrefix;
  }
  if (coverage === 'partial') {
    return KINLOOM_VOCABULARY.pronunciation.partialScopePrefix;
  }
  const _exhaustive: never = coverage;
  return _exhaustive;
}

export function formatPronunciationScopeTitle(
  coverage?: PronunciationCoverage,
  matchedPart?: string
): string | undefined {
  if (!coverage || coverage === 'full') {
    return undefined;
  }
  if (coverage === 'surname') {
    return matchedPart ? `Surname pronunciation only (${matchedPart})` : 'Surname pronunciation only';
  }
  if (coverage === 'partial') {
    return matchedPart ? `Partial pronunciation (${matchedPart})` : 'Partial name pronunciation';
  }
  const _exhaustive: never = coverage;
  return _exhaustive;
}
