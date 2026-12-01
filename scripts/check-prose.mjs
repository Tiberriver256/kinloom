#!/usr/bin/env node
/**
 * Fast, zero-dependency prose linter mirroring the Kinloom Vale rule suite:
 * - Minimizing words (`simply`, `easily`, `just`, `quick`, `quickly`, `obviously`, `trivial`, `trivially`)
 * - Inclusive language (`whitelist` -> `allowlist`, `blacklist` -> `denylist`, `sanity check` -> `verification check`, `elderly` -> `older adults`, etc.)
 * - Genealogy GPS 3-layer terminology (`primary source` / `secondary source`)
 * - Input-neutral UI verbs (`click on` / `tap on` -> `select`, `type into` -> `enter in`, `click here`)
 * - Software anthropomorphism (`Kinloom thinks/knows/wants/decides/...`)
 * - Empty Markdown table cells (`| |`)
 * - Banned generic headings (`## Overview`, `## Introduction`, `## Known limitations`)
 *
 * Ignores fenced code blocks, inline code spans, link destination URLs, and Vale off/on regions.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ACTIVE_TOP_LEVEL_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'ROADMAP.md',
  'AGENTS.md',
  'docs/README.md',
];
export const ACTIVE_DOC_DIRS = ['docs/adr', 'docs/admin', 'docs/developers', 'docs/guide'];

const PROSE_RULES = [
  {
    rule: 'kinloom/minimizing-words',
    severity: 'warning',
    pattern: /\b(simply|easily|just|quick|quickly|obviously|trivial|trivially)\b/gi,
    formatMessage: (match) =>
      `Avoid minimizing word '${match[0]}'; state the step directly without assuming difficulty.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    pattern: /\b(whitelist(?:ed|ing)?)\b/gi,
    formatMessage: (match) => {
      const lower = match[0].toLowerCase();
      const replacement = lower.replace('white', 'allow');
      return `Use '${replacement}' instead of '${match[0]}' for inclusive language.`;
    },
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    pattern: /\b(blacklist(?:ed|ing)?)\b/gi,
    formatMessage: (match) => {
      const lower = match[0].toLowerCase();
      const replacement = lower.replace('black', 'deny');
      return `Use '${replacement}' instead of '${match[0]}' for inclusive language.`;
    },
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    pattern: /\b(sanity[- ]check)\b/gi,
    formatMessage: (match) => `Use 'verification check' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    pattern: /\b((?:the\s+)?elderly|senior\s+citizens?)\b/gi,
    formatMessage: (match) => `Use 'older adults' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    pattern: /\b(wheelchair[- ]bound)\b/gi,
    formatMessage: (match) => `Use 'uses a wheelchair' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/genealogy-terminology',
    severity: 'warning',
    pattern: /\b(primary\s+sources?)\b/gi,
    formatMessage: (match) =>
      `Use GPS 3-layer source terminology ('original source' or 'primary information') instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/genealogy-terminology',
    severity: 'warning',
    pattern: /\b(secondary\s+sources?)\b/gi,
    formatMessage: (match) =>
      `Use GPS 3-layer source terminology ('derivative source' or 'authored work') instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    pattern: /\b(click\s+on|tap\s+on)\b/gi,
    formatMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    pattern: /\b(type\s+into)\b/gi,
    formatMessage: (match) => `Use input-neutral phrasing 'enter in' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    pattern: /\b(click\s+here)\b/gi,
    formatMessage: (match) => `Use descriptive link text instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/anthropomorphism',
    severity: 'warning',
    pattern:
      /\b((?:Kinloom|the\s+(?:system|app|application|compiler|parser|filter|privacy\s+filter|worker|CLI))\s+(?:thinks|knows|wants|decides|tries|believes|remembers|understands|feels))\b/gi,
    formatMessage: (match) =>
      `Describe system mechanics objectively instead of anthropomorphizing ('${match[0]}').`,
  },
];

const GENERIC_HEADING_RE = /^\s{0,3}(#{2,6})\s+(overview|introduction|known\s+limitations)\s*#*\s*$/i;
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const IGNORE_OFF_RE = /<!--\s*(?:vale\s+off|check-prose-disable)\s*-->/i;
const IGNORE_ON_RE = /<!--\s*(?:vale\s+on|check-prose-enable)\s*-->/i;

function normalizePosix(relPath) {
  return relPath.replaceAll(path.sep, '/');
}

function walkMarkdownFiles(rootDir, relDir, out = []) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) {
    return out;
  }
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const nextRel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(rootDir, nextRel, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(normalizePosix(nextRel));
    }
  }
  return out;
}

export function collectActiveDocFiles(rootDir = DEFAULT_ROOT) {
  const files = [];
  const seen = new Set();

  for (const relFile of ACTIVE_TOP_LEVEL_DOCS) {
    if (fs.existsSync(path.join(rootDir, relFile)) && !seen.has(relFile)) {
      seen.add(relFile);
      files.push(relFile);
    }
  }

  for (const relDir of ACTIVE_DOC_DIRS) {
    for (const file of walkMarkdownFiles(rootDir, relDir).toSorted()) {
      if (!seen.has(file)) {
        seen.add(file);
        files.push(file);
      }
    }
  }

  return files;
}

function parseFenceOpen(line) {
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

function isFenceClose(line, fence) {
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

function maskInlineCode(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < n && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeIdx = line.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        out += ' '.repeat(closeIdx + tickLen - i);
        i = closeIdx + tickLen;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

/**
 * Masks Markdown link destinations `[label](destination)` and bare URLs so path slugs
 * (such as `quick-start.md` or `#overview`) do not trigger prose rules.
 */
