#!/usr/bin/env node
/**
 * Contract linter for the Kinloom End-User Documentation Guide (`apps/docs/content/docs/**\/*.mdx`).
 * Enforces frontmatter schema, title budget and jargon bans, lead length, 0/1 screenshot cap +
 * image existence/dimensions/size, verb-anchored procedure H2 + step count, callout/JSX allowlist,
 * internal link resolution, prose rules, and privacy leak gates.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { remark } from 'remark';
import remarkMdx from 'remark-mdx';
import { ALLOWED_DOC_EMAIL_DOMAINS } from './check-docs.mjs';
import { lintMarkdownProse, maskInlineCode, UI_ONLY_PROSE_RULES } from './check-prose.mjs';
import { GENERIC_HEADINGS, USER_GUIDE_SHARED_PROSE_RULES } from './prose-rules.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED_AUDIENCES = new Set(['Everyone', 'Signed-in members', 'Editors', 'Administrators']);

export const BANNED_TITLE_JARGON = [
  'Lightbox',
  'GEDCOM',
  'EPUB',
  'MCP',
  'WebMCP',
  'Observability',
  'Open Finance',
  'Steward',
  'Recent Changes',
  'Era view',
];

const BANNED_TITLE_JARGON_RE = new RegExp(
  `\\b(${BANNED_TITLE_JARGON.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'i'
);

const BANNED_PROCEDURE_HEADINGS = new Set([...GENERIC_HEADINGS, 'steps', 'instructions']);

export const IMPERATIVE_PROCEDURE_VERBS = new Set([
  'add',
  'adjust',
  'approve',
  'assign',
  'attach',
  'browse',
  'build',
  'change',
  'check',
  'choose',
  'claim',
  'clear',
  'compare',
  'configure',
  'confirm',
  'connect',
  'copy',
  'create',
  'customize',
  'delete',
  'download',
  'edit',
  'enable',
  'enter',
  'estimate',
  'explore',
  'export',
  'filter',
  'find',
  'follow',
  'generate',
  'hide',
  'import',
  'inspect',
  'install',
  'invite',
  'link',
  'manage',
  'mark',
  'match',
  'merge',
  'move',
  'open',
  'order',
  'outline',
  'pause',
  'pick',
  'play',
  'preview',
  'print',
  'publish',
  'quote',
  'read',
  'record',
  'remove',
  'rename',
  'reply',
  'request',
  'reset',
  'resolve',
  'restore',
  'review',
  'revert',
  'revoke',
  'run',
  'save',
  'schedule',
  'search',
  'select',
  'send',
  'set',
  'share',
  'show',
  'sign',
  'sort',
  'start',
  'submit',
  'subscribe',
  'switch',
  'toggle',
  'trace',
  'track',
  'transcribe',
  'turn',
  'undo',
  'unsubscribe',
  'update',
  'upload',
  'use',
  'verify',
  'view',
  'write',
  'zoom',
]);

export const TRACKED_TECHNICAL_TERMS = [
  {
    term: 'GEDCOM',
    pattern: /\bGEDCOM\b/i,
    glossPattern:
      /\b(?:family[- ]tree\s+(?:exchange|file|transfer)\s+format|standard\s+family[- ]tree\s+format|genealogy\s+(?:exchange|file|transfer)\s+format)\b/i,
    hint: "for example, 'standard family-tree exchange format'",
  },
  {
    term: 'EPUB',
    pattern: /\bEPUB\b/i,
    glossPattern: /\b(?:e-?book|e-?reader)\b/i,
    hint: "for example, 'e-reader file format' or 'e-book format'",
  },
  {
    term: 'JSON',
    pattern: /\bJSON\b/i,
    glossPattern:
      /\b(?:setup\s+text|configuration\s+text|structured\s+text|plain[- ]text\s+(?:data|format|record|snapshot)|raw\s+record\s+data)\b/i,
    hint: "for example, 'setup text' or 'plain-text data format'",
  },
  {
    term: 'CLI',
    pattern: /\bCLI\b/,
    glossPattern: /\b(?:command[- ]line(?:\s+(?:tool|interface|app))?|terminal\s+(?:tool|app))\b/i,
    hint: "for example, 'command-line tool'",
  },
  {
    term: 'SVG',
    pattern: /\bSVG\b/,
    glossPattern: /\b(?:scalable\s+vector|vector\s+(?:files?|graphics?|prints?|formats?))\b/i,
    hint: "for example, 'scalable vector file'",
  },
  {
    term: 'Diff',
    pattern: /\bDiff\b/i,
    glossPattern:
      /\b(?:before-and-after|field\s+differences|side-by-side\s+(?:changes|comparison)|exact\s+changes)\b/i,
    hint: "for example, 'before-and-after changes' or 'field differences'",
  },
  {
    term: 'Rebase',
    pattern: /\bRebase\b/i,
    glossPattern:
      /\b(?:keeps?\s+your\s+edits\s+on\s+top|applies?\s+your\s+edits\s+on\s+top|combines?\s+your\s+edits\s+with\s+the\s+newer|re-?applies?\s+your\s+changes)\b/i,
    hint: "for example, 'keeps your edits on top of the newer version'",
  },
  {
    term: 'Ahnentafel',
    pattern: /\bAhnentafel\b/i,
    glossPattern:
      /\b(?:circular\s+ancestor|generation\s+rings?|numbered\s+ancestor|ancestor\s+(?:ring|chart|numbering))\b/i,
    hint: "for example, 'circular ancestor chart' or 'generation rings'",
  },
  {
    term: 'ISO-2',
    pattern: /\bISO-2\b/i,
    glossPattern: /\b(?:2-letter|two-letter)\s+country\s+code\b/i,
    hint: "for example, '2-letter country code'",
  },
  {
    term: 'POD',
    pattern: /\bPOD\b/,
    glossPattern: /\bprint-on-demand\b/i,
    hint: "for example, 'print-on-demand'",
  },
  {
    term: 'Sandbox',
    pattern: /\bSandbox\b/i,
    glossPattern: /\b(?:test\s+mode|dry\s+run|non-?paid\s+test)\b/i,
    hint: "for example, 'test mode'",
  },
  {
    term: 'UTC',
    pattern: /\bUTC\b/,
    glossPattern: /\b(?:Coordinated\s+Universal\s+Time|universal\s+time)\b/i,
    hint: "for example, 'Coordinated Universal Time'",
  },
  {
    term: 'DPI',
    pattern: /\bDPI\b/,
    glossPattern: /\b(?:dots\s+per\s+inch|print\s+resolution|scan\s+resolution)\b/i,
    hint: "for example, 'dots per inch'",
  },
  {
    term: 'IANA',
    pattern: /\bIANA\b/,
    glossPattern:
      /\b(?:(?:standard\s+)?region\s+time\s*zone|time[- ]?zone\s+(?:name|format|code)|region\/city\s+time\s*zone)\b/i,
    hint: "for example, 'region timezone name'",
  },
  {
    term: 'HMAC',
    pattern: /\bHMAC\b/,
    glossPattern:
      /\b(?:tamper[- ]proof\s+(?:signing\s+)?(?:key|signature|code)|link[- ]signing\s+(?:key|secret)|signed\s+link\s+(?:key|secret)|cryptographic\s+(?:signature|key))\b/i,
    hint: "for example, 'tamper-proof signing key'",
  },
  {
    term: 'webhook',
    pattern: /\bwebhooks?\b/i,
    glossPattern:
      /\b(?:automated\s+(?:delivery\s+)?(?:notice|notification|callback|alert)|event\s+(?:notice|notification|callback)|status\s+(?:callback|notification))\b/i,
    hint: "for example, 'automated delivery notification'",
  },
  {
    term: 'API key',
    pattern: /\bAPI\s+keys?\b/i,
    glossPattern:
      /\b(?:service\s+(?:access\s+)?(?:credential|password|key)|access\s+credential|private\s+service\s+key)\b/i,
    hint: "for example, 'service access credential'",
  },
  {
    term: 'Observability',
    pattern: /\bObservability\b/i,
    glossPattern:
      /\b(?:(?:server|hosting|system)\s+health\s+and\s+logs?|health\s+monitoring|system\s+monitoring|diagnostics\s+and\s+logs?)\b/i,
    hint: "for example, 'server health and logs'",
  },
  {
    term: 'MCP',
    pattern: /\bMCP\b/,
    glossPattern:
      /\b(?:AI\s+(?:assistant\s+)?(?:connection|bridge|protocol|connector)|assistant\s+connection\s+(?:protocol|bridge))\b/i,
    hint: "for example, 'AI assistant connection protocol'",
  },
  {
    term: 'WebMCP',
    pattern: /\bWebMCP\b/i,
    glossPattern:
      /\b(?:in-browser\s+AI\s+(?:tools?|bridge|protocol)|browser\s+AI\s+(?:tools?|bridge|connection))\b/i,
    hint: "for example, 'in-browser AI tools'",
  },
  {
    term: 'TIFF',
    pattern: /\bTIFF\b/,
    glossPattern: /\b(?:uncompressed\s+(?:archival\s+)?(?:image|scan)s?|archival\s+scan\s+format)\b/i,
    hint: "for example, 'uncompressed archival image'",
  },
  {
    term: 'GPS',
    pattern: /\bGPS\b/,
    glossPattern: /\b(?:location\s+(?:coordinates?|tags?|data|metadata)|map\s+coordinates?)\b/i,
    hint: "for example, 'location coordinates'",
  },
  {
    term: 'WebP',
    pattern: /\bWebP\b/i,
    glossPattern: /\b(?:modern\s+web\s+images?|web\s+image\s+format|compressed\s+web\s+images?)\b/i,
    hint: "for example, 'modern web image'",
  },
  {
    term: 'WebM',
    pattern: /\bWebM\b/i,
    glossPattern: /\b(?:web\s+video(?:\s+format)?|browser\s+video(?:\s+format)?)\b/i,
    hint: "for example, 'web video'",
  },
  {
    term: 'OGG',
    pattern: /\bOGG\b/,
    glossPattern: /\b(?:open[- ]source\s+audio|open\s+audio(?:\s+format)?)\b/i,
    hint: "for example, 'open audio'",
  },
  {
    term: 'WAV',
    pattern: /\bWAV\b/,
    glossPattern: /\b(?:uncompressed\s+audio(?:\s+format)?|lossless\s+audio)\b/i,
    hint: "for example, 'uncompressed audio'",
  },
];

const ALLOWED_JSX_COMPONENTS = new Set(['Callout', 'OptionalFeature']);

const ALLOWED_STATIC_ROUTES = new Set([
  '/demo',
  '/demo/',
  '/kinloom-family-guide.pdf',
  '/kinloom-admin-guide.pdf',
]);

const TITLE_CASE_ALLOWLIST = new Set([
  'Kinloom',
  'AI',
  'Family',
  'Tree',
  'Person',
  'Profile',
  'Place',
  'Places',
  'People',
  'Time',
  'Map',
  'Migration',
  'Archival',
  'Wall',
  'Print',
  'Kinship',
  'Finder',
  'Source',
  'Reader',
  'Notes',
  'Discussion',
  'Mode',
  'Research',
  'Queue',
  'Revision',
  'History',
  'Batches',
  'Editor',
  'Editors',
  "Editor's",
  'Book',
  'Stories',
  'Recipe',
  'Box',
  'Weekly',
  'Updates',
  'Access',
  'Tokens',
  'Site',
  'Administration',
  'Living',
  'Privacy',
  'Rule',
  'Abraham',
  'Lincoln',
  'PDF',
  'PDFs',
]);

const USER_GUIDE_STRICT_PROSE_RULES = [
  ...USER_GUIDE_SHARED_PROSE_RULES,
  {
    rule: 'user-guide/cli-or-package-jargon',
    pattern: /\b(?:npx\s+kinloom|kinloom\s+(?:build|dev|init|sync|deploy|migrate)|@kinloom\/[a-z0-9-]+)\b/gi,
    message: (m) => `Avoid developer CLI/package reference '${m[0]}' in end-user guide pages.`,
  },
  {
    rule: 'user-guide/private-leak',
    pattern: new RegExp(
      `([a-z0-9._%+-]+@${['gmail', 'com'].join('\\.')}|${['ancestry', 'export'].join('-')})`,
      'gi'
    ),
    message: (m) => `Potential private data leak matched '${m[0]}'.`,
  },
];

const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;

const mdxParser = remark().use(remarkMdx);

function normalizePosix(relPath) {
  return relPath.replaceAll(path.sep, '/');
}

export function collectUserGuideFiles(rootDir = DEFAULT_ROOT) {
  const docsRoot = path.join(rootDir, 'apps', 'docs', 'content', 'docs');
  if (!fs.existsSync(docsRoot)) {
    return [];
  }
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && entry.name.endsWith('.mdx')) {
        files.push(normalizePosix(path.relative(rootDir, abs)));
      }
    }
  }
  walk(docsRoot);
  return files.toSorted();
}

export function toGuideRouteFromRelPath(relFile) {
  const prefix = 'apps/docs/content/docs/';
  const trimmed = relFile.startsWith(prefix) ? relFile.slice(prefix.length) : relFile;
  const noExt = trimmed.replace(/\.mdx$/i, '');
  if (noExt === 'index') {
    return '/';
  }
  if (noExt.endsWith('/index')) {
    return `/${noExt.slice(0, -'/index'.length)}`;
  }
  return `/${noExt}`;
}

const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const DISABLE_PROSE_RE = /(?:<!--|\/\*)\s*(?:vale\s+off|check-prose-disable)\s*(?:-->|\*\/)/i;
const ENABLE_PROSE_RE = /(?:<!--|\/\*)\s*(?:vale\s+on|check-prose-enable)\s*(?:-->|\*\/)/i;

function extractNodeText(node) {
  if (!node || typeof node !== 'object') {
    return '';
  }
  if (typeof node.value === 'string') {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    return node.children.map(extractNodeText).join('');
  }
  return '';
}

function extractProseText(node) {
  if (!node || typeof node !== 'object') {
    return '';
  }
  if (node.type === 'image' || node.type === 'inlineCode' || node.type === 'code') {
    return '';
  }
  if (
    (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
    node.name === 'OptionalFeature'
  ) {
    return '';
  }
  if (typeof node.value === 'string') {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    return node.children.map(extractProseText).join('');
  }
  return '';
}

export const MIN_FKGL_WORDS = 50;

function extractSentenceProseText(node, { excludeStrong = false } = {}) {
  if (!node || typeof node !== 'object') {
    return '';
  }
  if (excludeStrong && node.type === 'strong') {
    return '';
  }
  if (node.type === 'inlineCode') {
    return 'Code';
  }
  if (node.type === 'image' || node.type === 'code') {
    return '';
  }
  if (
    (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
    node.name === 'OptionalFeature'
  ) {
    return '';
  }
  if (typeof node.value === 'string') {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    const separator =
      node.type === 'listItem' ||
      node.type === 'list' ||
      node.type === 'blockquote' ||
      node.type === 'mdxJsxFlowElement'
        ? ' '
        : '';
    return node.children
      .map((child) => extractSentenceProseText(child, { excludeStrong }))
      .filter(Boolean)
      .join(separator);
  }
  return '';
}

function isTableParagraph(node, bodyLines) {
  if (!node?.position) {
    return false;
  }
  const start = Math.max(0, (node.position.start?.line ?? 1) - 1);
  const end = Math.min(bodyLines.length - 1, (node.position.end?.line ?? 1) - 1);
  const lines = [];
  for (let i = start; i <= end; i += 1) {
    const trimmed = bodyLines[i].trim();
    if (trimmed.length > 0) {
      lines.push(trimmed);
    }
  }
  return lines.length >= 2 && lines[0].startsWith('|') && TABLE_SEPARATOR_RE.test(lines[1]);
}

function collectDisabledBodyLines(bodyLines) {
  const disabled = new Set();
  let inDisabled = false;
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const line = bodyLines[idx];
    const lineNo = idx + 1;
    if (DISABLE_PROSE_RE.test(line)) {
      inDisabled = true;
      disabled.add(lineNo);
      continue;
    }
    if (ENABLE_PROSE_RE.test(line)) {
      inDisabled = false;
      disabled.add(lineNo);
      continue;
    }
    if (inDisabled) {
      disabled.add(lineNo);
    }
  }
  return disabled;
}

function extractWords(text) {
  const cleaned = text
    .replace(/`[^`]*`/g, 'Code')
    .replace(/https?:\/\/\S+/g, 'link')
    .trim();
  if (!cleaned) {
    return [];
  }
  return cleaned.split(/\s+/).filter((token) => /[A-Za-z0-9]/.test(token));
}

function countWords(text) {
  return extractWords(text).length;
}

/**
 * Deterministic zero-dependency English syllable heuristic for readability scoring.
 */
