#!/usr/bin/env node
/**
 * Automated CI WCAG 2.2 SC 4.1.3 (Status Messages) static regression guard.
 *
 * Scans TSX components in `packages/ui/src` for:
 *   1. Conditionally mounted ARIA live regions (`aria-live`, `role="status"`,
 *      or `role="alert"`) rendered inside `&&`, ternary `? :`, or `if (...) return`
 *      branches instead of persistently mounted `StatusAnnouncer` regions.
 *   2. Mismatched `role="alert"` paired with `aria-live="polite"`.
 *
 * Supports a narrow inline allowlist comment (`live-region-allow: <reason>`)
 * on the same or immediately preceding line for verified false positives on
 * complex JSX ternaries.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const DEFAULT_SCAN_ROOTS = ['packages/ui/src'];

const INLINE_ALLOWLIST_RE = /live-region-allow\s*:/;

/**
 * Ratchet baseline for pre-existing legacy files outside the standardized
 * StatusAnnouncer migration. New files and migrated components must have 0
 * violations; legacy counts may only decrease. Mismatched alert/polite
 * combinations are never allowlisted.
 */
const LEGACY_CONDITIONAL_LIVE_REGION_LIMITS = new Map([
  ['packages/ui/src/components/ArchivalFileDropzone.tsx', 1],
  ['packages/ui/src/components/discussions/CopyThreadLinkButton.tsx', 1],
  ['packages/ui/src/components/discussions/DiscussionComposerForm.tsx', 1],
  ['packages/ui/src/components/discussions/DiscussionMarginRail.tsx', 2],
  ['packages/ui/src/components/discussions/DiscussionModeContext.tsx', 1],
  ['packages/ui/src/components/discussions/LightboxRegionAnnotator.tsx', 1],
  ['packages/ui/src/components/discussions/RevisionSnapshotDialog.tsx', 1],
  ['packages/ui/src/components/MediaPlayer.tsx', 1],
  ['packages/ui/src/components/OnboardingChecklistDrawer.tsx', 1],
  ['packages/ui/src/components/topBar/TopBarCenterActions.tsx', 1],
  ['packages/ui/src/components/WeeklyDigestOptInBanner.tsx', 2],
  ['packages/ui/src/components/wiki/AuthSignInFeedbackBanners.tsx', 2],
  ['packages/ui/src/components/wiki/AuthSignInForms.tsx', 2],
  ['packages/ui/src/components/wiki/entityForms/CreateEntityModalSections.tsx', 1],
  ['packages/ui/src/components/wiki/entityForms/createRegistry.tsx', 3],
  ['packages/ui/src/components/wiki/entityForms/editRegistry.tsx', 2],
  ['packages/ui/src/components/wiki/entityForms/EntityDrawerChrome.tsx', 4],
  ['packages/ui/src/components/wiki/entityForms/EntityEditDrawerSections.tsx', 1],
  ['packages/ui/src/components/wiki/entityForms/PersonCreateFields.tsx', 1],
  ['packages/ui/src/components/wiki/entityForms/PersonEditFields.tsx', 2],
  ['packages/ui/src/components/wiki/entityForms/personFormSharedFields.tsx', 1],
  ['packages/ui/src/components/wiki/entityForms/PlaceCreateFields.tsx', 2],
  ['packages/ui/src/components/wiki/entityForms/RecordChangeCard.tsx', 4],
  ['packages/ui/src/components/wiki/MediaUploaderParts.tsx', 6],
  ['packages/ui/src/components/wiki/pronunciation/PersonalPronunciationFields.tsx', 1],
  ['packages/ui/src/components/wiki/pronunciation/SharedTokenPronunciationEditor.tsx', 1],
  ['packages/ui/src/components/wiki/PronunciationEditorSection.tsx', 1],
  ['packages/ui/src/components/wiki/RevisionHistoryPanel.tsx', 3],
  ['packages/ui/src/components/wiki/TalkPanel.tsx', 1],
  ['packages/ui/src/pages/admin/AdminDocsSection.tsx', 1],
  ['packages/ui/src/pages/admin/AgentTokensSection.tsx', 1],
  ['packages/ui/src/pages/admin/ChangelogsSection.tsx', 1],
  ['packages/ui/src/pages/admin/InvitesSection.tsx', 1],
  ['packages/ui/src/pages/admin/PluginSettingsSection.tsx', 1],
  ['packages/ui/src/pages/admin/SiteUpdatesCards.tsx', 1],
  ['packages/ui/src/pages/admin/SiteUpdatesSection.tsx', 1],
  ['packages/ui/src/pages/admin/SystemDiagnosticsSection.tsx', 1],
  ['packages/ui/src/pages/admin/WeeklyDigestPanel.tsx', 3],
  ['packages/ui/src/pages/IndexPage.tsx', 1],
  ['packages/ui/src/pages/PodcastPage.tsx', 1],
  ['packages/ui/src/pages/RecentChangesPage.tsx', 2],
  ['packages/ui/src/pages/research/ResearchQueuePage.tsx', 2],
  ['packages/ui/src/plugins/bookPublishing/BookDownloadPage.tsx', 3],
  ['packages/ui/src/plugins/bookPublishing/BookPublishingBackendSection.tsx', 1],
  ['packages/ui/src/plugins/bookPublishing/BookPublishingReadinessSection.tsx', 3],
  ['packages/ui/src/plugins/bookPublishing/PrebuiltBookEditionsSection.tsx', 1],
  ['packages/ui/src/plugins/narrativeAudio/narrativeAudioPlayerHelpers.tsx', 1],
  ['packages/ui/src/plugins/narrativeAudio/NarrativeAudioPlayers.tsx', 3],
  ['packages/ui/src/plugins/observabilityStats/ObservabilityStatsPanel.tsx', 1],
  ['packages/ui/src/plugins/openFinance/OpenFinanceAdminPanel.tsx', 3],
  ['packages/ui/src/plugins/openFinance/OpenFinanceAdminSections.tsx', 1],
  ['packages/ui/src/plugins/openFinance/OpenFinanceCostItemsFieldset.tsx', 2],
  ['packages/ui/src/plugins/recipes/RecipeCommentParts.tsx', 3],
  ['packages/ui/src/plugins/recipes/RecipeCommentsSection.tsx', 1],
  ['packages/ui/src/plugins/recipes/RecipeDetailPage.tsx', 1],
  ['packages/ui/src/plugins/recipes/RecipeEditorPage.tsx', 1],
  ['packages/ui/src/plugins/stories/DocumentaryPlayer.tsx', 2],
  ['packages/ui/src/plugins/stories/StoryDraftEditorPanel.tsx', 1],
  ['packages/ui/src/plugins/weeklyDigest/TopBarWeeklyDigestSwitch.tsx', 3],
]);

