import type { ArchiveBundle, KinloomTutorialChapter, KinloomTutorialStep } from '@kinloom/core';
import type { CompiledKinloomTutorialChapter } from '../plugins/validatePlugins.js';
import { pickFeaturedDossierPerson } from './onboardingModel.js';
import { KINLOOM_VOCABULARY } from './vocabulary.js';

export type TutorialNavigationViewport = 'mobile' | 'compact-desktop' | 'desktop';

export interface TutorialViewportContext {
  readonly viewport: TutorialNavigationViewport;
  readonly isCoarsePointer: boolean;
  readonly isCompactTreeToolbar?: boolean;
  readonly isSignedInMember?: boolean;
}

export const DEFAULT_TUTORIAL_VIEWPORT_CONTEXT: TutorialViewportContext = {
  viewport: 'desktop',
  isCoarsePointer: false,
  isCompactTreeToolbar: false,
  isSignedInMember: false,
};

const TREE_VIEW_LABEL = KINLOOM_VOCABULARY.tree.treeViewShort;
const FAN_VIEW_LABEL = KINLOOM_VOCABULARY.tree.fanViewShort;

const RAW_CORE_TUTORIAL_CHAPTERS: readonly KinloomTutorialChapter[] = [
  {
    id: 'core-navigation-search',
    title: 'Navigating the Archive & Global Search',
    summary: 'Move across People, Places, Time, Family Tree, Migration Map, and instant Global Search.',
    minRole: 'viewer',
    order: 10,
    estimatedSeconds: 50,
    steps: [
      {
        id: 'nav-top-bar-axes',
        title: 'Switch across primary archival views',
        instructions:
          'Use the top bar to switch between People, Places, Evidence, Time, Tree, Map, and Kinship (Kinship may appear under More when plugins are active).',
        transcript:
          'The top bar organizes your archive into seven views: People, Places, Evidence, Time, Tree, Map, and Kinship. When optional plugins are active, Kinship moves into the More menu alongside plugin views. You can switch views at any time without losing your place.',
        targetRoute: '/',
        targetRouteLabel: 'Browse People',
        highlights: [
          'People lists relatives by generation, surname, or family branch.',
          'Places groups towns, counties, and historic residences.',
          'Evidence opens Evidence & Sources to audit citations and launch the Source Reader drawer, and Kinship (or More when plugins are active) opens Kinship Finder.',
        ],
      },
      {
        id: 'nav-global-search',
        title: 'Find any record with Global Search',
        instructions:
          'Select the Search button or press / or Cmd/Ctrl+K from anywhere in Kinloom to search people, places, dated events, and archival source pages.',
        transcript:
          'Select the Search button or press the slash key or Command K anywhere in the archive to open Global Search. Enter a surname, town, year, or source phrase to open the matching Person Profile or record page.',
        targetAction: 'open-search',
        targetRouteLabel: 'Open Global Search',
        highlights: [
          'Matches alternate spellings and maiden names automatically.',
          'Searches both structured records and full-text source pages.',
          'Select Close or press Escape at any time to close Global Search and return focus.',
        ],
      },
    ],
  },
  {
    id: 'core-person-dossier',
    title: 'Reading Person Profiles, Citations & Audio',
    summary:
      'Read vital facts, inspect original scans in the Source Reader, and play Pronunciation Guides or narrated biographies.',
    minRole: 'viewer',
    order: 20,
    estimatedSeconds: 75,
    steps: [
      {
        id: 'profile-facts-and-timeline',
        title: 'Read vital facts, evidence badges, and Life Timeline',
        instructions:
          'Open any Person Profile to review birth and death dates, immediate family links, Cited vs. Family memory badges, and the chronological Life Timeline.',
        transcript:
          'Each Person Profile collects documented life events in chronological order. Green Cited badges mark facts backed by primary records, while amber Family memory badges indicate oral tradition still awaiting a document.',
        targetRoute: '/',
        targetRouteLabel: 'Open a Person Profile',
        highlights: [
          'Cited badges link directly to primary records and page citations.',
          'Family memory badges distinguish oral history from verified documents.',
          'Immediate family links let you pivot smoothly between parents, spouses, and children.',
        ],
      },
      {
        id: 'profile-source-reader',
        title: 'Inspect original scans in the Source Reader',
        instructions:
          'Select any citation pill to open the Source Inspector or Source Reader and compare transcriptions alongside original document scans.',
        transcript:
          'Select any citation badge on a milestone to open the Source Inspector. From there, launch the Source Reader to inspect high-resolution scans side by side with transcribed text.',
        targetRoute: '/evidence?tab=citations',
        targetRouteLabel: 'Open Evidence & Sources',
        highlights: [
          'Switch between Text, Side-by-Side, and Original Scan modes.',
          'Copy formatted archival citations in one step.',
          'Open Photos & Documents to browse portraits, headstones, and record scans.',
        ],
      },
      {
        id: 'profile-pronunciations-and-audio',
        title: 'Play Pronunciation Guides and narrated biographies',
        instructions:
          'Play inline Pronunciation Guides next to historic names and listen to narrated biographies where audio is available.',
        transcript:
          'When a historic surname or given name has a recorded Pronunciation Guide, select the speaker button beside the title to hear how the family pronounced it, or play a narrated biography while you browse.',
        targetRoute: '/',
        targetRouteLabel: 'Open a Person Profile',
        highlights: [
          'Pronunciation Guides include IPA notation and spoken audio clips.',
          'Narrated biographies keep playing in a compact bottom dock as you navigate.',
        ],
      },
    ],
  },
  {
    id: 'core-tree-pedigree',
    title: 'Exploring the Family Tree',
    summary: `Switch between ${TREE_VIEW_LABEL} and ${FAN_VIEW_LABEL} layouts, find relatives or filter branches, and inspect lineage details.`,
    minRole: 'viewer',
    order: 30,
    estimatedSeconds: 60,
    steps: [
      {
        id: 'tree-chart-and-list',
        title: `Switch between ${TREE_VIEW_LABEL} and ${FAN_VIEW_LABEL} layouts`,
        instructions: `Open Family Tree in the top bar and use the ${TREE_VIEW_LABEL} and ${FAN_VIEW_LABEL} buttons to switch between the pan-and-zoom pedigree diagram and the radial ancestor fan.`,
        transcript: `Open Family Tree in the top bar to view ancestors, marriages, and descendants across generations. Use the ${TREE_VIEW_LABEL} and ${FAN_VIEW_LABEL} buttons to switch between the pan-and-zoom pedigree diagram and the radial ancestor fan.`,
        targetRoute: '/tree',
        targetRouteLabel: 'Open Family Tree',
        highlights: [
          `${TREE_VIEW_LABEL} supports pan, zoom, and keyboard navigation across generations.`,
          `${FAN_VIEW_LABEL} arranges ancestors in concentric rings around a focal person.`,
        ],
      },
      {
        id: 'tree-branches-and-spotlight',
        title: 'Use toolbar controls and open the Focus Drawer',
        instructions: `Use Find person, branch filtering, focal person selection in ${FAN_VIEW_LABEL}, Share, and Wall Print directly in the Family Tree toolbar, and select any person card to inspect their lineage in the Focus Drawer.`,
        transcript: `Use the Family Tree toolbar to search with Find person, filter by family branch, pick a focal person in ${FAN_VIEW_LABEL}, or open Share and Wall Print. Select any person card to spotlight their lineage and inspect vital dates in the Focus Drawer.`,
        targetRoute: '/tree',
        targetRouteLabel: 'Explore Tree Controls',
        highlights: [
          'Use Find person in the toolbar to jump to any relative on the tree.',
          `Filter by family branch in ${TREE_VIEW_LABEL} or change the focal person in ${FAN_VIEW_LABEL}.`,
          'Open Share and Wall Print from the toolbar, and select any person card for the Focus Drawer.',
        ],
      },
    ],
  },
  {
    id: 'core-map-timeline',
    title: 'Tracing the Migration Map & Time View',
    summary: 'Animate documented family migrations on the map and scrub historical years on the Time view.',
    minRole: 'viewer',
    order: 40,
    estimatedSeconds: 55,
    steps: [
      {
        id: 'map-migration-routes',
        title: 'Play migration routes and filter historical eras',
        instructions:
          'Open Migration Map to inspect geocoded residences, filter by person or historical era, and play chronological movement across stops.',
        transcript:
          'Open the Migration Map to follow where generations settled over time. Filter by an individual or historical era, then press Play Route to step chronologically through every geocoded stop.',
        targetRoute: '/map',
        targetRouteLabel: 'Open Migration Map',
        highlights: [
          'Toggle between By person and Chronological route playback.',
          'Select any mapped town to open its Place Profile and who passed through.',
        ],
      },
      {
        id: 'time-year-scrubber',
        title: 'Scrub historical years on the Time view',
        instructions:
          'Use the year slider or milestone buttons on Time to see every relative alive in a chosen year, their ages, and contemporaneous local history.',
        transcript:
          'On the Time view, drag the year slider or pick a milestone year to take a snapshot of the entire family. Kinloom calculates each relative’s age and location alongside wider historical notices.',
        targetRoute: '/time',
        targetRouteLabel: 'Open Time View',
        highlights: [
          'Shows co-present relatives living in the same town in any year.',
          'Groups relatives without a recorded residence under Place Unrecorded.',
        ],
      },
    ],
  },
  {
    id: 'core-editing-records',
    title: 'Editing Records, Citations & Uploading Scans',
    summary:
      'Add or edit cited records, resolve optimistic edit conflicts, inspect Revision History, and upload archival scans safely.',
    minRole: 'editor',
    order: 50,
    estimatedSeconds: 85,
    steps: [
      {
        id: 'edit-record-and-citations',
        title: 'Create or edit records with source attribution',
        instructions:
          'Use Edit Page or + Add Person to update people, places, or events, attaching a primary citation or marking oral history as Family memory.',
        transcript:
          'Editors can open Edit Page on any Person Profile, Place Profile, or event to refine dates, biographies, and Family Notes. Attach an archival source citation whenever available, or label unverified oral history as Family memory.',
        targetRoute: '/',
        targetRouteLabel: 'Open People Directory',
        highlights: [
          'Every edit requires a brief summary note for future stewards.',
          'Attach existing sources or create new citations inline.',
        ],
      },
      {
        id: 'edit-conflicts-and-history',
        title: 'Resolve Edit Conflicts and review Revision History',
        instructions:
          'If two editors save the same record simultaneously, use the Conflict Merge dialog to compare versions, and review or revert any change in Revision History.',
        transcript:
          'Kinloom uses optimistic concurrency to protect against accidental overwrites. If another editor saves while you are working, compare both versions side by side in the Conflict Merge dialog. Every saved change is recorded in Revision History and can be reverted.',
        targetRoute: '/changes',
        targetRouteLabel: 'Open Revision History',
        highlights: [
          'Field-level diffs highlight additions and removals in high contrast.',
          'Revision History tracks both human editors and scoped agent updates.',
        ],
      },
      {
        id: 'edit-upload-photos-and-privacy',
        title: 'Upload Photos & Documents under the Living Privacy Rule',
        instructions:
          'Upload portraits, headstones, or document scans from a Person Profile. Remember that portraits for living relatives are blocked by the Living Privacy Rule.',
        transcript:
          'Select Add Photo on a deceased ancestor’s Person Profile to upload portraits, headstones, or document scans. To protect living family members, Kinloom enforces the Living Privacy Rule and prevents publishing portraits or private residence details for living people.',
        targetRoute: '/evidence?tab=media',
        targetRouteLabel: 'Inspect Photos & Documents',
        highlights: [
          'Categorize uploads as Portrait, Family Photo, Headstone, or Record Scan.',
          'Living Privacy Rule automatically strips living portraits from public views.',
        ],
      },
    ],
  },
  {
    id: 'core-admin-settings',
    title: 'Managing Members, Invites & Archive Settings',
    summary:
      'Run System Diagnostics, read built-in Admin Docs and Changelogs, manage Family Invites, and configure plugins or backup tokens.',
    minRole: 'admin',
    roles: ['admin'],
    order: 60,
    estimatedSeconds: 80,
    steps: [
      {
        id: 'admin-diagnostics-and-docs',
        title: 'Check System Diagnostics and Admin Docs',
        instructions:
          'Open Site Administration to verify D1, R2, and plugin health probes in System Diagnostics and read built-in module Docs & Changelogs.',
        transcript:
          'In Site Administration, start with System Diagnostics to confirm database, media storage, and active plugin health. Expand the built-in Docs and Changelogs panels whenever you need version notes or configuration references.',
        targetRoute: '/admin#diagnostics',
        targetRouteLabel: 'Open System Diagnostics',
        highlights: [
          'Live health probes surface binding issues before readers encounter errors.',
          'Module changelogs stay synchronized with installed package versions.',
        ],
      },
      {
        id: 'admin-invites-and-members',
        title: 'Issue Family Invites and enroll Editors',
        instructions:
          'Create revocable read-only Family Invite links for relatives to explore private archives, and assign Editor or Admin roles to trusted contributors.',
        transcript:
          'Create labeled Family Invite links to give relatives read-only access without requiring an editor account, and revoke any link immediately if needed. Assign Editor roles to family stewards who will help transcribe and cite records.',
        targetRoute: '/admin#invites',
        targetRouteLabel: 'Manage Family Invites',
        highlights: [
          'Set optional expiration dates and track invite usage counts.',
          'Promote or demote members cleanly in the Members directory.',
        ],
      },
      {
        id: 'admin-plugins-and-tokens',
        title: 'Configure Plugin Settings and scoped Agent Tokens',
        instructions:
          'Adjust installed Plugin Settings and create least-privilege Agent Tokens (read_backup or write_batch) for automated backups and research workflows.',
        transcript:
          'Use Plugin Settings to customize installed modules without redeploying code. When connecting CLI backups or research scripts, generate scoped Agent Tokens with only the permissions each automation requires.',
        targetRoute: '/admin#plugin-settings',
        targetRouteLabel: 'Open Plugin Settings',
        highlights: [
          'read_backup tokens allow safe offline archival exports.',
          'Revoke any token immediately from Site Administration.',
        ],
      },
    ],
  },
];