export function countSyllables(rawWord) {
  const word = String(rawWord ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!word) {
    return 1;
  }
  if (word.length <= 3) {
    return 1;
  }
  const trimmed = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const vowelGroups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, vowelGroups ? vowelGroups.length : 1);
}

/**
 * Computes Flesch-Kincaid Grade Level over non-table prose blocks using the same
 * sentence splitting and word tokenization as the guide prose linter.
 */
export function computeFleschKincaidGradeLevel(proseBlocks) {
  let totalWords = 0;
  let totalSentences = 0;
  let totalSyllables = 0;

  for (const block of proseBlocks) {
    for (const sentence of splitSentences(block)) {
      const words = extractWords(sentence);
      if (words.length === 0) {
        continue;
      }
      totalSentences += 1;
      totalWords += words.length;
      for (const word of words) {
        totalSyllables += countSyllables(word);
      }
    }
  }

  if (totalSentences === 0 || totalWords === 0) {
    return {
      totalWords: 0,
      totalSentences: 0,
      totalSyllables: 0,
      wordsPerSentence: 0,
      syllablesPerWord: 0,
      gradeLevel: 0,
    };
  }

  const wordsPerSentence = totalWords / totalSentences;
  const syllablesPerWord = totalSyllables / totalWords;
  const gradeLevel = 0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59;

  return {
    totalWords,
    totalSentences,
    totalSyllables,
    wordsPerSentence,
    syllablesPerWord,
    gradeLevel,
  };
}