function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function walkTsxFiles(rootRel, rootDir, out = []) {
  const abs = path.join(rootDir, rootRel);
  if (!fs.existsSync(abs)) {
    return out;
  }
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
      continue;
    }
    const nextRel = path.join(rootRel, entry.name);
    if (entry.isDirectory()) {
      walkTsxFiles(nextRel, rootDir, out);
    } else if (
      entry.name.endsWith('.tsx') &&
      !/\.(test|spec)\.tsx$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(nextRel.replaceAll(path.sep, '/'));
    }
  }
  return out;
}

/**
 * Advances past a JSX opening tag starting at `<`, respecting quoted strings
 * and nested `{ ... }` JSX expression containers.
 */
function findTagEnd(source, startIndex) {
  let i = startIndex + 1;
  const n = source.length;
  let braceDepth = 0;
  let quote = null;

  while (i < n) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '>') {
      return i;
    }
    i += 1;
  }
  return -1;
}

function extractAttrRaw(attrsText, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{([^}]*)\\})`);
  const match = re.exec(attrsText);
  if (!match) {
    return null;
  }
  if (match[1] !== undefined) {
    return { kind: 'static', value: match[1] };
  }
  if (match[2] !== undefined) {
    return { kind: 'static', value: match[2] };
  }
  return { kind: 'expr', value: match[3] ?? '' };
}

function isLiveRegionTag(attrsText) {
  const ariaLive = extractAttrRaw(attrsText, 'aria-live');
  const role = extractAttrRaw(attrsText, 'role');

  const hasLiveAttr =
    ariaLive !== null && !(ariaLive.kind === 'static' && ariaLive.value.trim().toLowerCase() === 'off');

  const hasStatusOrAlertRole =
    role !== null &&
    ((role.kind === 'static' && (role.value === 'status' || role.value === 'alert')) ||
      (role.kind === 'expr' && /['"](?:status|alert)['"]/.test(role.value)));

  const hasAlertRole =
    role !== null &&
    ((role.kind === 'static' && role.value === 'alert') ||
      (role.kind === 'expr' && /['"]alert['"]/.test(role.value)));

  const hasStaticPolite =
    ariaLive !== null &&
    ((ariaLive.kind === 'static' && ariaLive.value.trim().toLowerCase() === 'polite') ||
      (ariaLive.kind === 'expr' && /^\s*['"]polite['"]\s*$/.test(ariaLive.value)));

  return {
    isLive: hasLiveAttr || hasStatusOrAlertRole,
    mismatchedAlertPolite: hasAlertRole && hasStaticPolite,
  };
}

function hasInlineAllowlistComment(source, lineNumber) {
  const lines = source.split('\n');
  const currentLine = lines[lineNumber - 1] ?? '';
  if (INLINE_ALLOWLIST_RE.test(currentLine)) {
    return true;
  }
  for (let idx = lineNumber - 2; idx >= Math.max(0, lineNumber - 3); idx -= 1) {
    const prev = (lines[idx] ?? '').trim();
    if (prev.length === 0) {
      continue;
    }
    return INLINE_ALLOWLIST_RE.test(prev);
  }
  return false;
}

/**
 * Checks whether the JSX tag at `startIndex` is immediately preceded by a
 * conditional JSX operator (`&&`, ternary `?` / `:`), or is returned directly
 * from an `if (...)` branch.
 */
function detectConditionalContext(source, startIndex) {
  let i = startIndex - 1;
  while (i >= 0) {
    const ch = source[i];
    if (/\s/.test(ch) || ch === '(') {
      i -= 1;
      continue;
    }
    // Skip trailing JSX comment `{/* ... */}` immediately before the tag
    if (ch === '}' && source.slice(Math.max(0, i - 2), i + 1) === '*/}') {
      const commentStart = source.lastIndexOf('{/*', i);
      if (commentStart !== -1) {
        i = commentStart - 1;
        continue;
      }
    }
    // Skip single-line comment `// ...`
    const lineStart = source.lastIndexOf('\n', i) + 1;
    const linePrefix = source.slice(lineStart, i + 1);
    if (/^\s*\/\//.test(linePrefix)) {
      i = lineStart - 1;
      continue;
    }
    break;
  }

  if (i < 0) {
    return null;
  }

  // Case 1: `{cond && (<div role="status">...)}`
  if (i >= 1 && source[i] === '&' && source[i - 1] === '&') {
    return 'logical-and';
  }

  // Case 2: `{cond ? (<div role="status">...) : ...}` or `{cond ? ... : (<div role="alert">...)}`
  if (source[i] === '?' || source[i] === ':') {
    return 'ternary';
  }

  // Case 3: `if (cond) { return (<p role="status">...); }`
  const precedingWindow = source.slice(Math.max(0, i - 200), i + 1);
  if (/\bif\s*\([^)]*\)\s*\{\s*return\s*$/.test(precedingWindow)) {
    return 'if-return';
  }

  return null;
}

