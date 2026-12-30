/**
 * Shared site-update documentation drift scanner used by both
 * `scripts/check-docs.mjs` and `scripts/check-user-guide.mjs`.
 */

const HISTORICAL_DOC_FILES = new Set(['docs/architecture-scorecard.md', 'docs/ts-cli-migration-plan.md']);

export function isArchivedOrHistoricalDoc(relFile) {
  if (relFile.startsWith('docs/plans/')) {
    return true;
  }
  if (HISTORICAL_DOC_FILES.has(relFile)) {
    return true;
  }
  return /^docs\/ux-[a-z0-9-]+-wave-\d+\.md$/i.test(relFile);
}

export function parseMarkdownFenceOpen(line) {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  const marker = match[1];
  const info = match[2].trim();
  if (marker[0] === '`' && info.includes('`')) {
    return null;
  }
  return { char: marker[0], length: marker.length, info };
}

export function isMarkdownFenceClose(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence.char) {
      return false;
    }
  }
  return true;
}

/**
 * Replaces Markdown link destinations `[label](destination)` and bare URLs with a sentinel
 * so URL path slugs do not trigger drift rules and adjacent tokens cannot bridge across them.
 */
export function stripMarkdownLinkDestinations(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === ']' && line[i + 1] === '(') {
      let depth = 1;
      let cursor = i + 2;
      while (cursor < line.length && depth > 0) {
        if (line[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (line[cursor] === '(') {
          depth += 1;
        } else if (line[cursor] === ')') {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth === 0) {
        out += '](§)';
        i = cursor;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out.replace(/https?:\/\/\S+/gi, '§');
}

/**
 * Masks inline code spans (and optionally MDX comments `{/* ... *\/}`) using the `§` sentinel
 * so tokens on either side of a masked span cannot bridge into a false-positive phrase match.
 */
export function sanitizeDriftLine(line, { stripMdxComments = false, inMdxComment = false } = {}) {
  let out = '';
  let i = 0;
  let insideComment = inMdxComment;
  const n = line.length;

  while (i < n) {
    if (insideComment) {
      const closeIdx = line.indexOf('*/}', i);
      if (closeIdx === -1) {
        break;
      }
      out += '§';
      insideComment = false;
      i = closeIdx + 3;
      continue;
    }

    if (stripMdxComments && line.startsWith('{/*', i)) {
      const closeIdx = line.indexOf('*/}', i + 3);
      out += '§';
      if (closeIdx === -1) {
        insideComment = true;
        break;
      }
      i = closeIdx + 3;
      continue;
    }

    if (line[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < n && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeIdx = line.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        out += '§';
        i = closeIdx + tickLen;
        continue;
      }
    }

    out += line[i];
    i += 1;
  }

  return {
    text: stripMarkdownLinkDestinations(out),
    inMdxComment: insideComment,
  };
}

export const SITE_UPDATE_STALE_UI_RULES = [
  {
    id: 'safety-checkpoints-heading',
    pattern: /\bSafety Checkpoints\s*&\s*Rollback\b/i,
    message:
      "Stale site-update UI label 'Safety Checkpoints & Rollback'. Use 'Version Checkpoints & Rollback' instead.",
  },
  {
    id: 'save-backup-checkpoint',
    pattern: /\bSave a backup checkpoint before updating\b/i,
    message:
      "Stale site-update UI label 'Save a backup checkpoint before updating'. Use 'Record a version checkpoint before updating' instead.",
  },
  {
    id: 'always-create-data-backup',
    pattern: /\bAlways create a data backup checkpoint before updating\b/i,
    message:
      "Stale site-update UI label 'Always create a data backup checkpoint before updating'. Use 'Always record a version checkpoint before updating' instead.",
  },
  {
    id: 'confirm-restore-version',
    pattern: /\bConfirm Restore\s+v/i,
    message:
      "Stale site-update UI label 'Confirm Restore v…'. Use the two-step 'Restore v…' confirmation label instead.",
  },
  {
    id: 'also-restore-archive-data',
    pattern: /\bAlso restore family archive data\b/i,
    message:
      "Removed site-update UI label 'Also restore family archive data'. Rollback restores the Kinloom app version only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.",
  },
  {
    id: 'pre-update-backup-checkpoint',
    pattern: /\bpre-update backup checkpoints?\b/i,
    message:
      "Stale site-update phrase 'pre-update backup checkpoint'. Use 'pre-update version checkpoint' instead.",
  },
  {
    id: 'nonexistent-export-button',
    pattern:
      /\buse\s+(?:\*\*)?Export(?:\*\*)?(?:,\s+off-site\s+backups,)?\s+or\s+(?:Cloudflare\s+)?D1\s+Time\s+Travel\b/i,
    message:
      "Nonexistent Admin UI 'Export' button reference. Direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for archive data recovery.",
  },
];

export const SITE_UPDATE_DATA_ROLLBACK_RULES = [
  {
    id: 'optional-data-snapshot',
    pattern: /\boptional\s+(?:local\s+)?(?:archive[- ]?)?data[- ]?snapshot\b/i,
    message:
      'Removed site-update claim promising an optional archive-data snapshot on checkpoints or rollback. Checkpoints roll back the Kinloom app version only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.',
  },
  {
    id: 'optional-with-data-snapshot',
    pattern: /\boptional\s*\(\s*with\s+data\s+snapshot\s*\)/i,
    message:
      "Removed site-update claim 'Optional (with data snapshot)'. Checkpoints roll back the Kinloom app version only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.",
  },
  {
    id: 'restore-archive-data-to-snapshot',
    pattern:
      /\brestor(?:e|es|ing)\s+archive\s+data\s+to\s+(?:the\s+checkpoint(?:'s)?\s+)?(?:revision\s+)?snapshot\b/i,
    message:
      'Removed site-update claim that rollback restores archive data to a checkpoint snapshot. Checkpoints roll back the Kinloom app version only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.',
  },
  {
    id: 'data-snapshot-rollback',
    pattern: /\bdata[- ]?snapshot\s+rollback\b/i,
    message:
      'Removed site-update claim referencing archive-data snapshot rollback. Checkpoints roll back the Kinloom app version only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.',
  },
  {
    id: 'local-rollback-snapshot',
    pattern: /\blocal\s+rollback\s+snapshot\s+of\s+(?:core\s+)?(?:structured\s+)?archive\s+records\b/i,
    message:
      'Removed site-update claim describing checkpoints as a local rollback snapshot of archive records. Checkpoints store version metadata only; direct readers to off-site backups, D1 SQL exports, or Cloudflare D1 Time Travel for data recovery.',
  },
];

function matchSanitizedText({ text, line, staleUiRule, dataRollbackRule }) {
  const matches = [];
  for (const ruleDef of SITE_UPDATE_STALE_UI_RULES) {
    if (ruleDef.pattern.test(text)) {
      matches.push({ rule: staleUiRule, line, message: ruleDef.message });
    }
  }
  for (const ruleDef of SITE_UPDATE_DATA_ROLLBACK_RULES) {
    if (ruleDef.pattern.test(text)) {
      matches.push({ rule: dataRollbackRule, line, message: ruleDef.message });
      break;
    }
  }
  return matches;
}

export function scanSiteUpdateDriftText({ text, line = 1, staleUiRule, dataRollbackRule }) {
  const { text: sanitized } = sanitizeDriftLine(text);
  return matchSanitizedText({ text: sanitized, line, staleUiRule, dataRollbackRule });
}

export function scanSiteUpdateDriftLines({
  lines,
  lineOffset = 0,
  disabledLines = null,
  stripMdxComments = false,
  staleUiRule,
  dataRollbackRule,
}) {
  const violations = [];
  let activeFence = null;
  let inMdxComment = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (activeFence) {
      if (isMarkdownFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    if (!inMdxComment) {
      const open = parseMarkdownFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }
    }

    const sanitized = sanitizeDriftLine(line, { stripMdxComments, inMdxComment });
    inMdxComment = sanitized.inMdxComment;

    if (disabledLines?.has(idx + 1)) {
      continue;
    }

    violations.push(
      ...matchSanitizedText({
        text: sanitized.text,
        line: lineOffset + idx + 1,
        staleUiRule,
        dataRollbackRule,
      })
    );
  }

  return violations;
}
