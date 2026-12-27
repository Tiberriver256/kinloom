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
import { parseSync } from 'vite';
import { collectCheckedDocFiles } from './check-docs.mjs';
import { GENERIC_HEADING_RE, PROSE_RULES, splitSentences } from './prose-rules.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ACTIVE_UI_DIRS = ['packages/ui/src', 'packages/server/src/email'];

const COPY_JSX_ATTRIBUTES = new Set([
  'title',
  'aria-label',
  'placeholder',
  'alt',
  'eyebrow',
  'label',
  'summary',
  'description',
]);

const COPY_OBJECT_KEYS = new Set([
  'title',
  'label',
  'summary',
  'description',
  'eyebrow',
  'heading',
  'subheading',
  'placeholder',
  'tooltip',
  'hint',
  'message',
  'body',
  'text',
  'caption',
  'alt',
  'instructions',
  'transcript',
  'highlights',
  'summaryLines',
  'shortLabel',
  'sources',
  'detail',
  'steps',
]);

const NON_COPY_PROP_KEYS = new Set([
  'className',
  'class',
  'id',
  'key',
  'name',
  'type',
  'role',
  'href',
  'to',
  'src',
  'rel',
  'target',
  'method',
  'action',
  'accept',
  'autoComplete',
  'inputMode',
  'enterKeyHint',
  'storageKey',
  'pluginId',
  'stepId',
  'chapterId',
  'icon',
  'variant',
  'size',
  'color',
  'fill',
  'stroke',
  'viewBox',
  'd',
  'transform',
  'style',
  'fontFamily',
  'gridTemplateColumns',
  'gridTemplateRows',
  'border',
  'background',
  'margin',
  'padding',
]);

const NON_COPY_CALLEES = new Set([
  'cx',
  'joinClasses',
  'clsx',
  'classNames',
  'querySelector',
  'querySelectorAll',
  'getElementById',
  'getElementsByClassName',
  'matches',
  'closest',
  'addEventListener',
  'removeEventListener',
  'getAttribute',
  'setAttribute',
  'hasAttribute',
  'removeAttribute',
  'startsWith',
  'endsWith',
  'includes',
  'indexOf',
  'split',
  'replace',
  'replaceAll',
  'match',
  'test',
  'exec',
  'RegExp',
  'getItem',
  'setItem',
  'removeItem',
]);