function maskLinkDestinations(line) {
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
        out += '](';
        out += ' '.repeat(cursor - i - 3);
        out += ')';
        i = cursor;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out.replace(/https?:\/\/\S+/gi, (url) => ' '.repeat(url.length));
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 3) {
    return null;
  }
  if (TABLE_SEPARATOR_RE.test(trimmed)) {
    return null;
  }

  const cells = [];
  let current = '';
  let inCodeTicks = 0;

  for (let i = 1; i < trimmed.length - 1; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && inCodeTicks === 0 && i + 1 < trimmed.length - 1) {
      current += ch + trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < trimmed.length - 1 && trimmed[i + tickLen] === '`') {
        tickLen += 1;
      }
      current += '`'.repeat(tickLen);
      if (inCodeTicks === 0) {
        inCodeTicks = tickLen;
      } else if (inCodeTicks === tickLen) {
        inCodeTicks = 0;
      }
      i += tickLen - 1;
      continue;
    }
    if (ch === '|' && inCodeTicks === 0) {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells;
}

export function lintMarkdownProse(markdownText, relFile = '<input>') {
  const violations = [];
  const lines = markdownText.split(/\r?\n/);
  let activeFence = null;
  let ignoreRegion = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;

    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      continue;
    }

    if (IGNORE_OFF_RE.test(line)) {
      ignoreRegion = true;
      continue;
    }
    if (IGNORE_ON_RE.test(line)) {
      ignoreRegion = false;
      continue;
    }
    if (ignoreRegion) {
      continue;
    }

    const headingMatch = GENERIC_HEADING_RE.exec(line);
    if (headingMatch) {
      violations.push({
        rule: 'kinloom/generic-heading',
        severity: 'warning',
        file: relFile,
        line: lineNo,
        match: `${headingMatch[1]} ${headingMatch[2]}`,
        message: `Replace generic heading '${headingMatch[1]} ${headingMatch[2]}' with a specific, topic-anchored heading.`,
      });
    }

    const tableCells = splitMarkdownTableRow(line);
    if (tableCells && tableCells.length >= 2) {
      const emptyColumns = [];
      for (let colIdx = 0; colIdx < tableCells.length; colIdx += 1) {
        if (tableCells[colIdx].trim().length === 0) {
          emptyColumns.push(colIdx + 1);
        }
      }
      if (emptyColumns.length > 0) {
        violations.push({
          rule: 'kinloom/empty-table-cell',
          severity: 'warning',
          file: relFile,
          line: lineNo,
          match: '| |',
          message: `Markdown table row has empty cell(s) at column ${emptyColumns.join(', ')}. Use 'None' or '—' instead of leaving blank cells.`,
        });
      }
    }

    const proseLine = maskLinkDestinations(maskInlineCode(line));
    for (const ruleDef of PROSE_RULES) {
      ruleDef.pattern.lastIndex = 0;
      let match;
      while ((match = ruleDef.pattern.exec(proseLine)) !== null) {
        violations.push({
          rule: ruleDef.rule,
          severity: ruleDef.severity,
          file: relFile,
          line: lineNo,
          match: match[0],
          message: ruleDef.formatMessage(match),
        });
      }
    }
  }

  return violations;
}

export function runProseCheck({ rootDir = DEFAULT_ROOT, files } = {}) {
  const checkedFiles = files ?? collectActiveDocFiles(rootDir);
  const violations = [];

  for (const relFile of checkedFiles) {
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      violations.push({
        rule: 'kinloom/missing-file',
        severity: 'error',
        file: relFile,
        line: 1,
        match: relFile,
        message: `Document '${relFile}' does not exist.`,
      });
      continue;
    }
    const content = fs.readFileSync(absFile, 'utf8');
    violations.push(...lintMarkdownProse(content, normalizePosix(relFile)));
  }

  let errorCount = 0;
  let warningCount = 0;
  for (const v of violations) {
    if (v.severity === 'error') {
      errorCount += 1;
    } else {
      warningCount += 1;
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
    counts: {
      error: errorCount,
      warning: warningCount,
      total: violations.length,
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const rawArgs = process.argv.slice(2);
  let reportOnly = false;
  let jsonOutput = false;
  const positionalFiles = [];

  for (const arg of rawArgs) {
    if (arg === '--report-only') {
      reportOnly = true;
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (!arg.startsWith('-')) {
      positionalFiles.push(arg);
    }
  }

  const result = runProseCheck({
    rootDir: DEFAULT_ROOT,
    files: positionalFiles.length > 0 ? positionalFiles : undefined,
  });

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    const header = reportOnly
      ? `Prose check REPORT (${result.counts.total} finding(s): ${result.counts.error} error(s), ${result.counts.warning} warning(s) across ${result.checkedFiles.length} file(s)):\n`
      : `Prose check FAILED with ${result.counts.total} finding(s) (${result.counts.error} error(s), ${result.counts.warning} warning(s) across ${result.checkedFiles.length} file(s)):\n`;
    const printer = reportOnly ? console.log : console.error;
    printer(header);
    for (const v of result.violations) {
      printer(`  [${v.severity.toUpperCase()}][${v.rule}] ${v.file}:${v.line}: ${v.message}`);
    }
  } else {
    console.log(`Prose check PASSED (${result.checkedFiles.length} markdown files, 0 prose violations).`);
  }

  if (!result.ok && !reportOnly) {
    process.exit(1);
  }
}
