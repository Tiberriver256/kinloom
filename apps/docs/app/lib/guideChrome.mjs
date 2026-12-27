/**
 * Single source of truth for Kinloom End-User Guide framing chrome shared across
 * the React Router web guide, Typst PDF compiler, and verification drift checks.
 */

export const DEFAULT_OPTIONAL_FEATURE_LABEL =
  'Optional archive feature — ask your archive administrator or hosting helper to install it if you do not see it in your archive.';

export const PART_METADATA = Object.freeze({
  1: Object.freeze({
    kicker: 'Part 1',
    title: 'Getting started',
    fullTitle: 'Part 1: Getting started',
    summary:
      'Sign in, move around the archive, adjust light or dark reading themes, search records, and try interactive walkthroughs.',
  }),
  2: Object.freeze({
    kicker: 'Part 2',
    title: 'Exploring your family history',
    fullTitle: 'Part 2: Exploring your family history',
    summary:
      'Read Person Profiles and Place Profiles, trace the Family Tree and Migration Map, inspect original scans, and weigh historical evidence.',
  }),
  3: Object.freeze({
    kicker: 'Part 3',
    title: 'Discussing, researching, and editing together',
    fullTitle: 'Part 3: Discussing, researching, and editing together',
    summary:
      'Comment on biographies and photographs, ask or answer research questions, add records and uncertain dates, and review changes together.',
  }),
  4: Object.freeze({
    kicker: 'Part 4',
    title: 'Optional archive features',
    fullTitle: 'Part 4: Optional archive features',
    summary:
      'Explore optional family archive features installed on your site, such as Family Books, Stories, Recipe Box, and Weekly Updates.',
  }),
  5: Object.freeze({
    kicker: 'Part 5',
    title: 'Managing your archive',
    fullTitle: 'Part 5: Managing your archive',
    summary:
      'Enroll family members, adjust permissions, configure installed plugins, manage software updates and rollback checkpoints, plan backups with your hosting helper, and inspect diagnostics.',
  }),
});

export const ADMIN_COVER_TABLE_ROWS = Object.freeze([
  Object.freeze({
    section: 'People & Access',
    description:
      'Add family members, adjust Viewer/Editor/Admin roles, and manage invite links and Access Tokens.',
  }),
  Object.freeze({
    section: 'Updates & Backups',
    description:
      'Check for software updates, set automatic update rules, restore software-only rollback checkpoints, and plan off-site backups with your hosting helper.',
  }),
  Object.freeze({
    section: 'Plugins & Publishing',
    description:
      'Configure installed optional features, compile Family Books, configure Weekly Family Updates, and manage support links.',
  }),
  Object.freeze({
    section: 'Diagnostics & Docs',
    description:
      'View technical diagnostics, copy privacy-safe bug reports, and read built-in release notes.',
  }),
]);

export const BANNED_LEGACY_CAPABILITY_RULES = Object.freeze([
  Object.freeze({
    id: 'run-backups',
    pattern: /\brun\s+backups?\b/i,
    reason:
      'Site Administration only manages software rollback checkpoints; full off-site backups run outside Kinloom via a hosting helper.',
  }),
  Object.freeze({
    id: 'enable-optional-features',
    pattern: /\benable\s+optional\s+features?\b/i,
    reason:
      'Site Administration only configures already-installed optional features; a hosting helper installs or removes them.',
  }),
  Object.freeze({
    id: 'ask-admin-turn-on',
    pattern: /\bask\s+your\s+archive\s+administrator\s+to\s+turn\s+it\s+on\b/i,
    reason:
      'Missing optional features cannot be turned on inside Kinloom; readers should ask their archive administrator or hosting helper to install them.',
  }),
  Object.freeze({
    id: 'enabled-by-admin',
    pattern: /\bfeatures?\s+enabled\s+by\s+your\s+administrator\b/i,
    reason: 'Optional features are installed on the site by a hosting helper rather than enabled in-app.',
  }),
  Object.freeze({
    id: 'turn-optional-features-on',
    pattern: /\bturn\s+optional\s+features?\s+on\b/i,
    reason: 'Optional features are installed outside Kinloom by a hosting helper.',
  }),
  Object.freeze({
    id: 'site-host',
    pattern: /\bsite\s+hosts?\b/i,
    reason:
      'Use the canonical term "hosting helper" instead of "site host" when referring to the person who hosts or installs optional features.',
  }),
  Object.freeze({
    id: 'audio-share-raw-link-only',
    pattern: /\bcopies\s+a\s+link\s+to\s+that\s+exact\s+timestamp\b/i,
    reason:
      'Audio Share opens ShareInviteModal (with Family Guest Pass, Start at current time, preview card, and PNG export) except on public mobile browsers.',
  }),
  Object.freeze({
    id: 'tree-share-copies-link',
    pattern: /\bselect\s+share\s+to\s+copy\s+a\s+link\s+to\s+the\s+current\s+view\b/i,
    reason:
      'Family Tree and Fan Share buttons open ShareInviteModal with Ancestor Fan Chart previews and living-relative redaction rather than copying a raw link.',
  }),
  Object.freeze({
    id: 'podcast-page-subscribe-label',
    pattern: /\bselect\s+subscribe\s+to\s+podcast\s+on\s+\/podcast\b/i,
    reason:
      'The visible button label on /podcast is "Subscribe" (while "Subscribe to Podcast" appears in Account menu, Archive menu, and the audio player).',
  }),
]);

/**
 * Scans extracted PDF or web text for banned legacy capability phrases.
 * Normalizes whitespace so phrases wrapped across lines are still detected.
 */
export function findLegacyCapabilityDrift(text) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ');
  const findings = [];

  for (const rule of BANNED_LEGACY_CAPABILITY_RULES) {
    const match = rule.pattern.exec(normalized);
    if (match) {
      findings.push({
        ruleId: rule.id,
        match: match[0],
        reason: rule.reason,
      });
    }
  }

  return findings;
}