export const UI_ONLY_PROSE_RULES = [
  {
    rule: 'kinloom/ui-cli-command',
    severity: 'error',
    pattern:
      /\bkinloom\s+(?:stories|sync|build|init|audit|integrate|pronounce|dev|deploy|migrate|import|export|check|publish|verify|setup|doctor|upgrade|serve|start)(?:\s+[a-z0-9-]+)?\b/gi,
    formatMessage: (match) =>
      `Avoid CLI command '${match[0]}' in reader-facing UI copy; explain the action in plain language.`,
  },
  {
    rule: 'kinloom/ui-package-name',
    severity: 'error',
    pattern: /@kinloom\/[a-z0-9_*-]+/gi,
    formatMessage: (match) => `Avoid internal package name '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-plugin-factory',
    severity: 'error',
    pattern: /\bcreate[A-Z][A-Za-z0-9]*Plugin\s*\(\s*\)/g,
    formatMessage: (match) => `Avoid internal plugin factory '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(specialty\s+stories)\b/gi,
    formatMessage: (match) => `Use canonical Kinloom term 'Family Stories' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(bundle\s+revision)\b/gi,
    formatMessage: (match) => `Use canonical Kinloom term 'Archive Revision' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(server-instance)\b/gi,
    formatMessage: (match) =>
      `Avoid internal term '${match[0]}' in reader-facing UI copy; use plain archive terminology.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(zero-baseline)\b/gi,
    formatMessage: (match) => `Avoid technical chart jargon '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(primary\s+cta)\b/gi,
    formatMessage: (match) => `Use plain UI label 'Primary button' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(private\s+tokens?|feed\s+tokens?)\b/gi,
    formatMessage: (match) =>
      `Use canonical Kinloom term 'personal subscription link' instead of '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(rotate\s+feed\s+links?|rotate\s+it|rotate\s+your)\b/gi,
    formatMessage: (match) =>
      `Use plain action phrasing ('Create New Link' or 'create a new link') instead of '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern: /\b(have\s+been\s+revoked|can\s+be\s+revoked|can\s+revoke)\b/gi,
    formatMessage: (match) =>
      `Use plain language ('no longer works' or 'turn it off') instead of '${match[0]}' in reader-facing UI copy.`,
  },
  {
    rule: 'kinloom/ui-ubiquitous-language',
    severity: 'warning',
    pattern:
      /\b(server-hosted|static\s+sites?|static\s+archives?(?:\s+exports?)?|no\s+server\s+requests?)\b/gi,
    formatMessage: (match) =>
      `Avoid hosting jargon '${match[0]}' in reader-facing UI copy; describe archive capabilities in plain language.`,
  },
  {
    rule: 'kinloom/ui-input-neutral-ui',
    severity: 'warning',
    pattern:
      /(?<!double-)\b(one(?:-|\s+)click|single\s+click|click(?!\s+(?:on|to|here)\b)|tap(?!\s+(?:on|to)\b))\b/gi,
    formatMessage: (match) =>
      /^(?:one(?:-|\s+)click|single\s+click)$/i.test(match[0])
        ? `Use input-neutral phrasing ('in one step' or 'single-step') instead of '${match[0]}' in reader-facing UI copy.`
        : `Use input-neutral verb 'select' (or 'open') instead of '${match[0]}' in reader-facing UI copy.`,
  },
];

const UI_PROSE_RULES = [...PROSE_RULES, ...UI_ONLY_PROSE_RULES];

const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const IGNORE_OFF_RE = /(?:<!--|\{\s*\/\*)\s*(?:vale\s+off|check-prose-disable)\s*(?:-->|\*\/\s*\})/i;
const IGNORE_ON_RE = /(?:<!--|\{\s*\/\*)\s*(?:vale\s+on|check-prose-enable)\s*(?:-->|\*\/\s*\})/i;

function normalizePosix(relPath) {
  return relPath.replaceAll(path.sep, '/');
}

export function collectActiveDocFiles(rootDir = DEFAULT_ROOT) {
  return collectCheckedDocFiles(rootDir);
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

export function maskInlineCode(line) {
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
        out += '§';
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

const FAMILY_GUIDE_MAX_SENTENCE_WORDS = 30;
const ATX_HEADING_RE = /^\s{0,3}#{1,6}\s/;
const LIST_ITEM_PREFIX_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;

function isFamilyGuideDoc(relFile) {
  const normalized = normalizePosix(relFile);
  return (
    normalized.endsWith('.md') &&
    (normalized.startsWith('docs/guide/') || normalized.includes('/docs/guide/'))
  );
}

function isHorizontalRule(trimmed) {
  if (trimmed.length < 3) {
    return false;
  }
  let marker = '';
  let count = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === ' ' || ch === '\t') {
      continue;
    }
    if (ch !== '-' && ch !== '*' && ch !== '_') {
      return false;
    }
    if (!marker) {
      marker = ch;
    } else if (ch !== marker) {
      return false;
    }
    count += 1;
  }
  return count >= 3;
}

/**
 * Strips inline code spans (replaced with a single placeholder token `Code`),
 * Markdown images, Markdown link destinations (keeping link label text),
 * bare URLs, and emphasis markers in linear time.
 */
function stripMarkdownInlineForSentences(text) {
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    // Inline code span -> single placeholder token 'Code'
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < n && text[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeIdx = text.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        out += 'Code';
        i = closeIdx + tickLen;
        continue;
      }
    }

    // Image ![alt](dest) -> omitted
    if (ch === '!' && i + 1 < n && text[i + 1] === '[') {
      const closeBracket = text.indexOf(']', i + 2);
      if (closeBracket !== -1 && closeBracket + 1 < n && text[closeBracket + 1] === '(') {
        let depth = 1;
        let cursor = closeBracket + 2;
        while (cursor < n && depth > 0) {
          if (text[cursor] === '\\') {
            cursor += 2;
            continue;
          }
          if (text[cursor] === '(') {
            depth += 1;
          } else if (text[cursor] === ')') {
            depth -= 1;
          }
          cursor += 1;
        }
        if (depth === 0) {
          i = cursor;
          continue;
        }
      }
    }

    // Link [label](dest) -> keep label only
    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && closeBracket + 1 < n && text[closeBracket + 1] === '(') {
        let depth = 1;
        let cursor = closeBracket + 2;
        while (cursor < n && depth > 0) {
          if (text[cursor] === '\\') {
            cursor += 2;
            continue;
          }
          if (text[cursor] === '(') {
            depth += 1;
          } else if (text[cursor] === ')') {
            depth -= 1;
          }
          cursor += 1;
        }
        if (depth === 0) {
          out += stripMarkdownInlineForSentences(text.slice(i + 1, closeBracket));
          i = cursor;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out.replace(/https?:\/\/\S+/gi, 'link').replace(/[*_~]+/g, '');
}

function countGuideWords(sentence) {
  return sentence
    .trim()
    .split(/\s+/)
    .filter((token) => /[A-Za-z0-9]/.test(token)).length;
}

export function lintMarkdownProse(markdownText, relFile = '<input>') {
  const violations = [];
  const lines = markdownText.split(/\r?\n/);
  const checkSentenceLength = isFamilyGuideDoc(relFile);
  let activeFence = null;
  let ignoreRegion = false;
  let inHtmlComment = false;
  let proseBlock = [];
  let proseBlockStartLine = 0;
  let proseBlockIsQuote = false;

  const flushProseBlock = () => {
    if (!checkSentenceLength || proseBlock.length === 0) {
      proseBlock = [];
      proseBlockStartLine = 0;
      proseBlockIsQuote = false;
      return;
    }
    const cleaned = stripMarkdownInlineForSentences(proseBlock.join(' '));
    for (const sentence of splitSentences(cleaned)) {
      const words = countGuideWords(sentence);
      if (words > FAMILY_GUIDE_MAX_SENTENCE_WORDS) {
        const snippet = sentence.length > 70 ? `${sentence.slice(0, 70)}...` : sentence;
        violations.push({
          rule: 'kinloom/sentence-length',
          severity: 'warning',
          file: relFile,
          line: proseBlockStartLine,
          match: snippet,
          message: `Sentence has ${words} words (recommended <= ${FAMILY_GUIDE_MAX_SENTENCE_WORDS} for family guides): "${snippet}"`,
        });
      }
    }
    proseBlock = [];
    proseBlockStartLine = 0;
    proseBlockIsQuote = false;
  };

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
      flushProseBlock();
      activeFence = open;
      continue;
    }

    if (IGNORE_OFF_RE.test(line)) {
      flushProseBlock();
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

    if (checkSentenceLength) {
      const trimmed = line.trim();
      if (inHtmlComment) {
        flushProseBlock();
        if (trimmed.includes('-->')) {
          inHtmlComment = false;
        }
      } else if (trimmed.startsWith('<!--')) {
        flushProseBlock();
        const closeIdx = trimmed.indexOf('-->', 4);
        if (closeIdx === -1) {
          inHtmlComment = true;
        }
      } else if (
        trimmed.length === 0 ||
        ATX_HEADING_RE.test(line) ||
        tableCells !== null ||
        TABLE_SEPARATOR_RE.test(trimmed) ||
        isHorizontalRule(trimmed)
      ) {
        flushProseBlock();
      } else if (trimmed.startsWith('>')) {
        const inner = trimmed.replace(/^>+\s?/, '').trim();
        if (!inner) {
          flushProseBlock();
        } else {
          if (!proseBlockIsQuote) {
            flushProseBlock();
            proseBlockIsQuote = true;
          }
          if (LIST_ITEM_PREFIX_RE.test(inner)) {
            flushProseBlock();
            proseBlockIsQuote = true;
            proseBlockStartLine = lineNo;
            proseBlock.push(inner.replace(LIST_ITEM_PREFIX_RE, ''));
          } else {
            if (proseBlock.length === 0) {
              proseBlockStartLine = lineNo;
            }
            proseBlock.push(inner);
          }
        }
      } else if (LIST_ITEM_PREFIX_RE.test(line)) {
        flushProseBlock();
        proseBlockStartLine = lineNo;
        proseBlock.push(line.replace(LIST_ITEM_PREFIX_RE, '').trim());
      } else {
        if (proseBlockIsQuote) {
          flushProseBlock();
        }
        if (proseBlock.length === 0) {
          proseBlockStartLine = lineNo;
        }
        proseBlock.push(trimmed);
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

  flushProseBlock();

  return violations;
}

export function collectActiveUiFiles(rootDir = DEFAULT_ROOT) {
  const files = [];
  const seen = new Set();

  function walkUi(relDir) {
    const absDir = path.join(rootDir, relDir);
    if (!fs.existsSync(absDir)) {
      return;
    }
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.git' ||
        entry.name === 'dist' ||
        entry.name === 'generated'
      ) {
        continue;
      }
      const nextRel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        walkUi(nextRel);
      } else if (
        entry.isFile() &&
        /\.(ts|tsx)$/.test(entry.name) &&
        !/\.(?:test|spec)\.(ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith('.d.ts')
      ) {
        const normalized = normalizePosix(nextRel);
        if (!seen.has(normalized)) {
          seen.add(normalized);
          files.push(normalized);
        }
      }
    }
  }

  for (const relDir of ACTIVE_UI_DIRS) {
    walkUi(relDir);
  }

  return files.toSorted();
}

function buildLineStarts(sourceText) {
  const starts = [0];
  for (let i = 0; i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLine(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

function collectJsIgnoredLines(sourceText) {
  const ignored = new Set();
  const lines = sourceText.split(/\r?\n/);
  let inDisableBlock = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;

    if (/check-prose-disable-next-line/i.test(line)) {
      ignored.add(lineNo + 1);
      continue;
    }
    if (/check-prose-disable-line/i.test(line)) {
      ignored.add(lineNo);
      continue;
    }
    if (/check-prose-enable/i.test(line)) {
      inDisableBlock = false;
      continue;
    }
    if (/check-prose-disable/i.test(line)) {
      const codeBeforeComment = line
        .replace(/\/\/.*$/, '')
        .replace(/\/\*.*?\*\//g, '')
        .trim();
      if (codeBeforeComment.length > 0) {
        ignored.add(lineNo);
      } else {
        inDisableBlock = true;
      }
      continue;
    }
    if (inDisableBlock) {
      ignored.add(lineNo);
    }
  }

  return ignored;
}

function getJsxAttributeName(attrNode) {
  if (attrNode?.type !== 'JSXAttribute') {
    return null;
  }
  if (attrNode.name?.type === 'JSXIdentifier') {
    return attrNode.name.name;
  }
  return null;
}

function getPropertyKeyName(propNode) {
  if (!propNode || propNode.computed) {
    return null;
  }
  if (propNode.key?.type === 'Identifier') {
    return propNode.key.name;
  }
  if (propNode.key?.type === 'Literal' && typeof propNode.key.value === 'string') {
    return propNode.key.value;
  }
  return null;
}

function getCalleeName(callee) {
  if (!callee) {
    return null;
  }
  if (callee.type === 'Identifier') {
    return callee.name;
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

function isConsoleCall(callee) {
  return (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'console'
  );
}

function isTechnicalNonCopyString(rawText, isExplicitCopySurface) {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return true;
  }
  if (/@kinloom\//i.test(trimmed) || /\bcreate[A-Z][A-Za-z0-9]*Plugin\s*\(\s*\)/.test(trimmed)) {
    return false;
  }
  if (
    /^(?:\/|\.\/|\.\.\/|#|https?:\/\/|mailto:|tel:|data:|blob:|--|var\(|rgb\(|rgba\(|hsl\(|calc\(|url\(|@)/i.test(
      trimmed
    )
  ) {
    return true;
  }
  // CSS class lists or CSS selectors like "foo-bar baz-qux" or ".foo > .bar"
  if (
    !isExplicitCopySurface &&
    /^[.#]?[a-z0-9_-]+(?:\s+[.#>+~]?[a-z0-9_-]+)+$/i.test(trimmed) &&
    /[._>-]/.test(trimmed) &&
    !/[A-Z][a-z]+/.test(trimmed)
  ) {
    return true;
  }
  if (!isExplicitCopySurface) {
    // Outside JSX text and explicit copy attributes/keys, ignore single-token identifiers
    if (!/\s/.test(trimmed)) {
      return true;
    }
    // Ignore SQL-like or CSS shorthand values
    if (/^\d+(?:px|rem|em|%|vh|vw)\b/i.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function checkTextAgainstRules(text, relFile, baseLine, ignoredLines, violations) {
  const textLines = text.split(/\r?\n/);
  for (let offsetIdx = 0; offsetIdx < textLines.length; offsetIdx += 1) {
    const lineNo = baseLine + offsetIdx;
    if (ignoredLines.has(lineNo)) {
      continue;
    }
    const segment = textLines[offsetIdx].replace(/https?:\/\/\S+/gi, (url) => ' '.repeat(url.length));
    for (const ruleDef of UI_PROSE_RULES) {
      ruleDef.pattern.lastIndex = 0;
      let match;
      while ((match = ruleDef.pattern.exec(segment)) !== null) {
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
}

export function lintUiSourceProse(sourceText, relFile = '<input>.tsx') {
  const parsed = parseSync(relFile, sourceText);
  const lineStarts = buildLineStarts(sourceText);
  const ignoredLines = collectJsIgnoredLines(sourceText);
  const violations = [];

  function recordText(text, startOffset, isExplicitCopySurface) {
    if (isTechnicalNonCopyString(text, isExplicitCopySurface)) {
      return;
    }
    const lineNo = offsetToLine(lineStarts, typeof startOffset === 'number' ? startOffset : 0);
    checkTextAgainstRules(text, relFile, lineNo, ignoredLines, violations);
  }

  function walk(node, isExplicitCopySurface) {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, isExplicitCopySurface);
      }
      return;
    }

    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'ImportExpression':
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
      case 'TSEnumDeclaration':
      case 'TSLiteralType':
      case 'TSTypeAnnotation':
      case 'TSTypeParameterInstantiation':
      case 'TSTypeParameterDeclaration':
        return;

      case 'ExportNamedDeclaration':
        if (node.declaration) {
          walk(node.declaration, false);
        }
        return;

      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
        walk(node.expression, isExplicitCopySurface);
        return;

      case 'JSXText':
        recordText(node.value, node.start, true);
        return;

      case 'JSXAttribute': {
        const attrName = getJsxAttributeName(node);
        if (attrName && COPY_JSX_ATTRIBUTES.has(attrName) && node.value) {
          walk(node.value, true);
        }
        return;
      }

      case 'JSXExpressionContainer':
        walk(node.expression, isExplicitCopySurface);
        return;

      case 'Property': {
        const keyName = getPropertyKeyName(node);
        if (keyName && NON_COPY_PROP_KEYS.has(keyName)) {
          return;
        }
        const nextExplicit = isExplicitCopySurface || (keyName !== null && COPY_OBJECT_KEYS.has(keyName));
        walk(node.value, nextExplicit);
        return;
      }

      case 'MemberExpression':
        walk(node.object, false);
        if (node.computed) {
          // Do not lint bracketed property keys like styles['quick-btn'] or obj['has_primary_source']
          return;
        }
        return;

      case 'BinaryExpression':
        // Skip direct string equality checks like `status === 'quick'`
        if (
          node.operator === '===' ||
          node.operator === '!==' ||
          node.operator === '==' ||
          node.operator === '!='
        ) {
          if (node.left?.type !== 'Literal') {
            walk(node.left, false);
          }
          if (node.right?.type !== 'Literal') {
            walk(node.right, false);
          }
          return;
        }
        break;

      case 'SwitchCase':
        // Skip case test labels; only walk consequent statements
        walk(node.consequent, false);
        return;

      case 'CallExpression': {
        const calleeName = getCalleeName(node.callee);
        if ((calleeName && NON_COPY_CALLEES.has(calleeName)) || isConsoleCall(node.callee)) {
          return;
        }
        walk(node.callee, false);
        walk(node.arguments, isExplicitCopySurface);
        return;
      }

      case 'NewExpression': {
        const calleeName = getCalleeName(node.callee);
        if (calleeName === 'RegExp') {
          return;
        }
        walk(node.arguments, false);
        return;
      }

      case 'Literal':
        if (typeof node.value === 'string') {
          recordText(node.value, node.start, isExplicitCopySurface);
        }
        return;

      case 'TemplateLiteral':
        for (const quasi of node.quasis ?? []) {
          const rawVal = quasi.value?.cooked ?? quasi.value?.raw ?? '';
          recordText(rawVal, quasi.start, isExplicitCopySurface);
        }
        for (const expr of node.expressions ?? []) {
          walk(expr, isExplicitCopySurface);
        }
        return;

      default:
        break;
    }

    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'type' ||
        key === 'start' ||
        key === 'end' ||
        key === 'loc' ||
        key === 'typeAnnotation' ||
        key === 'typeParameters' ||
        key === 'returnType'
      ) {
        continue;
      }
      if (value && typeof value === 'object') {
        walk(value, isExplicitCopySurface);
      }
    }
  }

  walk(parsed.program, false);
  return violations;
}

const NON_BLOCKING_PROSE_RULES = new Set(['kinloom/sentence-length']);

export function runProseCheck({ rootDir = DEFAULT_ROOT, files } = {}) {
  const checkedFiles = files ?? [...collectActiveDocFiles(rootDir), ...collectActiveUiFiles(rootDir)];
  const allFindings = [];

  for (const relFile of checkedFiles) {
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      allFindings.push({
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
    const normalized = normalizePosix(relFile);
    if (/\.(ts|tsx)$/.test(normalized)) {
      allFindings.push(...lintUiSourceProse(content, normalized));
    } else {
      allFindings.push(...lintMarkdownProse(content, normalized));
    }
  }

  const violations = [];
  const advisories = [];
  let errorCount = 0;
  let warningCount = 0;
  for (const v of allFindings) {
    if (NON_BLOCKING_PROSE_RULES.has(v.rule)) {
      advisories.push(v);
      continue;
    }
    violations.push(v);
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
    advisories,
    counts: {
      error: errorCount,
      warning: warningCount,
      advisory: advisories.length,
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
    const advisorySuffix =
      result.counts.advisory > 0 ? `, ${result.counts.advisory} advisory sentence-length note(s)` : '';
    console.log(
      `Prose check PASSED (${result.checkedFiles.length} files, 0 prose violations${advisorySuffix}).`
    );
  }

  if (!result.ok && !reportOnly) {
    process.exit(1);
  }
}
