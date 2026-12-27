#!/usr/bin/env node
/**
 * Pull-request staleness check for User Guide screenshots (`apps/docs/public/images/*.png`).
 *
 * Maps every UI surface under `packages/ui/src/(pages|components|plugins|styles)/` to all 53
 * User Guide screenshot IDs, evaluates every affected screenshot independently against the full
 * pull request base diff, and fails when affected screenshots are unrefreshed unless an explicit
 * non-visual refactor opt-out is provided.
 *
 * Uses only Node.js built-ins so it executes immediately after `actions/setup-node` without
 * launching Playwright, installing dependencies, or building the demo app.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

export const OPT_OUT_LABELS = new Set(['skip-screenshot-check', 'no-visual-changes']);
export const OPT_OUT_BODY_MARKERS = ['[skip-screenshot-check]', '<!-- no-visual-ui-changes -->'];

/**
 * Maintained path-prefix / regex rules mapping `packages/ui/src/` UI surfaces to all 53
 * User Guide screenshot IDs. Keep in sync with `SCREENSHOT_MANIFEST` in
 * `apps/docs/scripts/capture-guide-screenshots.mjs` (enforced by `check-guide-screenshots.test.ts`).
 */
export const UI_PATH_SCREENSHOT_RULES = [
  // Shared layout, tokens/styles, and form primitives
  {
    pattern:
      /^packages\/ui\/src\/(?:styles\/|components\/(?:ArchivalLayout|ArchivalPrimitives|Atoms|Select|TogglePillGroup|ArchiveLoadingState|ArchiveStatusShell|AppErrorBoundary))/,
    ids: ['people-directory', 'person-profile', 'mobile-navigation-and-menu'],
  },

  // Private archive gate & sign-in flows
  {
    pattern:
      /^packages\/ui\/src\/components\/wiki\/(?:PrivateArchiveGate|privateArchiveGateHelpers|AuthSignIn|AuthMagicLink|AuthStatusBanner|SignInModal|authError|authRouteParams|authSignInHelpers|WikiAuth\.module\.css)/,
    ids: ['sign-in-gate'],
  },

  // Top bar, mobile navigation, guide overlays, and iPhone home screen guidance
  {
    pattern: /^packages\/ui\/src\/components\/(?:ExplorerTopBar|topBar\/|MobileFilterDrawerChrome)/,
    ids: [
      'mobile-navigation-and-menu',
      'add-to-home-screen-iphone',
      'people-directory',
      'interactive-tutorials',
    ],
  },
  {
    pattern: /^packages\/ui\/src\/components\/GuideOverlays/,
    ids: ['add-to-home-screen-iphone', 'interactive-tutorials'],
  },

  // Global search
  {
    pattern: /^packages\/ui\/src\/components\/(?:GlobalSearchModal|search\/)/,
    ids: ['global-search'],
  },

  // Interactive tutorials & onboarding checklist
  {
    pattern: /^packages\/ui\/src\/components\/(?:tutorials\/|OnboardingChecklist)/,
    ids: ['interactive-tutorials'],
  },

  // People directory & export family tree
  {
    pattern: /^packages\/ui\/src\/(?:pages\/index\/|pages\/IndexPage|components\/MilestoneStoryCard)/,
    ids: ['people-directory', 'export-family-tree', 'mobile-navigation-and-menu'],
  },

  // Person profile, narrative markdown, marginalia, and family notes
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/person\/|pages\/PersonPage|components\/(?:FolioMarginalia|ArchivalMarkdown|markdown\/|InlineEntityMention))/,
    ids: ['person-profile', 'family-notes', 'spoken-biographies', 'podcast-subscription'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/wiki\/TalkPanel/,
    ids: ['family-notes'],
  },

  // Evidence legend & citations
  {
    pattern: /^packages\/ui\/src\/components\/(?:EvidenceLegend|CitationPopover|atoms\/sourceCitation\/)/,
    ids: ['evidence-legend'],
  },

  // Photo & scan viewer (lightbox and gallery)
  {
    pattern: /^packages\/ui\/src\/components\/(?:ArchivalLightbox|lightbox\/|MediaGallery|mediaDownload)/,
    ids: ['photo-and-scan-viewer', 'photo-annotations'],
  },

  // Place profile & survey map
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/place\/|pages\/PlacePage|pages\/PlacesIndexPage|components\/(?:LocalSurveyMap|surveyMap\/))/,
    ids: ['place-profile'],
  },

  // Migration map
  {
    pattern: /^packages\/ui\/src\/(?:pages\/map\/|pages\/MapPage|components\/CanvasPanControls)/,
    ids: ['migration-map'],
  },

  // Time explorer
  {
    pattern: /^packages\/ui\/src\/pages\/(?:time\/|TimePage)/,
    ids: ['time-explorer'],
  },

  // Family tree
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/tree\/|pages\/TreePage|components\/(?:tree\/|CanvasSurfacePrimitives))/,
    ids: ['family-tree'],
  },

  // Archival wall print
  {
    pattern: /^packages\/ui\/src\/components\/(?:ArchivalWallPrintModal|wallPrint\/)/,
    ids: ['archival-wall-print'],
  },

  // Kinship finder
  {
    pattern: /^packages\/ui\/src\/pages\/(?:kinship\/|KinshipPage)/,
    ids: ['kinship-finder'],
  },

  // Evidence & sources + Source inspector
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/evidence\/|pages\/EvidencePage|components\/(?:SourceInspectorDrawer|sourceInspector\/))/,
    ids: ['evidence-and-sources'],
  },

  // Source reader
  {
    pattern: /^packages\/ui\/src\/components\/(?:SourceReaderDrawer|sourceReader\/|ArchivalPdfViewer)/,
    ids: ['source-reader'],
  },

  // Living relatives privacy & footer
  {
    pattern: /^packages\/ui\/src\/(?:pages\/PrivacyPage|components\/KinloomFooter)/,
    ids: ['living-relatives-privacy'],
  },

  // Share & invite modal
  {
    pattern: /^packages\/ui\/src\/components\/(?:ShareInviteModal|SharePageButton|share\/|shareHelpers)/,
    ids: ['share-and-invite'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/QrCodeDisclosure/,
    ids: ['share-and-invite', 'calendar-subscription', 'podcast-subscription'],
  },

  // Calendar subscription
  {
    pattern: /^packages\/ui\/src\/components\/SubscribeCalendarModal/,
    ids: ['calendar-subscription'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/FeedSubscriptionParts/,
    ids: ['calendar-subscription', 'podcast-subscription'],
  },

  // Discussion mode, photo annotations, and research questions
  {
    pattern: /^packages\/ui\/src\/components\/discussions\/LightboxRegionAnnotator/,
    ids: ['photo-annotations'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/discussions\/DiscussionComposerForm/,
    ids: ['research-questions', 'discussion-mode'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/discussions\/RevisionSnapshotDialog/,
    ids: ['revision-history-and-revert'],
  },
  {
    pattern: /^packages\/ui\/src\/components\/discussions\//,
    ids: ['discussion-mode', 'research-questions'],
  },

  // Research queue
  {
    pattern: /^packages\/ui\/src\/(?:pages\/research\/|components\/topBar\/TopBarResearchEmailSwitch)/,
    ids: ['research-queue'],
  },

  // Create entity forms (people, events, places, uncertain EDTF dates)
  {
    pattern:
      /^packages\/ui\/src\/components\/(?:wiki\/(?:CreateEntityModal|entityForms\/|WikiForms\.module\.css)|FormValidationPrimitives)/,
    ids: ['add-person-or-family-link', 'add-event-or-place', 'uncertain-dates'],
  },

  // Edit records & conflict merge
  {
    pattern:
      /^packages\/ui\/src\/components\/wiki\/(?:EntityEditDrawer|ConflictMergeDialog|WikiActionBar|WikiChrome\.module\.css|WikiPanels\.module\.css)/,
    ids: ['edit-records-and-conflicts'],
  },

  // Upload media
  {
    pattern: /^packages\/ui\/src\/components\/(?:wiki\/MediaUploader|ArchivalFileDropzone)/,
    ids: ['upload-media'],
  },

  // Pronunciations
  {
    pattern:
      /^packages\/ui\/src\/components\/(?:PronunciationBadge|pronunciation\/|wiki\/PronunciationEditorSection|wiki\/pronunciation\/)/,
    ids: ['pronunciations'],
  },

  // Revision history, revert, and mark as reviewed
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/(?:RecentChangesPage|recentChanges\/)|components\/wiki\/(?:RevisionHistoryPanel|RevisionDiffView|WikiBadges))/,
    ids: ['revision-history-and-revert', 'mark-as-reviewed'],
  },

  // Spoken biographies & podcast subscription
  {
    pattern:
      /^packages\/ui\/src\/(?:plugins\/narrativeAudio|components\/(?:MediaPlayer|AudioScrubBar|MediaTransportIcons))/,
    ids: ['spoken-biographies', 'podcast-subscription'],
  },
  {
    pattern: /^packages\/ui\/src\/(?:components\/SubscribePodcastModal|pages\/PodcastPage)/,
    ids: ['podcast-subscription'],
  },

  // Optional plugins: Book publishing (member download + admin build/order)
  {
    pattern: /^packages\/ui\/src\/plugins\/bookPublishing/,
    ids: ['family-book', 'admin-build-family-books', 'admin-order-printed-books'],
  },

  // Optional plugins: Family stories
  {
    pattern: /^packages\/ui\/src\/plugins\/stories/,
    ids: ['family-stories'],
  },

  // Optional plugins: Family recipe box & add/edit recipes
  {
    pattern: /^packages\/ui\/src\/plugins\/recipes/,
    ids: ['family-recipe-box', 'add-and-edit-recipes'],
  },

  // Optional plugins: Operating costs & support (member + admin)
  {
    pattern: /^packages\/ui\/src\/plugins\/openFinance/,
    ids: ['operating-costs-and-support', 'admin-operating-costs'],
  },

  // Optional plugins: AI Assistants (MCP / WebMCP)
  {
    pattern: /^packages\/ui\/src\/(?:pages\/AiAssistantsPage|plugins\/webMcp)/,
    ids: ['ai-assistants'],
  },

  // Optional plugins: Page visit stats (admin observability)
  {
    pattern: /^packages\/ui\/src\/plugins\/observabilityStats/,
    ids: ['admin-page-visit-stats'],
  },

  // Optional plugins: Weekly updates email (admin + banner)
  {
    pattern:
      /^packages\/ui\/src\/(?:pages\/admin\/WeeklyDigestPanel|plugins\/weeklyDigest|components\/WeeklyDigestOptInBanner)/,
    ids: ['admin-weekly-updates'],
  },

  // Admin: Members & roles, invites, access tokens, updates, optional features, diagnostics & docs
  {
    pattern: /^packages\/ui\/src\/pages\/admin\/InvitesSection/,
    ids: ['admin-invite-links'],
  },
  {
    pattern: /^packages\/ui\/src\/pages\/admin\/AgentTokensSection/,
    ids: ['admin-access-tokens'],
  },
  {
    pattern: /^packages\/ui\/src\/pages\/admin\/(?:SiteUpdates|useSiteUpdatesState)/,
    ids: ['admin-updates-and-backups'],
  },
  {
    pattern: /^packages\/ui\/src\/(?:pages\/admin\/PluginSettings|components\/PluginSdkPrimitives)/,
    ids: ['admin-optional-features'],
  },
  {
    pattern:
      /^packages\/ui\/src\/pages\/admin\/(?:SystemDiagnostics|useSystemDiagnosticsState|AdminDocs|ChangelogsSection)/,
    ids: ['admin-diagnostics-and-docs'],
  },
  {
    pattern: /^packages\/ui\/src\/pages\/admin\/AdminAccessPrimitives/,
    ids: ['admin-members-and-roles', 'admin-invite-links', 'admin-access-tokens'],
  },
  {
    pattern: /^packages\/ui\/src\/pages\/(?:AdminPage|admin\/)/,
    ids: ['admin-members-and-roles'],
  },
];

const UI_SURFACE_REGEX = /^packages\/ui\/src\/(pages|components|plugins|styles)\//;
const TEST_FILE_REGEX = /(\.test\.|\.spec\.|\/__tests__\/)/;
const GUIDE_IMAGE_REGEX = /^apps\/docs\/public\/images\/([^/]+)\.png$/;

export function isTrackedUiSourceFile(filePath) {
  return UI_SURFACE_REGEX.test(filePath) && !TEST_FILE_REGEX.test(filePath);
}

export function mapUiFilesToScreenshotIds(uiFiles) {
  const affected = new Set();
  const unmapped = [];
  for (const file of uiFiles) {
    let matched = false;
    for (const rule of UI_PATH_SCREENSHOT_RULES) {
      if (rule.pattern.test(file)) {
        matched = true;
        for (const id of rule.ids) {
          affected.add(id);
        }
      }
    }
    if (!matched) {
      unmapped.push(file);
    }
  }
  return {
    affectedIds: [...affected].sort(),
    unmappedUiFiles: unmapped.sort(),
  };
}

export function detectOptOut({ labels = [], prBody = '' } = {}) {
  for (const label of labels) {
    const normalized = String(label).trim().toLowerCase();
    if (OPT_OUT_LABELS.has(normalized)) {
      return { optedOut: true, reason: `PR label \`${label}\`` };
    }
  }
  const lowerBody = String(prBody ?? '').toLowerCase();
  for (const marker of OPT_OUT_BODY_MARKERS) {
    if (lowerBody.includes(marker.toLowerCase())) {
      return { optedOut: true, reason: `PR description marker \`${marker}\`` };
    }
  }
  return { optedOut: false, reason: null };
}

export function evaluateScreenshotStaleness({ changedFiles = [], labels = [], prBody = '' } = {}) {
  const uiFiles = changedFiles.filter(isTrackedUiSourceFile);
  if (uiFiles.length === 0) {
    return {
      status: 'pass',
      uiFiles: [],
      affectedIds: [],
      updatedIds: [],
      missingIds: [],
      unmappedUiFiles: [],
      optOutReason: null,
      suggestedCommand: null,
    };
  }

  const updatedIdsSet = new Set();
  for (const file of changedFiles) {
    const match = GUIDE_IMAGE_REGEX.exec(file);
    if (match) {
      updatedIdsSet.add(match[1]);
    }
  }

  const { affectedIds, unmappedUiFiles } = mapUiFilesToScreenshotIds(uiFiles);
  const missingIds = affectedIds.filter((id) => !updatedIdsSet.has(id));
  const updatedIds = affectedIds.filter((id) => updatedIdsSet.has(id));
  const suggestedCommand =
    missingIds.length > 0 ? `npm run docs:screenshots -- --only=${missingIds.join(',')}` : null;

  if (missingIds.length === 0) {
    return {
      status: 'pass',
      uiFiles,
      affectedIds,
      updatedIds,
      missingIds: [],
      unmappedUiFiles,
      optOutReason: null,
      suggestedCommand: null,
    };
  }

  const { optedOut, reason } = detectOptOut({ labels, prBody });
  if (optedOut) {
    return {
      status: 'opted-out',
      uiFiles,
      affectedIds,
      updatedIds,
      missingIds,
      unmappedUiFiles,
      optOutReason: reason,
      suggestedCommand,
    };
  }

  return {
    status: 'fail',
    uiFiles,
    affectedIds,
    updatedIds,
    missingIds,
    unmappedUiFiles,
    optOutReason: null,
    suggestedCommand,
  };
}

function getChangedFilesFromGit({ baseSha = '', baseRef = '' } = {}) {
  const candidates = [];
  if (baseSha) {
    candidates.push(`${baseSha}...HEAD`, baseSha);
  }
  if (baseRef) {
    candidates.push(`origin/${baseRef}...HEAD`, `${baseRef}...HEAD`);
  }
  candidates.push('HEAD^1...HEAD');

  for (const spec of candidates) {
    try {
      const args = spec.includes('...')
        ? ['diff', '--name-only', spec]
        : ['diff', '--name-only', spec, 'HEAD'];
      const stdout = execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      // Try next diff range candidate.
    }
  }
  return [];
}

function parseLabelsJson(raw) {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function appendStepSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  fs.appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

function runCli() {
  const baseSha = process.env.PR_BASE_SHA ?? '';
  const baseRef = process.env.PR_BASE_REF ?? process.env.GITHUB_BASE_REF ?? '';
  const labels = parseLabelsJson(process.env.PR_LABELS_JSON ?? '');
  const prBody = process.env.PR_BODY ?? '';

  const changedFiles = getChangedFilesFromGit({ baseSha, baseRef });
  const result = evaluateScreenshotStaleness({ changedFiles, labels, prBody });

  if (result.status === 'pass') {
    if (result.affectedIds.length > 0) {
      console.log(
        `User Guide screenshots up to date (${result.updatedIds.length}/${result.affectedIds.length} affected PNGs refreshed).`
      );
    } else {
      console.log('No mapped User Guide screenshots affected by this pull request.');
    }
    return 0;
  }

  if (result.status === 'opted-out') {
    const note = `User Guide screenshot staleness check bypassed via ${result.optOutReason} for non-visual UI changes (${result.missingIds.join(', ')}).`;
    console.log(`::notice title=User Guide screenshot check bypassed::${note}`);
    appendStepSummary([
      '### User Guide screenshot check (opted out)',
      '',
      `Non-visual UI refactor opt-out acknowledged via ${result.optOutReason}.`,
      '',
      `- Unrefreshed mapped screenshots: \`${result.missingIds.join('`, `')}\``,
    ]);
    return 0;
  }

  console.error(
    `::error title=Stale User Guide screenshots::This PR modifies UI files affecting ${result.missingIds.length} unrefreshed User Guide screenshot(s): ${result.missingIds.join(', ')}. Run \`${result.suggestedCommand}\` and \`npm run docs:build\`, or apply the \`skip-screenshot-check\` label / \`[skip-screenshot-check]\` marker for non-visual refactors.`
  );
  appendStepSummary([
    '### User Guide screenshots need refresh',
    '',
    'This pull request modifies UI files in `packages/ui/src/` without refreshing all affected User Guide screenshots in `apps/docs/public/images/`:',
    '',
    `- Missing screenshots (${result.missingIds.length}): \`${result.missingIds.join('`, `')}\``,
    ...(result.updatedIds.length > 0
      ? [`- Already refreshed (${result.updatedIds.length}): \`${result.updatedIds.join('`, `')}\``]
      : []),
    '',
    'Refresh the affected screenshots and rebuild docs:',
    '',
    '```bash',
    result.suggestedCommand,
    'npm run docs:build',
    '```',
    '',
    'If this pull request is a non-visual refactor that does not change rendered pixels, add the `skip-screenshot-check` label (or include `[skip-screenshot-check]` in the pull request description).',
  ]);
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  process.exit(runCli());
}