export const CORE_TUTORIAL_CHAPTERS: readonly CompiledKinloomTutorialChapter[] =
  RAW_CORE_TUTORIAL_CHAPTERS.map((chapter) => ({
    ...chapter,
    source: 'core',
  }));

export function resolveCoreTutorialStepForViewport(
  chapterId: string,
  step: KinloomTutorialStep,
  context: TutorialViewportContext
): KinloomTutorialStep {
  if (chapterId === 'core-tree-pedigree') {
    if (step.id === 'tree-branches-and-spotlight' && context.isCompactTreeToolbar) {
      return {
        ...step,
        title: 'Use Options and open the Focus Drawer',
        instructions: `Open Options for Find person, branch filtering, focal person selection in ${FAN_VIEW_LABEL}, Share, and Wall Print, and select any person card to inspect their lineage in the Focus Drawer.`,
        transcript: `Open Options in the Family Tree toolbar to use Find person, filter by family branch, pick a focal person in ${FAN_VIEW_LABEL}, or access Share and Wall Print. Select any person card to spotlight their lineage and inspect vital dates in the Focus Drawer.`,
        highlights: [
          'Use Find person in Options to jump to any relative on the tree.',
          `Filter by family branch in ${TREE_VIEW_LABEL} or change the focal person in ${FAN_VIEW_LABEL}.`,
          'Access Share and Wall Print from Options, and select any person card for the Focus Drawer.',
        ],
      };
    }
    return step;
  }

  if (chapterId !== 'core-navigation-search') {
    return step;
  }

  if (step.id === 'nav-top-bar-axes') {
    if (context.viewport === 'mobile') {
      const mobileMenuLabel = context.isSignedInMember ? 'Account menu' : 'Archive menu';
      return {
        ...step,
        instructions: `Use the top bar to switch between People, Places, Time, Tree, and Map. Open ${mobileMenuLabel} for Evidence & Sources and Kinship Finder.`,
        transcript: `The top bar gives you direct access to People, Places, Time, Tree, and Map. Open ${mobileMenuLabel} to reach Evidence & Sources, Source Reader, and Kinship Finder.`,
        highlights: [
          'People lists relatives by generation, surname, or family branch.',
          'Places groups towns, counties, and historic residences.',
          `Open ${mobileMenuLabel} to reach Evidence & Sources, Source Reader, and Kinship Finder.`,
        ],
      };
    }
    if (context.viewport === 'compact-desktop') {
      return {
        ...step,
        instructions:
          'Use the top bar to switch between People, Places, Evidence, Time, Tree, and Map. Open More to reach Kinship.',
        transcript:
          'The top bar shows People, Places, Evidence, Time, Tree, and Map, while Kinship appears under More. You can switch views at any time without losing your place.',
        highlights: [
          'People lists relatives by generation, surname, or family branch.',
          'Places groups towns, counties, and historic residences.',
          'Evidence opens Evidence & Sources and the Source Reader drawer; open More for Kinship Finder.',
        ],
      };
    }
    return step;
  }

  if (step.id === 'nav-global-search' && (context.viewport === 'mobile' || context.isCoarsePointer)) {
    return {
      ...step,
      instructions:
        'Select the Search button in the top bar to search people, places, dated events, and archival source pages.',
      transcript:
        'Select the Search button in the top bar anywhere in the archive to open Global Search. Enter a surname, town, year, or source phrase to open the matching Person Profile or record page, then select Close when you are done.',
      highlights: [
        'Matches alternate spellings and maiden names automatically.',
        'Searches both structured records and full-text source pages.',
        'Select Close at any time to leave Global Search and return to the page.',
      ],
    };
  }

  return step;
}

/**
 * Returns core tutorial chapters with dynamic profile deep-links hydrated to a real
 * public deceased ancestor when an archive bundle is loaded.
 */
export function buildCoreTutorialChapters(
  bundle: ArchiveBundle | null
): readonly CompiledKinloomTutorialChapter[] {
  const featuredPerson = pickFeaturedDossierPerson(bundle);
  if (!featuredPerson) {
    return CORE_TUTORIAL_CHAPTERS;
  }
  const personRoute = `/person/${featuredPerson.slug}`;
  return CORE_TUTORIAL_CHAPTERS.map((chapter) => {
    if (chapter.id !== 'core-person-dossier') {
      return chapter;
    }
    return {
      ...chapter,
      steps: chapter.steps.map((step) =>
        step.id === 'profile-facts-and-timeline' || step.id === 'profile-pronunciations-and-audio'
          ? {
              ...step,
              targetRoute: personRoute,
              targetRouteLabel: `Open ${featuredPerson.full_name}`,
            }
          : step
      ),
    };
  });
}