function splitSentences(text) {
  const normalized = text
    .replace(/\be\.g\./gi, 'eg')
    .replace(/\bi\.e\./gi, 'ie')
    .replace(/\bv\d+(?:\.\d+)*/gi, 'version')
    .replace(/\b3\.0\b/g, '30')
    .replace(/\b7\.0\b/g, '70')
    .replace(/\.ics\b/gi, 'ics')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) {
    return [];
  }
  return normalized
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'([])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isSentenceCaseTitle(title) {
  if (!title || title[0] !== title[0].toUpperCase()) {
    return false;
  }
  const words = title.split(/\s+/).filter(Boolean);
  let unexpectedCaps = 0;
  for (let i = 1; i < words.length; i += 1) {
    const clean = words[i].replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '');
    if (!clean) {
      continue;
    }
    if (/^[A-Z][a-z]/.test(clean) && !TITLE_CASE_ALLOWLIST.has(clean)) {
      unexpectedCaps += 1;
    }
  }
  return unexpectedCaps === 0;
}

/**
 * Reads PNG or WebP pixel dimensions from raw file headers with zero external dependencies.
 */
export function readImageDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const byteLength = buf.byteLength;

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16 and 20
  if (
    byteLength >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return {
      format: 'png',
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
      byteLength,
    };
  }

  // WebP RIFF....WEBP
  if (byteLength >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunkType = buf.toString('ascii', 12, 16);
    if (chunkType === 'VP8X' && byteLength >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { format: 'webp', width, height, byteLength };
    }
    if (chunkType === 'VP8 ' && byteLength >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return { format: 'webp', width, height, byteLength };
    }
    if (chunkType === 'VP8L' && byteLength >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { format: 'webp', width, height, byteLength };
    }
  }

  return null;
}