export function scanSourceForLiveRegionViolations(source, filePath = '<input>') {
  const violations = [];
  const tagPattern = /<([A-Za-z][A-Za-z0-9_.-]*)(?=[\s/>])/g;
  let match;

  while ((match = tagPattern.exec(source)) !== null) {
    const tagName = match[1];
    const startIndex = match.index;
    const tagEnd = findTagEnd(source, startIndex);
    if (tagEnd === -1) {
      continue;
    }
    const selfClosing = source[tagEnd - 1] === '/';
    const attrs = source.slice(startIndex + 1 + tagName.length, selfClosing ? tagEnd - 1 : tagEnd);
    const { isLive, mismatchedAlertPolite } = isLiveRegionTag(attrs);
    if (!isLive) {
      continue;
    }

    const line = lineNumberAt(source, startIndex);

    if (mismatchedAlertPolite) {
      violations.push({
        file: filePath,
        line,
        kind: 'mismatched-alert-politeness',
        tag: tagName,
        detail: 'Do not combine role="alert" with aria-live="polite"; use separate StatusAnnouncer channels.',
      });
    }

    const conditionalKind = detectConditionalContext(source, startIndex);
    if (conditionalKind && !hasInlineAllowlistComment(source, line)) {
      violations.push({
        file: filePath,
        line,
        kind: 'conditional-live-region',
        tag: tagName,
        detail: `Conditionally mounted live region (${conditionalKind}); render a persistent StatusAnnouncer instead.`,
      });
    }
  }

  return violations;
}

export function runLiveRegionsAudit({
  rootDir = ROOT_DIR,
  scanRoots = DEFAULT_SCAN_ROOTS,
  legacyLimits = LEGACY_CONDITIONAL_LIVE_REGION_LIMITS,
} = {}) {
  const files = [];
  for (const rel of scanRoots) {
    walkTsxFiles(rel, rootDir, files);
  }
  const violations = [];
  const legacyCounts = new Map();

  for (const relFile of files) {
    const absFile = path.join(rootDir, relFile);
    const source = fs.readFileSync(absFile, 'utf8');
    const fileViolations = scanSourceForLiveRegionViolations(source, relFile);

    const mismatched = fileViolations.filter((v) => v.kind === 'mismatched-alert-politeness');
    const conditional = fileViolations.filter((v) => v.kind === 'conditional-live-region');

    violations.push(...mismatched);

    const allowedLegacyCount = legacyLimits.get(relFile) ?? 0;
    if (conditional.length > allowedLegacyCount) {
      violations.push(...conditional);
    } else if (conditional.length > 0) {
      legacyCounts.set(relFile, conditional.length);
    }
  }

  return {
    ok: violations.length === 0,
    filesScanned: files.length,
    violations,
    legacyCounts,
  };
}

function main() {
  const audit = runLiveRegionsAudit();
  for (const v of audit.violations) {
    console.error(`FAIL [live-regions] ${v.file}:${v.line} <${v.tag}> (${v.kind}): ${v.detail}`);
  }
  if (!audit.ok) {
    console.error(
      `Found ${audit.violations.length} WCAG 2.2 SC 4.1.3 (Status Messages) live-region violation(s) across ${audit.filesScanned} TSX files.`
    );
    process.exit(1);
  }
  console.log(
    `All ${audit.filesScanned} TSX files passed Kinloom WCAG 2.2 SC 4.1.3 (Status Messages) live-region static checks.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