function getJsxAttributeValue(node, attrName) {
  for (const attr of node.attributes ?? []) {
    if (attr.type === 'mdxJsxAttribute' && attr.name === attrName) {
      if (typeof attr.value === 'string') {
        return attr.value;
      }
      return attr.value ?? true;
    }
  }
  return undefined;
}

function walkAst(node, visitor, ancestors = []) {
  if (!node || typeof node !== 'object') {
    return;
  }
  visitor(node, ancestors);
  if (Array.isArray(node.children)) {
    const nextAncestors = [...ancestors, node];
    for (const child of node.children) {
      walkAst(child, visitor, nextAncestors);
    }
  }
}

export function lintUserGuidePage({
  relFile,
  rawSource,
  rootDir = DEFAULT_ROOT,
  knownRoutes = new Set(),
  extraBlocklistTerms = [],
}) {
  const issues = [];
  const add = (severity, rule, line, message) => {
    issues.push({ severity, rule, file: relFile, line: line || 1, message });
  };

  let parsed;
  try {
    parsed = matter(rawSource);
  } catch (err) {
    add('error', 'user-guide/frontmatter-parse', 1, `Invalid YAML frontmatter: ${err.message}`);
    return issues;
  }

  const fm = parsed.data ?? {};
  const body = parsed.content ?? '';
  const bodyLineOffset = Math.max(0, rawSource.split(/\r?\n/).length - body.split(/\r?\n/).length);

  // 1. Frontmatter contract
  const requiredKeys = ['title', 'description', 'part', 'audience', 'optionalFeature', 'route', 'screenshot'];
  for (const key of requiredKeys) {
    if (!(key in fm)) {
      add('error', 'user-guide/frontmatter-required', 1, `Missing required frontmatter key '${key}'.`);
    }
  }

  const title = typeof fm.title === 'string' ? fm.title.trim() : '';
  if (!title) {
    add('error', 'user-guide/title-empty', 1, 'Frontmatter `title` must be a non-empty string.');
  } else {
    if (title.length > 60) {
      add(
        'error',
        'user-guide/title-length',
        1,
        `Frontmatter title '${title}' is ${title.length} chars (max 60).`
      );
    }
    if (!isSentenceCaseTitle(title)) {
      add(
        'error',
        'user-guide/title-sentence-case',
        1,
        `Frontmatter title '${title}' must use sentence case.`
      );
    }
    const jargonMatch = BANNED_TITLE_JARGON_RE.exec(title);
    if (jargonMatch) {
      add(
        'error',
        'user-guide/title-banned-jargon',
        1,
        `Title '${title}' contains banned jargon '${jargonMatch[0]}'.`
      );
    }
  }

  const part = fm.part;
  if (!Number.isInteger(part) || part < 1 || part > 5) {
    add(
      'error',
      'user-guide/part-range',
      1,
      `Frontmatter 'part' must be an integer 1..5 (got ${String(part)}).`
    );
  }

  const description = typeof fm.description === 'string' ? fm.description.trim() : '';
  if (!description) {
    add('error', 'user-guide/description-empty', 1, 'Frontmatter `description` must be a non-empty string.');
  } else {
    if (description.length > 140) {
      add(
        'error',
        'user-guide/description-length',
        1,
        `Frontmatter description is ${description.length} chars (max 140).`
      );
    }
    if (splitSentences(description).length > 1) {
      add(
        'error',
        'user-guide/description-one-sentence',
        1,
        'Frontmatter description must be a single sentence.'
      );
    }
    const descJargonMatch = BANNED_TITLE_JARGON_RE.exec(description);
    if (descJargonMatch) {
      add(
        'error',
        'user-guide/description-banned-jargon',
        1,
        `Frontmatter description contains banned jargon '${descJargonMatch[0]}'.`
      );
    }
    for (const ruleDef of USER_GUIDE_STRICT_PROSE_RULES) {
      ruleDef.pattern.lastIndex = 0;
      let match;
      while ((match = ruleDef.pattern.exec(description)) !== null) {
        add('error', ruleDef.rule, 1, `Frontmatter description: ${ruleDef.message(match)}`);
      }
    }
    for (const v of lintMarkdownProse(description, relFile)) {
      add(v.severity === 'error' ? 'error' : 'warning', v.rule, 1, `Frontmatter description: ${v.message}`);
    }
    if (typeof part === 'number' && part <= 4) {
      for (const ruleDef of UI_ONLY_PROSE_RULES) {
        ruleDef.pattern.lastIndex = 0;
        let match;
        while ((match = ruleDef.pattern.exec(description)) !== null) {
          add('error', ruleDef.rule, 1, `Frontmatter description: ${ruleDef.formatMessage(match)}`);
        }
      }
    }
    for (const termDef of TRACKED_TECHNICAL_TERMS) {
      if (termDef.pattern.test(description) && !termDef.glossPattern.test(description)) {
        add(
          'error',
          'user-guide/unglossed-term',
          1,
          `Frontmatter description: Technical term '${termDef.term}' must be glossed in plain language or replaced with plain words (${termDef.hint}).`
        );
      }
    }
  }

  if (typeof fm.audience !== 'string' || !ALLOWED_AUDIENCES.has(fm.audience)) {
    add(
      'error',
      'user-guide/audience-enum',
      1,
      `Frontmatter 'audience' must be one of: ${[...ALLOWED_AUDIENCES].join(', ')}.`
    );
  }

  if (typeof fm.optionalFeature !== 'boolean') {
    add('error', 'user-guide/optional-feature-type', 1, "Frontmatter 'optionalFeature' must be boolean.");
  }

  if (fm.route !== null && (typeof fm.route !== 'string' || !fm.route.startsWith('/'))) {
    add('error', 'user-guide/route-type', 1, "Frontmatter 'route' must be a canonical '/' path or null.");
  }

  if (fm.screenshot !== null && (typeof fm.screenshot !== 'string' || fm.screenshot.trim().length === 0)) {
    add(
      'error',
      'user-guide/screenshot-type',
      1,
      "Frontmatter 'screenshot' must be a filename string or null."
    );
  }

  // Parse MDX AST
  let ast;
  try {
    ast = mdxParser.parse(body);
  } catch (err) {
    add('error', 'user-guide/mdx-parse', bodyLineOffset + 1, `MDX parse error: ${err.message}`);
    return issues;
  }

  const topLevel = ast.children ?? [];
  const bodyLines = body.split(/\r?\n/);
  const disabledBodyLines = collectDisabledBodyLines(bodyLines);

  // 2. H1 must match frontmatter.title
  const h1Nodes = topLevel.filter((n) => n.type === 'heading' && n.depth === 1);
  if (h1Nodes.length !== 1) {
    add(
      'error',
      'user-guide/h1-count',
      bodyLineOffset + 1,
      `Expected exactly 1 H1 heading matching frontmatter.title (found ${h1Nodes.length}).`
    );
  } else {
    const h1Text = extractNodeText(h1Nodes[0]).trim();
    if (title && h1Text !== title) {
      add(
        'error',
        'user-guide/h1-matches-title',
        bodyLineOffset + (h1Nodes[0].position?.start?.line ?? 1),
        `H1 '${h1Text}' does not match frontmatter title '${title}'.`
      );
    }
  }

  // 3. Lead paragraph <= 35 words + OptionalFeature note
  const h1Index = topLevel.findIndex((n) => n.type === 'heading' && n.depth === 1);
  const afterH1 = h1Index === -1 ? topLevel : topLevel.slice(h1Index + 1);
  const firstParagraph = afterH1.find((n) => n.type === 'paragraph');
  if (!firstParagraph) {
    add('error', 'user-guide/lead-missing', bodyLineOffset + 1, 'Missing lead paragraph directly after H1.');
  } else {
    const leadText = extractNodeText(firstParagraph).trim();
    const leadWords = countWords(leadText);
    const leadLine = bodyLineOffset + (firstParagraph.position?.start?.line ?? 1);
    if (leadWords > 35) {
      add('error', 'user-guide/lead-word-limit', leadLine, `Lead paragraph has ${leadWords} words (max 35).`);
    }
    const leadSentences = splitSentences(leadText);
    if (leadSentences.length > 2) {
      add(
        'error',
        'user-guide/lead-sentence-limit',
        leadLine,
        `Lead paragraph has ${leadSentences.length} sentences (max 2).`
      );
    }
  }

  // Walk AST for images, JSX components, callouts, links
  const images = [];
  let tipCallouts = 0;
  let noteCallouts = 0;
  let optionalFeatureCount = 0;
  const links = [];

  walkAst(ast, (node, ancestors) => {
    const nodeLine = bodyLineOffset + (node.position?.start?.line ?? 1);

    if (node.type === 'image') {
      images.push({ url: node.url ?? '', alt: (node.alt ?? '').trim(), line: nodeLine });
    }

    if (node.type === 'link') {
      links.push({ url: node.url ?? '', text: extractNodeText(node).trim(), line: nodeLine });
    }

    if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      const name = node.name ?? '';
      if (!ALLOWED_JSX_COMPONENTS.has(name)) {
        add(
          'error',
          'user-guide/jsx-allowlist',
          nodeLine,
          `Disallowed JSX element '<${name || 'Fragment'}>'; only <Callout> and <OptionalFeature /> are allowed.`
        );
        return;
      }

      if (name === 'OptionalFeature') {
        optionalFeatureCount += 1;
      }

      if (name === 'Callout') {
        const insideCalloutOrList = ancestors.some(
          (a) =>
            (a.type === 'mdxJsxFlowElement' && a.name === 'Callout') ||
            a.type === 'list' ||
            a.type === 'listItem'
        );
        if (insideCalloutOrList) {
          add(
            'error',
            'user-guide/callout-nesting',
            nodeLine,
            '<Callout> must not be nested inside another callout or list item.'
          );
        }

        const calloutType = getJsxAttributeValue(node, 'type');
        if (calloutType === 'tip') {
          tipCallouts += 1;
        } else if (calloutType === 'note') {
          noteCallouts += 1;
        } else {
          add(
            'error',
            'user-guide/callout-type',
            nodeLine,
            `<Callout> requires type="tip" or type="note" (got ${JSON.stringify(calloutType)}).`
          );
        }

        const calloutText = extractSentenceProseText(node).trim();
        const calloutSentences = splitSentences(calloutText);
        if (calloutSentences.length > 2) {
          add(
            'error',
            'user-guide/callout-length',
            nodeLine,
            `<Callout type="${calloutType}"> has ${calloutSentences.length} sentences (max 2).`
          );
        }
      }
    }
  });

  // 3b. Sentence length checks and page-level FKGL readability across non-table MDX prose surfaces
  const relatedTasksRanges = [];
  for (let i = 0; i < topLevel.length; i += 1) {
    const node = topLevel[i];
    if (
      node.type === 'heading' &&
      node.depth === 2 &&
      extractNodeText(node).trim().toLowerCase() === 'related tasks'
    ) {
      const startLine = node.position?.start?.line ?? 1;
      let endLine = Infinity;
      for (let j = i + 1; j < topLevel.length; j += 1) {
        if (topLevel[j].type === 'heading' && topLevel[j].depth <= 2) {
          endLine = (topLevel[j].position?.start?.line ?? Infinity) - 1;
          break;
        }
      }
      relatedTasksRanges.push({ startLine, endLine });
    }
  }
  const isInsideRelatedTasks = (lineInBody) =>
    relatedTasksRanges.some((range) => lineInBody >= range.startLine && lineInBody <= range.endLine);

  const pageProseBlocks = [];

  const checkProseSentences = (proseText, line, surfaceLabel) => {
    for (const sentence of splitSentences(proseText)) {
      const words = countWords(sentence);
      const snippet = sentence.length > 70 ? `${sentence.slice(0, 70)}...` : sentence;
      if (words > 24) {
        add(
          'warning',
          'user-guide/sentence-length',
          line,
          `${surfaceLabel} has a ${words}-word sentence (recommended <= 24; target <= 20): "${snippet}"`
        );
      } else if (words >= 21) {
        add(
          'warning',
          'user-guide/sentence-length',
          line,
          `${surfaceLabel} has a ${words}-word sentence (target <= 20 words): "${snippet}"`
        );
      }
    }
  };

  walkAst(ast, (node, ancestors) => {
    const startLineInBody = node.position?.start?.line ?? 1;
    if (disabledBodyLines.has(startLineInBody)) {
      return;
    }
    const nodeLine = bodyLineOffset + startLineInBody;

    if (
      node.type === 'mdxJsxFlowElement' &&
      node.name === 'Callout' &&
      !(node.children ?? []).some((c) => c.type === 'paragraph')
    ) {
      const proseText = extractSentenceProseText(node).trim();
      if (proseText) {
        checkProseSentences(proseText, nodeLine, 'Callout');
        if (!isInsideRelatedTasks(startLineInBody)) {
          const fkglText = extractSentenceProseText(node, { excludeStrong: true }).trim();
          if (fkglText) {
            pageProseBlocks.push(fkglText);
          }
        }
      }
      return;
    }

    if (node.type !== 'paragraph') {
      return;
    }
    if (ancestors.some((a) => a.type === 'table' || a.type === 'heading' || a.type === 'code')) {
      return;
    }
    if (isTableParagraph(node, bodyLines)) {
      return;
    }
    if (node.children?.length === 1 && node.children[0].type === 'image') {
      return;
    }

    let surfaceLabel = 'Paragraph';
    if (node === firstParagraph) {
      surfaceLabel = 'Lead paragraph';
    } else if (ancestors.some((a) => a.type === 'mdxJsxFlowElement' && a.name === 'Callout')) {
      surfaceLabel = 'Callout';
    } else {
      const listAncestor = [...ancestors].reverse().find((a) => a.type === 'list');
      if (listAncestor) {
        if (listAncestor.ordered) {
          const itemAncestor = [...ancestors].reverse().find((a) => a.type === 'listItem');
          const stepIndex = itemAncestor ? (listAncestor.children ?? []).indexOf(itemAncestor) + 1 : 0;
          surfaceLabel = stepIndex > 0 ? `Step ${stepIndex}` : 'Step';
        } else {
          surfaceLabel = 'Bullet';
        }
      }
    }

    const proseText = extractSentenceProseText(node).trim();
    if (proseText) {
      checkProseSentences(proseText, nodeLine, surfaceLabel);
      if (!isInsideRelatedTasks(startLineInBody)) {
        const fkglText = extractSentenceProseText(node, { excludeStrong: true }).trim();
        if (fkglText) {
          pageProseBlocks.push(fkglText);
        }
      }
    }
  });

  const readability = computeFleschKincaidGradeLevel(pageProseBlocks);
  if (readability.totalSentences > 0 && readability.totalWords >= MIN_FKGL_WORDS) {
    const fkglDisplay = readability.gradeLevel.toFixed(2);
    const wpsDisplay = readability.wordsPerSentence.toFixed(1);
    const spwDisplay = readability.syllablesPerWord.toFixed(2);
    if (readability.gradeLevel >= 11.0) {
      add(
        'warning',
        'user-guide/page-fkgl-max',
        bodyLineOffset + 1,
        `Page readability is FKGL ${fkglDisplay} (advisory; target < 10.0, high >= 11.0; ${wpsDisplay} words/sentence, ${spwDisplay} syllables/word). Consider shortening long sentences where clarity allows without dropping domain terms or safety caveats.`
      );
    } else if (readability.gradeLevel >= 10.0) {
      add(
        'warning',
        'user-guide/page-fkgl-target',
        bodyLineOffset + 1,
        `Page readability is FKGL ${fkglDisplay} (advisory; target < 10.0; ${wpsDisplay} words/sentence, ${spwDisplay} syllables/word).`
      );
    }
  }

  if (fm.optionalFeature === true && optionalFeatureCount !== 1) {
    add(
      'error',
      'user-guide/optional-feature-component',
      bodyLineOffset + 1,
      'Pages with optionalFeature: true must include exactly one <OptionalFeature /> component.'
    );
  }
  if (fm.optionalFeature === false && optionalFeatureCount > 0) {
    add(
      'error',
      'user-guide/optional-feature-unexpected',
      bodyLineOffset + 1,
      'Pages with optionalFeature: false must not include <OptionalFeature />.'
    );
  }

  if (tipCallouts > 1) {
    add(
      'error',
      'user-guide/callout-tip-cap',
      bodyLineOffset + 1,
      `Found ${tipCallouts} Tip callouts (max 1).`
    );
  }
  if (noteCallouts > 1) {
    add(
      'error',
      'user-guide/callout-note-cap',
      bodyLineOffset + 1,
      `Found ${noteCallouts} Note callouts (max 1).`
    );
  }

  // 4. Visual cap & image verification
  if (images.length >= 2) {
    add(
      'error',
      'user-guide/screenshot-cap',
      images[1].line,
      `Page contains ${images.length} images (max 1 screenshot per page).`
    );
  }

  if (fm.screenshot === null && images.length > 0) {
    add(
      'error',
      'user-guide/screenshot-mismatch',
      images[0].line,
      'Frontmatter `screenshot` is null, but page embeds an image.'
    );
  }

  if (typeof fm.screenshot === 'string' && fm.screenshot.trim().length > 0) {
    if (images.length === 0) {
      add(
        'error',
        'user-guide/screenshot-missing-embed',
        bodyLineOffset + 1,
        `Frontmatter specifies screenshot '${fm.screenshot}', but page does not embed it.`
      );
    } else {
      const img = images[0];
      const expectedSuffix = `/images/${fm.screenshot}`;
      if (!img.url.endsWith(expectedSuffix) && img.url !== fm.screenshot) {
        add(
          'error',
          'user-guide/screenshot-path-mismatch',
          img.line,
          `Image src '${img.url}' does not match frontmatter screenshot '${fm.screenshot}'.`
        );
      }
      if (img.alt.length < 15) {
        add(
          'error',
          'user-guide/screenshot-alt',
          img.line,
          `Screenshot alt text must be descriptive (>= 15 chars; got ${img.alt.length}).`
        );
      }

      const candidatePaths = [
        path.join(rootDir, 'apps', 'docs', 'public', 'images', fm.screenshot),
        path.join(rootDir, 'apps', 'docs', 'content', 'docs', 'images', fm.screenshot),
      ];
      const existingPath = candidatePaths.find((candidate) => fs.existsSync(candidate));
      if (!existingPath) {
        add(
          'error',
          'user-guide/screenshot-file-missing',
          img.line,
          `Referenced screenshot '${fm.screenshot}' not found in apps/docs/public/images/.`
        );
      } else {
        const dims = readImageDimensions(existingPath);
        if (!dims) {
          add(
            'error',
            'user-guide/screenshot-format',
            img.line,
            `Screenshot '${fm.screenshot}' is not a valid PNG or WebP image.`
          );
        } else {
          if (dims.width < 400 || dims.height < 200 || dims.width > 4000 || dims.height > 4000) {
            add(
              'error',
              'user-guide/screenshot-dimensions',
              img.line,
              `Screenshot '${fm.screenshot}' dimensions ${dims.width}x${dims.height} out of bounds (400x200..4000x4000).`
            );
          }
          if (dims.byteLength < 1024 || dims.byteLength > 2.5 * 1024 * 1024) {
            add(
              'error',
              'user-guide/screenshot-filesize',
              img.line,
              `Screenshot '${fm.screenshot}' size ${dims.byteLength} bytes out of bounds (1 KiB..2.5 MiB).`
            );
          }
        }
      }
    }
  }

  // 5. Procedure H2 + ordered list
  let foundProcedure = false;
  let foundRelatedTasks = false;

  for (let i = 0; i < topLevel.length; i += 1) {
    const node = topLevel[i];
    if (node.type !== 'heading' || node.depth !== 2) {
      continue;
    }
    const headingText = extractNodeText(node).trim();
    const headingLower = headingText.toLowerCase();
    const headingLine = bodyLineOffset + (node.position?.start?.line ?? 1);

    if (BANNED_PROCEDURE_HEADINGS.has(headingLower)) {
      add(
        'error',
        'user-guide/generic-h2',
        headingLine,
        `Replace generic H2 heading '${headingText}' with a specific verb-anchored heading.`
      );
    }

    if (headingLower === 'related tasks') {
      foundRelatedTasks = true;
      const nextNode = topLevel[i + 1];
      const relatedItems = nextNode?.type === 'list' ? (nextNode.children ?? []) : [];
      if (relatedItems.length < 2 || relatedItems.length > 4) {
        add(
          'warning',
          'user-guide/related-tasks-count',
          headingLine,
          `Related tasks should list 2–3 next tasks (found ${relatedItems.length}).`
        );
      }
      continue;
    }

    // Look for ordered lists within this H2 section before the next H2
    const sectionOrderedLists = [];
    for (let j = i + 1; j < topLevel.length; j += 1) {
      if (topLevel[j].type === 'heading' && topLevel[j].depth <= 2) {
        break;
      }
      if (topLevel[j].type === 'list' && topLevel[j].ordered === true) {
        sectionOrderedLists.push(topLevel[j]);
      }
    }

    if (sectionOrderedLists.length > 0) {
      foundProcedure = true;
      if (!BANNED_PROCEDURE_HEADINGS.has(headingLower)) {
        const firstWordMatch = /^([A-Za-z]+)/.exec(headingText);
        const firstWord = firstWordMatch ? firstWordMatch[1].toLowerCase() : '';
        if (!IMPERATIVE_PROCEDURE_VERBS.has(firstWord)) {
          add(
            'error',
            'user-guide/procedure-h2-imperative',
            headingLine,
            `Procedure H2 heading '${headingText}' must start with an imperative verb (got '${firstWord || headingText}').`
          );
        }
      }
      for (const sectionOrderedList of sectionOrderedLists) {
        const steps = sectionOrderedList.children ?? [];
        const listLine = bodyLineOffset + (sectionOrderedList.position?.start?.line ?? 1);
        if (steps.length > 8) {
          add(
            'error',
            'user-guide/step-count-max',
            listLine,
            `Procedure '${headingText}' has ${steps.length} steps (hard max 8; split into a second task page).`
          );
        } else if (steps.length < 4 || steps.length > 7) {
          add(
            'warning',
            'user-guide/step-count-range',
            listLine,
            `Procedure '${headingText}' has ${steps.length} steps (target 5–7; warn at <4 or >7).`
          );
        }

        for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
          const step = steps[stepIdx];
          const stepStartLineInBody =
            step.position?.start?.line ?? sectionOrderedList.position?.start?.line ?? 1;
          if (disabledBodyLines.has(stepStartLineInBody)) {
            continue;
          }
          const stepLine = bodyLineOffset + stepStartLineInBody;
          const stepText = extractSentenceProseText(step).trim();
          const stepWords = countWords(stepText);
          if (stepWords > 45) {
            add(
              'error',
              'user-guide/step-word-max',
              stepLine,
              `Procedure '${headingText}' Step ${stepIdx + 1} has ${stepWords} words (max 45; target <= 35). Split extra actions or move reference details outside the step.`
            );
          } else if (stepWords >= 36) {
            add(
              'warning',
              'user-guide/step-word-target',
              stepLine,
              `Procedure '${headingText}' Step ${stepIdx + 1} has ${stepWords} words (target <= 35; max 45).`
            );
          }
        }
      }
    }
  }

  if (!foundProcedure) {
    add(
      'error',
      'user-guide/procedure-missing',
      bodyLineOffset + 1,
      'Page must include a verb-anchored H2 procedure section with a numbered step list.'
    );
  }
  if (!foundRelatedTasks) {
    add(
      'error',
      'user-guide/related-tasks-missing',
      bodyLineOffset + 1,
      'Page must include a `## Related tasks` section.'
    );
  }

  // 6. Internal link validation
  for (const link of links) {
    const href = link.url.trim();
    if (!href || /^(?:https?:|mailto:|tel:|#)/i.test(href)) {
      continue;
    }
    const cleanPath = href.split('#')[0].split('?')[0];
    if (ALLOWED_STATIC_ROUTES.has(cleanPath)) {
      continue;
    }
    if (cleanPath.startsWith('/')) {
      const normalizedRoute = cleanPath.replace(/\/+$/, '') || '/';
      if (!knownRoutes.has(normalizedRoute)) {
        add(
          'error',
          'user-guide/broken-internal-link',
          link.line,
          `Internal link '${href}' does not match any user guide page route.`
        );
      }
    } else {
      const resolvedFile = path.resolve(path.dirname(path.join(rootDir, relFile)), cleanPath);
      if (!fs.existsSync(resolvedFile)) {
        add(
          'error',
          'user-guide/broken-relative-link',
          link.line,
          `Relative link '${href}' does not exist on disk.`
        );
      }
    }
  }

  // 7. Shared prose rules + strict user-guide prose & privacy rules
  const sharedViolations = lintMarkdownProse(body, relFile);
  for (const v of sharedViolations) {
    add(v.severity === 'error' ? 'error' : 'warning', v.rule, bodyLineOffset + v.line, v.message);
  }

  const blocklistPatterns = extraBlocklistTerms.map(
    (term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
  );

  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const line = bodyLines[idx];
    const lineNo = bodyLineOffset + idx + 1;
    const maskedLine = maskInlineCode(line).replace(/\]\([^)]*\)/g, ']()');

    for (const ruleDef of USER_GUIDE_STRICT_PROSE_RULES) {
      ruleDef.pattern.lastIndex = 0;
      let match;
      while ((match = ruleDef.pattern.exec(maskedLine)) !== null) {
        add('error', ruleDef.rule, lineNo, ruleDef.message(match));
      }
    }

    if (typeof part === 'number' && part <= 4) {
      for (const ruleDef of UI_ONLY_PROSE_RULES) {
        ruleDef.pattern.lastIndex = 0;
        let match;
        while ((match = ruleDef.pattern.exec(maskedLine)) !== null) {
          add('error', ruleDef.rule, lineNo, ruleDef.formatMessage(match));
        }
      }
    }

    for (const pat of blocklistPatterns) {
      if (pat.test(line)) {
        add(
          'error',
          'user-guide/private-blocklist',
          lineNo,
          `Matched external privacy blocklist pattern ${pat}.`
        );
      }
    }

    EMAIL_RE.lastIndex = 0;
    let emailMatch;
    while ((emailMatch = EMAIL_RE.exec(line)) !== null) {
      const domain = emailMatch[2].toLowerCase();
      if (!ALLOWED_DOC_EMAIL_DOMAINS.has(domain)) {
        add(
          'error',
          'user-guide/non-synthetic-email',
          lineNo,
          `Email '${emailMatch[0]}' uses disallowed domain '${domain}'. Use synthetic example domains only.`
        );
      }
    }
  }

  // 8. First-use plain-language gloss check for tracked technical terms (Parts 1 through 5)
  const seenTerms = new Set();
  walkAst(ast, (node) => {
    if (node.type !== 'paragraph' && !(node.type === 'heading' && node.depth >= 2)) {
      return;
    }
    const text = extractProseText(node).trim();
    if (!text) {
      return;
    }
    const baseLine = bodyLineOffset + (node.position?.start?.line ?? 1);
    const rawLines = text.split(/\r?\n/);
    const isTableBlock = rawLines.some((l) => l.trim().startsWith('|'));
    const segments = isTableBlock
      ? rawLines.map((l, i) => ({ text: l.trim(), line: baseLine + i })).filter((s) => s.text.length > 0)
      : splitSentences(text).map((s) => ({ text: s, line: baseLine }));

    for (const segment of segments) {
      for (const termDef of TRACKED_TECHNICAL_TERMS) {
        if (seenTerms.has(termDef.term)) {
          continue;
        }
        if (termDef.pattern.test(segment.text)) {
          seenTerms.add(termDef.term);
          if (!termDef.glossPattern.test(segment.text)) {
            add(
              'error',
              'user-guide/unglossed-term',
              segment.line,
              `Technical term '${termDef.term}' must be glossed in plain language on first use (${termDef.hint}).`
            );
          }
        }
      }
    }
  });

  // 9. Feed documentation parity checks (static feeds, /podcast route, and timestamped audio sharing)
  const staleStaticFeedRe =
    /\bstatic(?:\s+or\s+demo)?\s+(?:archives?|sites?|deployments?)\s+(?:have|has)\s+no\s+live\s+feeds?\b/i;
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    if (disabledBodyLines.has(idx + 1)) {
      continue;
    }
    const plainLine = bodyLines[idx].replaceAll('**', '');
    if (staleStaticFeedRe.test(plainLine)) {
      add(
        'error',
        'user-guide/stale-static-feed-claim',
        bodyLineOffset + idx + 1,
        'Avoid claiming static archives have no live feeds; static archives with `site.canonicalUrl` publish live `calendar.ics` and `podcast.xml` feeds.'
      );
    }
  }

  const normalizedRelFile = normalizePosix(relFile);
  if (normalizedRelFile.endsWith('/calendar-subscription.mdx')) {
    for (const requiredText of ['calendar.ics', 'Download Categories (.ics file)']) {
      if (!body.includes(requiredText)) {
        add(
          'error',
          'user-guide/feed-parity-missing',
          bodyLineOffset + 1,
          `Calendar guide must document '${requiredText}' for static calendar feed parity.`
        );
      }
    }
  } else if (normalizedRelFile.endsWith('/podcast-subscription.mdx')) {
    if (fm.route !== '/podcast') {
      add(
        'error',
        'user-guide/podcast-route-missing',
        1,
        "Podcast guide frontmatter `route` must be '/podcast' to match the shipped Family Podcast showcase page."
      );
    }
    for (const requiredText of ['/podcast', 'Share Podcast Page', 'podcast.xml']) {
      if (!body.includes(requiredText)) {
        add(
          'error',
          'user-guide/feed-parity-missing',
          bodyLineOffset + 1,
          `Podcast guide must document '${requiredText}' for showcase and static podcast feed parity.`
        );
      }
    }
  } else if (normalizedRelFile.endsWith('/spoken-biographies.mdx')) {
    if (!body.includes('?audio=') || !body.includes('&t=')) {
      add(
        'error',
        'user-guide/feed-parity-missing',
        bodyLineOffset + 1,
        "Spoken biographies guide must document timestamped audio sharing links ('?audio=...&t=...')."
      );
    }
  }

  return issues;
}

export function runUserGuideCheck({ rootDir = DEFAULT_ROOT, extraBlocklistTerms = [] } = {}) {
  const files = collectUserGuideFiles(rootDir);
  const knownRoutes = new Set(files.map(toGuideRouteFromRelPath));
  const issues = [];

  for (const relFile of files) {
    const absPath = path.join(rootDir, relFile);
    const rawSource = fs.readFileSync(absPath, 'utf8');
    issues.push(
      ...lintUserGuidePage({
        relFile,
        rawSource,
        rootDir,
        knownRoutes,
        extraBlocklistTerms,
      })
    );
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    ok: errors.length === 0,
    files,
    errors,
    warnings,
    issues,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  const blocklistIdx = args.indexOf('--blocklist');
  const extraBlocklistTerms = [];
  if (blocklistIdx !== -1 && args[blocklistIdx + 1]) {
    const raw = fs.readFileSync(args[blocklistIdx + 1], 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) {
        extraBlocklistTerms.push(t);
      }
    }
  }

  const result = runUserGuideCheck({ rootDir: DEFAULT_ROOT, extraBlocklistTerms });

  for (const w of result.warnings) {
    console.warn(`  [warn:${w.rule}] ${w.file}:${w.line}: ${w.message}`);
  }

  if (!result.ok) {
    console.error(`User guide check FAILED with ${result.errors.length} error(s):\n`);
    for (const e of result.errors) {
      console.error(`  [error:${e.rule}] ${e.file}:${e.line}: ${e.message}`);
    }
    process.exit(1);
  }

  console.log(
    `User guide check PASSED (${result.files.length} MDX page(s), 0 errors, ${result.warnings.length} warning(s)).`
  );
}
