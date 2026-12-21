import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';

export type StyleAuditProfile = 'all' | 'docs' | 'biography';
export type StyleAuditSeverity = 'error' | 'warning';
export type StyleAuditProseScope = 'public-biography' | 'research-note';

export interface StyleAuditForbidTerm {
  readonly term: string;
  readonly message: string;
  readonly severity?: StyleAuditSeverity | undefined;
}

export interface StyleAuditConfig {
  readonly profile?: StyleAuditProfile | undefined;
  readonly includeQuotes?: boolean | undefined;
  readonly disabledRules?: readonly string[] | undefined;
  readonly acceptTerms?: readonly string[] | undefined;
  readonly forbidTerms?: readonly StyleAuditForbidTerm[] | undefined;
}

export interface StyleAuditFinding {
  readonly rule: string;
  readonly severity: StyleAuditSeverity;
  readonly file: string;
  readonly line: number;
  readonly column?: number | undefined;
  readonly match: string;
  readonly message: string;
  readonly fieldPath?: string | undefined;
}

export interface StyleAuditCounts {
  readonly error: number;
  readonly warning: number;
  readonly total: number;
}

export interface StyleAuditResult {
  readonly ok: boolean;
  readonly profile: StyleAuditProfile;
  readonly checkedFiles: readonly string[];
  readonly findings: readonly StyleAuditFinding[];
  readonly counts: StyleAuditCounts;
  readonly configPath?: string | undefined;
}

export interface StyleAuditOptions {
  readonly rootDir?: string | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly profile?: StyleAuditProfile | undefined;
  readonly checkLinks?: boolean | undefined;
  readonly checkEmails?: boolean | undefined;
  readonly includeQuotes?: boolean | undefined;
  readonly configPath?: string | undefined;
  readonly config?: StyleAuditConfig | undefined;
}

export interface InitValeOptions {
  readonly force?: boolean | undefined;
}

export interface InitValeResult {
  readonly ok: true;
  readonly outDir: string;
  readonly written: readonly string[];
  readonly skipped: readonly string[];
}

export interface StyleAuditSarifRule {
  readonly id: string;
  readonly name: string;
  readonly shortDescription: { readonly text: string };
  readonly defaultConfiguration: { readonly level: StyleAuditSeverity };
}

export interface StyleAuditSarifResult {
  readonly ruleId: string;
  readonly level: StyleAuditSeverity;
  readonly message: { readonly text: string };
  readonly partialFingerprints: { readonly primaryLocationLineHash: string };
  readonly locations: readonly [
    {
      readonly physicalLocation: {
        readonly artifactLocation: { readonly uri: string };
        readonly region: {
          readonly startLine: number;
          readonly startColumn?: number | undefined;
        };
      };
      readonly logicalLocations?:
        | readonly [{ readonly fullyQualifiedName: string; readonly kind: string }]
        | undefined;
    },
  ];
}

export interface StyleAuditSarifReport {
  readonly $schema: 'https://json.schemastore.org/sarif-2.1.0.json';
  readonly version: '2.1.0';
  readonly runs: readonly [
    {
      readonly tool: {
        readonly driver: {
          readonly name: 'kinloom/style-audit';
          readonly version: string;
          readonly informationUri: string;
          readonly rules: readonly StyleAuditSarifRule[];
        };
      };
      readonly results: readonly StyleAuditSarifResult[];
    },
  ];
}

interface RawStyleAuditConfig {
  profile?: unknown;
  includeQuotes?: unknown;
  disabledRules?: unknown;
  acceptTerms?: unknown;
  forbidTerms?: unknown;
}

interface RawForbidTerm {
  term?: unknown;
  message?: unknown;
  severity?: unknown;
}

export const ACTIVE_TOP_LEVEL_DOCS = ['README.md', 'CONTRIBUTING.md', 'ROADMAP.md', 'AGENTS.md'] as const;

export const BIOGRAPHY_YAML_FILES = [
  'data/people.yaml',
  'data/stories.yaml',
  'data/narratives.yaml',
  'data/events.yaml',
] as const;

export const YAML_PROSE_FIELDS = new Set<string>([
  'bio',
  'biography',
  'notes',
  'summary',
  'body',
  'body_md',
  'narrative',
  'description',
  'caption',
]);

export const ALLOWED_DOC_EMAIL_DOMAINS = new Set<string>([
  'archive.example',
  'archive.example.test',
  'example.com',
  'example.org',
  'users.noreply.github.com',
]);

interface ProseRuleDef {
  readonly rule: string;
  readonly severity: StyleAuditSeverity;
  readonly profiles: readonly StyleAuditProfile[];
  readonly skipInQuotes?: boolean | undefined;
  readonly publicBiographyOnly?: boolean | undefined;
  readonly pattern: RegExp;
  readonly formatMessage: (match: RegExpExecArray) => string;
}

const RULE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'kinloom/genealogy-terminology':
    'Use Genealogical Proof Standard (GPS) 3-layer source terminology (original source, derivative source, authored work).',
  'kinloom/minimizing-words': 'Avoid minimizing words that assume a task is effortless or trivial.',
  'kinloom/inclusive-language': 'Use inclusive, bias-free terminology.',
  'kinloom/input-neutral-ui': 'Use input-neutral UI verbs instead of device-specific actions.',
  'kinloom/anthropomorphism':
    'Describe software mechanics objectively instead of attributing human cognition.',
  'kinloom/archival-dates':
    'Use period-free era markers (BCE/CE/AD) and standard circa abbreviation (c. or about).',
  'kinloom/ubiquitous-language': 'Use Kinloom ubiquitous domain terms in archival prose.',
  'kinloom/archival-filing-chatter':
    'Keep archival record-group IDs, catalog numbers, and census filing coordinates in sources or research notes rather than public biography prose.',
  'kinloom/leaked-internal-id':
    'Keep raw Kinloom internal entity and source IDs inside footnote citations or metadata rather than public biography prose.',
  'kinloom/researcher-meta-chatter':
    'Write public biographies about the subject’s life and move discovery-process or proof commentary to research notes.',
  'kinloom/inline-code-in-biography':
    'Avoid Markdown inline backticks in public biography prose; use quotation marks or italics instead of monospace code spans.',
  'kinloom/empty-table-cell': 'Fill empty Markdown table cells with explicit markers such as None or —.',
  'kinloom/generic-heading': 'Replace generic Markdown headings with topic-anchored headings.',
  'kinloom/broken-relative-link': 'Relative Markdown link target does not exist.',
  'kinloom/broken-heading-anchor': 'Markdown heading anchor target does not exist in destination file.',
  'kinloom/non-synthetic-email-domain': 'Documentation emails must use synthetic example domains.',
  'kinloom/custom-forbid-term': 'Custom forbidden term configured in style-audit config.',
  'kinloom/missing-file': 'Target file or path does not exist.',
  'kinloom/yaml-parse-error': 'YAML file could not be parsed.',
};

const PROSE_RULES: readonly ProseRuleDef[] = [
  {
    rule: 'kinloom/genealogy-terminology',
    severity: 'warning',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(primary\s+sources?)\b/gi,
    formatMessage: (match) =>
      `Use GPS 3-layer source terminology ('original source' or 'primary information') instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/genealogy-terminology',
    severity: 'warning',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(secondary\s+sources?)\b/gi,
    formatMessage: (match) =>
      `Use GPS 3-layer source terminology ('derivative source' or 'authored work') instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/minimizing-words',
    severity: 'warning',
    profiles: ['all', 'docs'],
    pattern: /\b(simply|easily|just|quick|quickly|obviously|trivial|trivially)\b/gi,
    formatMessage: (match) =>
      `Avoid minimizing word '${match[0]}'; state the step directly without assuming difficulty.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(whitelist(?:ed|ing)?)\b/gi,
    formatMessage: (match) => {
      const replacement = match[0].toLowerCase().replace('white', 'allow');
      return `Use '${replacement}' instead of '${match[0]}' for inclusive language.`;
    },
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(blacklist(?:ed|ing)?)\b/gi,
    formatMessage: (match) => {
      const replacement = match[0].toLowerCase().replace('black', 'deny');
      return `Use '${replacement}' instead of '${match[0]}' for inclusive language.`;
    },
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(sanity[- ]check)\b/gi,
    formatMessage: (match) => `Use 'verification check' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b((?:the\s+)?elderly|senior\s+citizens?)\b/gi,
    formatMessage: (match) => `Use 'older adults' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(master\s*[/-]\s*slave)\b/gi,
    formatMessage: (match) => `Use 'primary/replica' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/inclusive-language',
    severity: 'error',
    profiles: ['all', 'docs', 'biography'],
    skipInQuotes: true,
    pattern: /\b(wheelchair[- ]bound)\b/gi,
    formatMessage: (match) => `Use 'uses a wheelchair' instead of '${match[0]}' for inclusive language.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    profiles: ['all', 'docs'],
    pattern: /\b(click\s+on|tap\s+on)\b/gi,
    formatMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    profiles: ['all', 'docs'],
    pattern: /\b(type\s+into)\b/gi,
    formatMessage: (match) => `Use input-neutral phrasing 'enter in' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/input-neutral-ui',
    severity: 'warning',
    profiles: ['all', 'docs'],
    pattern: /\b(click\s+here)\b/gi,
    formatMessage: (match) => `Use descriptive link text instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/anthropomorphism',
    severity: 'warning',
    profiles: ['all', 'docs', 'biography'],
    pattern:
      /\b((?:Kinloom|the\s+(?:system|app|application|compiler|parser|filter|privacy\s+filter|worker|CLI))\s+(?:thinks|knows|wants|decides|tries|believes|remembers|understands|feels))\b/gi,
    formatMessage: (match) =>
      `Describe system mechanics objectively instead of anthropomorphizing ('${match[0]}').`,
  },
  {
    rule: 'kinloom/archival-dates',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(B\.C\.E\.|B\.C\.|A\.D\.)(?![A-Za-z])/gi,
    formatMessage: (match) => `Use period-free era notation ('BCE', 'CE', or 'AD') instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/archival-dates',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(circa\.|ca\.)(?![A-Za-z])/gi,
    formatMessage: (match) => `Use 'c.' or 'about' instead of '${match[0]}' for approximate archival dates.`,
  },
  {
    rule: 'kinloom/ubiquitous-language',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(manuscript\s+scans?)\b/gi,
    formatMessage: (match) =>
      `Use Kinloom ubiquitous term 'source media' or 'archival scan' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ubiquitous-language',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(living\s+individuals)\b/gi,
    formatMessage: (match) => `Use Kinloom ubiquitous term 'living people' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ubiquitous-language',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(phonetic\s+guides?)\b/gi,
    formatMessage: (match) => `Use Kinloom ubiquitous term 'pronunciation guide' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ubiquitous-language',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(phonetic\s+respellings?)\b/gi,
    formatMessage: (match) =>
      `Use Kinloom ubiquitous term 'pronunciation respelling' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/ubiquitous-language',
    severity: 'warning',
    profiles: ['all', 'biography'],
    skipInQuotes: true,
    pattern: /\b(collateral\s+relatives?)\b/gi,
    formatMessage: (match) =>
      `Use specific kinship terminology (e.g., 'aunt', 'uncle', 'cousin') or 'extended relative' instead of '${match[0]}'.`,
  },
  {
    rule: 'kinloom/archival-filing-chatter',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern:
      /\b(?:Record\s+Group\s+\d+|NAID\s*:?\s*\d+|ark:\/\d+\/[A-Za-z0-9._:/-]*[A-Za-z0-9_]|NARA\s+(?:AAD|Catalog|St\.\s*Louis)|NPRC\s+(?:file\s+)?requests?)\b/gi,
    formatMessage: (match) =>
      `Move archival catalog identifier '${match[0]}' out of public biography prose into source citations or research_notes.`,
  },
  {
    rule: 'kinloom/archival-filing-chatter',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern: /\b(?:RG\s*\d+|ED\s+\d+-\d+)\b/g,
    formatMessage: (match) =>
      `Move archival filing code '${match[0]}' out of public biography prose into source citations or research_notes.`,
  },
  {
    rule: 'kinloom/archival-filing-chatter',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern:
      /\b(?:Enumeration\s+District\s+\d+(?:-\d+)?|Sheet\s+\d+[AB]|Dwelling\s+\d+|Sample\s+Line\s+\d+|non-sample\s+line|Form\s+P87|Items?\s+3[23][a-c]|OCR[- ]misindexed)\b/gi,
    formatMessage: (match) =>
      `Move census filing coordinate or form code '${match[0]}' out of public biography prose into source citations or research_notes.`,
  },
  {
    rule: 'kinloom/leaked-internal-id',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern: /\b(?:src|per|evt|med)_[a-z0-9_]+\b/gi,
    formatMessage: (match) =>
      `Remove raw internal ID '${match[0]}' from public biography prose (use an inline citation like '[^${match[0]}]' or plain prose instead).`,
  },
  {
    rule: 'kinloom/researcher-meta-chatter',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern:
      /\bnewly\s+(?:uncovered|rescued|discovered)\b[^.!?\n]{0,120}?\b(?:muster\s+rolls?|records?|census|files?|rolls?)\b/gi,
    formatMessage: (match) =>
      `Rewrite researcher discovery phrasing '${match[0]}' to focus on the subject’s life; keep discovery context in research_notes.`,
  },
  {
    rule: 'kinloom/researcher-meta-chatter',
    severity: 'warning',
    profiles: ['biography'],
    publicBiographyOnly: true,
    pattern:
      /\b(?:replac(?:es?|ed|ing)\s+(?:earlier|prior)\s+guesswork|negative\s+search(?:es)?|honest\s+negative|positive[- ]control(?:\s+audit)?|unverified\s+compiled\s+online\s+trees?|unsourced\s+Ancestry(?:\s+trees?)?|Genealogical\s+Proof\s+Standard|GPS\s+(?:Analysis|Proof|Summary)|Open\s+Research\s+Gaps|Source\s+Conflicts?\s+Resolved|Candidate\s+Exclusions?|homonym\s+disambiguation|VA\s+Nationwide\s+Gravesite\s+Locator)\b/gi,
    formatMessage: (match) =>
      `Move researcher-process commentary '${match[0]}' out of public biography prose into research_notes or a kind: research_note narrative.`,
  },
];

const GENERIC_HEADING_RE = /^\s{0,3}(#{2,6})\s+(overview|introduction|known\s+limitations)\s*#*\s*$/i;
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const IGNORE_OFF_RE = /<!--\s*(?:vale\s+off|check-prose-disable|style-audit-disable)\s*-->/i;
const IGNORE_ON_RE = /<!--\s*(?:vale\s+on|check-prose-enable|style-audit-enable)\s*-->/i;
const EXCLUDED_DOC_BASENAME_RE = /^ux-audit-wave-.*\.md$/i;
const EXTERNAL_SCHEME_RE = /^(?:https?|mailto|tel|data|javascript):/i;
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;

const SKIPPED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.next']);

interface FenceState {
  readonly char: string;
  readonly length: number;
  readonly info: string;
}

function normalizePosix(filePath: string): string {
  return filePath.replaceAll(path.sep, '/');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseFenceOpen(line: string): FenceState | null {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  const marker = String(match[1]);
  const info = String(match[2]).trim();
  if (marker.charAt(0) === '`' && info.includes('`')) {
    return null;
  }
  return { char: marker.charAt(0), length: marker.length, info };
}

function isFenceClose(line: string, fence: FenceState): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.charAt(i) !== fence.char) {
      return false;
    }
  }
  return true;
}

interface InlineCodeSpan {
  readonly start: number;
  readonly end: number;
  readonly match: string;
}

function findInlineCodeSpans(line: string): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line.charAt(i) === '`') {
      let tickLen = 1;
      while (i + tickLen < n && line.charAt(i + tickLen) === '`') {
        tickLen += 1;
      }
      const closeIdx = line.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        const end = closeIdx + tickLen;
        spans.push({ start: i, end, match: line.slice(i, end) });
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return spans;
}

function maskInlineCode(line: string): string {
  const spans = findInlineCodeSpans(line);
  if (spans.length === 0) {
    return line;
  }
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += line.slice(cursor, span.start);
    out += ' '.repeat(span.end - span.start);
    cursor = span.end;
  }
  return out + line.slice(cursor);
}

function maskLinkDestinations(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line.charAt(i) === ']' && line.charAt(i + 1) === '(') {
      let depth = 1;
      let cursor = i + 2;
      while (cursor < line.length && depth > 0) {
        if (line.charAt(cursor) === '\\') {
          cursor += 2;
          continue;
        }
        if (line.charAt(cursor) === '(') {
          depth += 1;
        } else if (line.charAt(cursor) === ')') {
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
    out += line.charAt(i);
    i += 1;
  }
  return out.replace(/https?:\/\/\S+/gi, (url) => ' '.repeat(url.length));
}

const BLOCKQUOTE_LINE_RE = /^\s{0,3}>/;
const FOOTNOTE_REF_RE = /\[\^[^\]]+\]/g;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const WHITESPACE_RE = /\s/;

function maskFootnoteCitations(line: string): string {
  return line.replace(FOOTNOTE_REF_RE, (match) => ' '.repeat(match.length));
}

function charBefore(text: string, idx: number): string | undefined {
  if (idx <= 0) {
    return undefined;
  }
  const code = text.charCodeAt(idx - 1);
  if (code >= 0xdc00 && code <= 0xdfff && idx >= 2) {
    return text.slice(idx - 2, idx);
  }
  return text.charAt(idx - 1);
}

function charAfter(text: string, idx: number): string | undefined {
  if (idx + 1 >= text.length) {
    return undefined;
  }
  const code = text.charCodeAt(idx + 1);
  if (code >= 0xd800 && code <= 0xdbff && idx + 2 < text.length) {
    return text.slice(idx + 1, idx + 3);
  }
  return text.charAt(idx + 1);
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_RE.test(ch);
}

function isValidStraightDoubleOpen(text: string, idx: number): boolean {
  const prev = charBefore(text, idx);
  const next = charAfter(text, idx);
  return !isWordChar(prev) && next !== undefined && !isWhitespaceChar(next);
}

function isValidStraightDoubleClose(text: string, idx: number): boolean {
  const prev = charBefore(text, idx);
  const next = charAfter(text, idx);
  return prev !== undefined && !isWhitespaceChar(prev) && !isWordChar(next);
}

function isValidStraightSingleOpen(text: string, idx: number): boolean {
  const prev = charBefore(text, idx);
  const next = charAfter(text, idx);
  return !isWordChar(prev) && next !== undefined && !isWhitespaceChar(next);
}

function isValidStraightSingleClose(text: string, idx: number): boolean {
  const prev = charBefore(text, idx);
  const next = charAfter(text, idx);
  if (prev === undefined || isWhitespaceChar(prev)) {
    return false;
  }
  if (isWordChar(prev) && isWordChar(next)) {
    return false;
  }
  return !isWordChar(next);
}

function isValidCurlySingleClose(text: string, idx: number): boolean {
  const prev = charBefore(text, idx);
  const next = charAfter(text, idx);
  if (prev === undefined || isWhitespaceChar(prev)) {
    return false;
  }
  return !(isWordChar(prev) && isWordChar(next));
}

function findMatchingQuoteClose(text: string, openIdx: number): number {
  const ch = text.charAt(openIdx);
  if (ch === '"') {
    if (!isValidStraightDoubleOpen(text, openIdx)) {
      return -1;
    }
    for (let j = openIdx + 1; j < text.length; j += 1) {
      if (text.charAt(j) === '"' && isValidStraightDoubleClose(text, j)) {
        return j;
      }
    }
    return -1;
  }

  if (ch === "'") {
    if (!isValidStraightSingleOpen(text, openIdx)) {
      return -1;
    }
    for (let j = openIdx + 1; j < text.length; j += 1) {
      if (text.charAt(j) === "'" && isValidStraightSingleClose(text, j)) {
        return j;
      }
    }
    return -1;
  }

  if (ch === '\u201C') {
    let depth = 1;
    for (let j = openIdx + 1; j < text.length; j += 1) {
      const cur = text.charAt(j);
      if (cur === '\u201C') {
        depth += 1;
      } else if (cur === '\u201D') {
        depth -= 1;
        if (depth === 0) {
          return j;
        }
      }
    }
    return -1;
  }

  if (ch === '\u2018') {
    let depth = 1;
    for (let j = openIdx + 1; j < text.length; j += 1) {
      const cur = text.charAt(j);
      if (cur === '\u2018') {
        depth += 1;
      } else if (cur === '\u2019' && isValidCurlySingleClose(text, j)) {
        depth -= 1;
        if (depth === 0) {
          return j;
        }
      }
    }
    return -1;
  }

  return -1;
}

function maskParagraphQuotes(rawLines: readonly string[], scanLines: readonly string[]): string[] {
  const paraScan = scanLines.join('\n');
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];

  let i = 0;
  while (i < paraScan.length) {
    const ch = paraScan.charAt(i);
    if (ch === '"' || ch === "'" || ch === '\u201C' || ch === '\u2018') {
      const closeIdx = findMatchingQuoteClose(paraScan, i);
      if (closeIdx !== -1) {
        ranges.push({ start: i, end: closeIdx });
        i = closeIdx + 1;
        continue;
      }
    }
    i += 1;
  }

  if (ranges.length === 0) {
    return [...rawLines];
  }

  const out: string[] = [];
  let lineStartOffset = 0;
  let rangeIdx = 0;

  for (const line of rawLines) {
    const lineEndOffset = lineStartOffset + line.length;
    while (rangeIdx < ranges.length && (ranges[rangeIdx]?.end ?? -1) < lineStartOffset) {
      rangeIdx += 1;
    }

    const firstRange = ranges[rangeIdx];
    if (!firstRange || firstRange.start >= lineEndOffset) {
      out.push(line);
    } else {
      let masked = '';
      let pos = 0;
      let r = rangeIdx;
      while (r < ranges.length) {
        const range = ranges[r];
        if (!range || range.start >= lineEndOffset) {
          break;
        }
        const localStart = Math.max(0, range.start - lineStartOffset);
        const localEnd = Math.min(line.length, range.end - lineStartOffset + 1);
        if (localStart > pos) {
          masked += line.slice(pos, localStart);
        }
        if (localEnd > localStart) {
          masked += ' '.repeat(localEnd - localStart);
          pos = Math.max(pos, localEnd);
        }
        if (range.end < lineEndOffset) {
          r += 1;
        } else {
          break;
        }
      }
      if (pos < line.length) {
        masked += line.slice(pos);
      }
      out.push(masked);
    }

    lineStartOffset = lineEndOffset + 1;
  }

  return out;
}

export function maskVerbatimQuotesInLines(lines: readonly string[]): string[] {
  const result: string[] = new Array<string>(lines.length);
  let activeFence: FenceState | null = null;
  let paraIndices: number[] = [];
  let paraRawLines: string[] = [];
  let paraScanLines: string[] = [];

  const flushParagraph = (): void => {
    if (paraIndices.length === 0) {
      return;
    }
    const masked = maskParagraphQuotes(paraRawLines, paraScanLines);
    for (let k = 0; k < paraIndices.length; k += 1) {
      const idx = paraIndices[k];
      const maskedLine = masked[k];
      if (idx !== undefined && maskedLine !== undefined) {
        result[idx] = maskedLine;
      }
    }
    paraIndices = [];
    paraRawLines = [];
    paraScanLines = [];
  };

  for (const [idx, line] of lines.entries()) {
    if (activeFence) {
      flushParagraph();
      result[idx] = line;
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const open = parseFenceOpen(line);
    if (open) {
      flushParagraph();
      activeFence = open;
      result[idx] = line;
      continue;
    }

    if (line.trim().length === 0) {
      flushParagraph();
      result[idx] = line;
      continue;
    }

    if (BLOCKQUOTE_LINE_RE.test(line)) {
      flushParagraph();
      result[idx] = ' '.repeat(line.length);
      continue;
    }

    paraIndices.push(idx);
    paraRawLines.push(line);
    paraScanLines.push(maskLinkDestinations(maskInlineCode(line)));
  }

  flushParagraph();
  return result;
}

export function maskVerbatimQuotes(text: string): string {
  return maskVerbatimQuotesInLines(text.split(/\r?\n/)).join('\n');
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 3) {
    return null;
  }
  if (TABLE_SEPARATOR_RE.test(trimmed)) {
    return null;
  }

  const cells: string[] = [];
  let current = '';
  let inCodeTicks = 0;

  for (let i = 1; i < trimmed.length - 1; i += 1) {
    const ch = trimmed.charAt(i);
    if (ch === '\\' && inCodeTicks === 0 && i + 1 < trimmed.length - 1) {
      current += ch + trimmed.charAt(i + 1);
      i += 1;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < trimmed.length - 1 && trimmed.charAt(i + tickLen) === '`') {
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

function stripInlineHtmlTags(input: string): string {
  let out = input;
  for (;;) {
    const openIdx = out.indexOf('<');
    if (openIdx === -1) {
      return out;
    }
    const closeIdx = out.indexOf('>', openIdx + 1);
    if (closeIdx === -1) {
      return out;
    }
    const innerOpen = out.lastIndexOf('<', closeIdx - 1);
    out = out.slice(0, innerOpen) + out.slice(closeIdx + 1);
  }
}

export function slugifyHeading(rawHeading: string): string {
  const text = stripInlineHtmlTags(
    rawHeading
      .trim()
      .replace(/\s+#+\s*$/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
  )
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .trim()
    .toLowerCase();

  let slug = '';
  for (const ch of text) {
    if (ch === ' ') {
      slug += '-';
    } else if (/[\p{L}\p{M}\p{N}_-]/u.test(ch)) {
      slug += ch;
    }
  }
  return slug;
}

export function extractHeadingSlugs(markdownText: string): Set<string> {
  const slugs = new Set<string>();
  const seenCounts = new Map<string, number>();
  let activeFence: FenceState | null = null;

  for (const line of markdownText.split(/\r?\n/)) {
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

    const headingMatch = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if (!headingMatch) {
      continue;
    }
    const base = slugifyHeading(String(headingMatch[1]));
    if (!base) {
      continue;
    }
    const prevCount = seenCounts.get(base) ?? 0;
    const finalSlug = prevCount === 0 ? base : `${base}-${prevCount}`;
    seenCounts.set(base, prevCount + 1);
    slugs.add(finalSlug);
  }

  return slugs;
}

function parseLinkTarget(rawDestination: string): string | null {
  const trimmed = rawDestination.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('<')) {
    const closeAngle = trimmed.indexOf('>');
    if (closeAngle !== -1) {
      return trimmed.slice(1, closeAngle).trim();
    }
  }
  const wsIdx = trimmed.search(/\s/);
  return wsIdx === -1 ? trimmed : trimmed.slice(0, wsIdx);
}

export function extractMarkdownLinks(
  markdownText: string
): Array<{ readonly line: number; readonly target: string }> {
  const links: Array<{ readonly line: number; readonly target: string }> = [];
  let activeFence: FenceState | null = null;
  const lines = markdownText.split(/\r?\n/);

  for (const [idx, line] of lines.entries()) {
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

    const masked = maskInlineCode(line);

    const refDefMatch = /^\s{0,3}\[[^\]]+\]:\s*(\S+)/.exec(masked);
    if (refDefMatch) {
      const target = parseLinkTarget(String(refDefMatch[1]));
      if (target) {
        links.push({ line: lineNo, target });
      }
      continue;
    }

    let i = 0;
    while (i < masked.length) {
      const openBracket = masked.indexOf('[', i);
      if (openBracket === -1) {
        break;
      }
      const closeBracket = masked.indexOf(']', openBracket + 1);
      if (closeBracket === -1 || masked.charAt(closeBracket + 1) !== '(') {
        i = openBracket + 1;
        continue;
      }
      let depth = 1;
      let cursor = closeBracket + 2;
      while (cursor < masked.length && depth > 0) {
        if (masked.charAt(cursor) === '\\') {
          cursor += 2;
          continue;
        }
        if (masked.charAt(cursor) === '(') {
          depth += 1;
        } else if (masked.charAt(cursor) === ')') {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth === 0) {
        const rawDest = masked.slice(closeBracket + 2, cursor - 1);
        const target = parseLinkTarget(rawDest);
        if (target) {
          links.push({ line: lineNo, target });
        }
        i = cursor;
      } else {
        i = closeBracket + 2;
      }
    }
  }

  return links;
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function loadStyleAuditConfig(
  rootDir: string,
  explicitConfigPath?: string | undefined
): { readonly config: StyleAuditConfig; readonly configPath?: string | undefined } {
  const defaultPath = path.join(rootDir, '.kinloom', 'style-audit.json');
  const targetPath = explicitConfigPath ? path.resolve(rootDir, explicitConfigPath) : defaultPath;

  if (!fs.existsSync(targetPath)) {
    if (explicitConfigPath) {
      throw new Error(`Style audit config file not found: '${explicitConfigPath}'.`);
    }
    return { config: {} };
  }

  const raw = fs.readFileSync(targetPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in style audit config '${targetPath}': ${msg}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Style audit config '${targetPath}' must be a JSON object.`);
  }

  const obj = parsed as RawStyleAuditConfig;
  let profile: StyleAuditProfile | undefined;
  if (obj.profile !== undefined) {
    if (obj.profile !== 'all' && obj.profile !== 'docs' && obj.profile !== 'biography') {
      throw new Error(
        `Invalid profile '${String(obj.profile)}' in style audit config. Expected 'all', 'docs', or 'biography'.`
      );
    }
    profile = obj.profile;
  }

  const includeQuotes = typeof obj.includeQuotes === 'boolean' ? obj.includeQuotes : undefined;

  const disabledRules = Array.isArray(obj.disabledRules)
    ? obj.disabledRules.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;

  const acceptTerms = Array.isArray(obj.acceptTerms)
    ? obj.acceptTerms.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;

  let forbidTerms: StyleAuditForbidTerm[] | undefined;
  if (Array.isArray(obj.forbidTerms)) {
    forbidTerms = [];
    for (const item of obj.forbidTerms) {
      if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
        const entry = item as RawForbidTerm;
        if (typeof entry.term === 'string' && entry.term.trim() && typeof entry.message === 'string') {
          const sev = entry.severity === 'error' ? 'error' : 'warning';
          forbidTerms.push({
            term: entry.term.trim(),
            message: entry.message,
            severity: sev,
          });
        }
      }
    }
  }

  return {
    config: {
      profile,
      includeQuotes,
      disabledRules,
      acceptTerms,
      forbidTerms,
    },
    configPath: targetPath,
  };
}

function walkDirectory(
  rootDir: string,
  relDir: string,
  includeMarkdown: boolean,
  includeYaml: boolean,
  excludeWaveAudit: boolean,
  out: string[]
): void {
  const absDir = path.isAbsolute(relDir) ? relDir : path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) {
    return;
  }
  const entries = fs
    .readdirSync(absDir, { withFileTypes: true })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (SKIPPED_DIRS.has(entry.name)) {
      continue;
    }
    const nextRel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(rootDir, nextRel, includeMarkdown, includeYaml, excludeWaveAudit, out);
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (includeMarkdown && lower.endsWith('.md')) {
        if (excludeWaveAudit && EXCLUDED_DOC_BASENAME_RE.test(entry.name)) {
          continue;
        }
        out.push(normalizePosix(nextRel));
      } else if (includeYaml && (lower.endsWith('.yaml') || lower.endsWith('.yml'))) {
        out.push(normalizePosix(nextRel));
      }
    }
  }
}

export function discoverStyleAuditFiles(
  rootDir: string,
  options: { readonly profile: StyleAuditProfile; readonly paths?: readonly string[] | undefined }
): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  const add = (filePath: string) => {
    const norm = normalizePosix(filePath);
    if (!seen.has(norm)) {
      seen.add(norm);
      files.push(norm);
    }
  };

  const includeMarkdown = options.profile === 'all' || options.profile === 'docs';
  const includeYaml = options.profile === 'all' || options.profile === 'biography';

  if (options.paths && options.paths.length > 0) {
    for (const rawTarget of options.paths) {
      const absTarget = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(rootDir, rawTarget);
      if (!fs.existsSync(absTarget)) {
        add(rawTarget);
        continue;
      }
      const stat = fs.statSync(absTarget);
      if (stat.isDirectory()) {
        const relDir = path.relative(rootDir, absTarget) || '.';
        const walked: string[] = [];
        walkDirectory(rootDir, relDir, includeMarkdown, includeYaml, false, walked);
        for (const f of walked.toSorted()) {
          add(f);
        }
      } else {
        const rel = path.relative(rootDir, absTarget);
        add(rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : rawTarget);
      }
    }
    return files;
  }

  if (includeMarkdown) {
    for (const topDoc of ACTIVE_TOP_LEVEL_DOCS) {
      if (fs.existsSync(path.join(rootDir, topDoc))) {
        add(topDoc);
      }
    }
    const docsWalked: string[] = [];
    walkDirectory(rootDir, 'docs', true, false, true, docsWalked);
    for (const docFile of docsWalked.toSorted()) {
      add(docFile);
    }
  }

  if (includeYaml) {
    for (const yamlRel of BIOGRAPHY_YAML_FILES) {
      if (fs.existsSync(path.join(rootDir, yamlRel))) {
        add(yamlRel);
      }
    }
  }

  return files;
}

interface CompiledRuleSet {
  readonly profile: StyleAuditProfile;
  readonly disabledRules: ReadonlySet<string>;
  readonly acceptTerms: ReadonlySet<string>;
  readonly proseRules: readonly ProseRuleDef[];
  readonly customRules: readonly {
    readonly term: string;
    readonly message: string;
    readonly severity: StyleAuditSeverity;
    readonly pattern: RegExp;
  }[];
}

function compileRuleSet(profile: StyleAuditProfile, config: StyleAuditConfig): CompiledRuleSet {
  const disabledRules = new Set<string>(config.disabledRules ?? []);
  const acceptTerms = new Set<string>((config.acceptTerms ?? []).map((t) => t.trim().toLowerCase()));
  const proseRules = PROSE_RULES.filter((r) => r.profiles.includes(profile) && !disabledRules.has(r.rule));

  const customRules: Array<{
    readonly term: string;
    readonly message: string;
    readonly severity: StyleAuditSeverity;
    readonly pattern: RegExp;
  }> = [];

  if (!disabledRules.has('kinloom/custom-forbid-term') && config.forbidTerms) {
    for (const entry of config.forbidTerms) {
      const escaped = escapeRegExp(entry.term);
      const startsWord = /^\w/.test(entry.term);
      const endsWord = /\w$/.test(entry.term);
      const pattern = new RegExp(`${startsWord ? '\\b' : ''}(${escaped})${endsWord ? '\\b' : ''}`, 'gi');
      customRules.push({
        term: entry.term,
        message: entry.message,
        severity: entry.severity ?? 'warning',
        pattern,
      });
    }
  }

  return { profile, disabledRules, acceptTerms, proseRules, customRules };
}

function checkInlineCodeInBiography(
  rawLine: string,
  relFile: string,
  lineNo: number,
  ruleSet: CompiledRuleSet,
  fieldPath: string | undefined,
  proseScope: StyleAuditProseScope,
  findings: StyleAuditFinding[]
): void {
  if (
    ruleSet.profile !== 'biography' ||
    proseScope !== 'public-biography' ||
    ruleSet.disabledRules.has('kinloom/inline-code-in-biography')
  ) {
    return;
  }
  for (const span of findInlineCodeSpans(rawLine)) {
    if (ruleSet.acceptTerms.has(span.match.trim().toLowerCase())) {
      continue;
    }
    findings.push({
      rule: 'kinloom/inline-code-in-biography',
      severity: 'warning',
      file: relFile,
      line: lineNo,
      column: span.start + 1,
      match: span.match,
      message: `Avoid Markdown inline backticks '${span.match}' in public biography prose because backticks render as monospace <code> inside editorial serif prose; use quotation marks ("...") or italics (*...*) instead for inscriptions, verbatim spellings, or quotes.`,
      ...(fieldPath ? { fieldPath } : {}),
    });
  }
}

function applyProseRulesToLine(
  rawLine: string,
  proseLine: string,
  unquotedProseLine: string,
  relFile: string,
  lineNo: number,
  ruleSet: CompiledRuleSet,
  fieldPath: string | undefined,
  proseScope: StyleAuditProseScope,
  findings: StyleAuditFinding[]
): void {
  checkInlineCodeInBiography(rawLine, relFile, lineNo, ruleSet, fieldPath, proseScope, findings);

  for (const ruleDef of ruleSet.proseRules) {
    if (ruleDef.publicBiographyOnly && proseScope !== 'public-biography') {
      continue;
    }
    const targetLine = ruleDef.skipInQuotes ? unquotedProseLine : proseLine;
    ruleDef.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ruleDef.pattern.exec(targetLine)) !== null) {
      const matched = match[0];
      if (ruleSet.acceptTerms.has(matched.trim().toLowerCase())) {
        continue;
      }
      findings.push({
        rule: ruleDef.rule,
        severity: ruleDef.severity,
        file: relFile,
        line: lineNo,
        column: match.index + 1,
        match: matched,
        message: ruleDef.formatMessage(match),
        ...(fieldPath ? { fieldPath } : {}),
      });
    }
  }

  for (const custom of ruleSet.customRules) {
    custom.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = custom.pattern.exec(proseLine)) !== null) {
      const matched = match[0];
      if (ruleSet.acceptTerms.has(matched.trim().toLowerCase())) {
        continue;
      }
      findings.push({
        rule: 'kinloom/custom-forbid-term',
        severity: custom.severity,
        file: relFile,
        line: lineNo,
        column: match.index + 1,
        match: matched,
        message: custom.message,
        ...(fieldPath ? { fieldPath } : {}),
      });
    }
  }
}

export function lintMarkdownProse(
  markdownText: string,
  relFile = '<input>',
  options: {
    readonly profile?: StyleAuditProfile | undefined;
    readonly config?: StyleAuditConfig | undefined;
    readonly includeQuotes?: boolean | undefined;
    readonly proseScope?: StyleAuditProseScope | undefined;
  } = {}
): StyleAuditFinding[] {
  const profile = options.profile ?? options.config?.profile ?? 'all';
  const includeQuotes = options.includeQuotes ?? options.config?.includeQuotes ?? false;
  const proseScope: StyleAuditProseScope = options.proseScope ?? 'public-biography';
  const ruleSet = compileRuleSet(profile, options.config ?? {});
  const findings: StyleAuditFinding[] = [];
  const lines = markdownText.split(/\r?\n/);
  const enableDocsStructureRules = profile === 'all' || profile === 'docs';

  const activeLineFlags: boolean[] = new Array<boolean>(lines.length).fill(false);
  const proseLines: string[] = new Array<string>(lines.length).fill('');

  let activeFence: FenceState | null = null;
  let ignoreRegion = false;

  for (const [idx, line] of lines.entries()) {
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

    activeLineFlags[idx] = true;
    proseLines[idx] = maskFootnoteCitations(maskLinkDestinations(maskInlineCode(line)));
  }

  const unquotedProseLines = includeQuotes ? proseLines : maskVerbatimQuotesInLines(proseLines);

  for (const [idx, line] of lines.entries()) {
    if (!activeLineFlags[idx]) {
      continue;
    }
    const lineNo = idx + 1;

    if (enableDocsStructureRules && !ruleSet.disabledRules.has('kinloom/generic-heading')) {
      const headingMatch = GENERIC_HEADING_RE.exec(line);
      if (headingMatch) {
        const matched = `${String(headingMatch[1])} ${String(headingMatch[2])}`;
        if (!ruleSet.acceptTerms.has(matched.toLowerCase())) {
          findings.push({
            rule: 'kinloom/generic-heading',
            severity: 'warning',
            file: relFile,
            line: lineNo,
            column: 1,
            match: matched,
            message: `Replace generic heading '${matched}' with a specific, topic-anchored heading.`,
          });
        }
      }
    }

    if (enableDocsStructureRules && !ruleSet.disabledRules.has('kinloom/empty-table-cell')) {
      const tableCells = splitMarkdownTableRow(line);
      if (tableCells && tableCells.length >= 2) {
        const emptyColumns: number[] = [];
        for (const [colIdx, cell] of tableCells.entries()) {
          if (cell.trim().length === 0) {
            emptyColumns.push(colIdx + 1);
          }
        }
        if (emptyColumns.length > 0) {
          findings.push({
            rule: 'kinloom/empty-table-cell',
            severity: 'warning',
            file: relFile,
            line: lineNo,
            column: 1,
            match: '| |',
            message: `Markdown table row has empty cell(s) at column ${emptyColumns.join(', ')}. Use 'None' or '—' instead of leaving blank cells.`,
          });
        }
      }
    }

    const proseLine = proseLines[idx] ?? '';
    const unquotedProseLine = unquotedProseLines[idx] ?? proseLine;
    applyProseRulesToLine(
      line,
      proseLine,
      unquotedProseLine,
      relFile,
      lineNo,
      ruleSet,
      undefined,
      proseScope,
      findings
    );
  }

  return findings;
}

export interface ExtractedYamlProseField {
  readonly fieldPath: string;
  readonly text: string;
  readonly startLine: number;
  readonly proseScope: StyleAuditProseScope;
}

const RESEARCH_NOTE_CONTAINER_KEYS = new Set<string>(['research_notes', 'research_note']);

function isResearchNoteMap(node: { readonly items: readonly unknown[] }): boolean {
  for (const item of node.items) {
    if (!isPair(item) || !isScalar(item.key) || !isScalar(item.value)) {
      continue;
    }
    const keyLower = String(item.key.value ?? '')
      .trim()
      .toLowerCase();
    if (keyLower === 'kind' && typeof item.value.value === 'string') {
      return item.value.value.trim().toLowerCase() === 'research_note';
    }
  }
  return false;
}

export function extractYamlProseFields(yamlText: string): {
  readonly fields: readonly ExtractedYamlProseField[];
  readonly errors: readonly { readonly line: number; readonly message: string }[];
} {
  const lineCounter = new LineCounter();
  const doc = parseDocument(yamlText, { lineCounter });

  if (doc.errors.length > 0) {
    return {
      fields: [],
      errors: doc.errors.map((err) => {
        const offset = err.pos[0];
        const pos = lineCounter.linePos(offset);
        return {
          line: pos.line,
          message: err.message.split('\n')[0] || 'YAML parse error',
        };
      }),
    };
  }

  const fields: ExtractedYamlProseField[] = [];

  function walk(node: unknown, currentPath: string, inResearchNote: boolean): void {
    if (isMap(node)) {
      const mapIsResearchNote = inResearchNote || isResearchNoteMap(node);
      for (const item of node.items) {
        if (!isPair(item)) {
          continue;
        }
        const keyStr = isScalar(item.key) ? String(item.key.value ?? '') : '';
        const keyLower = keyStr.toLowerCase();
        const nextPath = currentPath ? `${currentPath}.${keyStr}` : keyStr;
        const pairIsResearchNote = mapIsResearchNote || RESEARCH_NOTE_CONTAINER_KEYS.has(keyLower);
        if (YAML_PROSE_FIELDS.has(keyLower) && isScalar(item.value) && typeof item.value.value === 'string') {
          const rangeStart = item.value.range?.[0] ?? 0;
          const pos = lineCounter.linePos(rangeStart);
          const rawSlice = yamlText.slice(rangeStart, item.value.range?.[1] ?? rangeStart);
          const isBlockScalar = /^[|>][+-]?\d*\s*\r?\n/.test(rawSlice);
          fields.push({
            fieldPath: nextPath,
            text: item.value.value,
            startLine: isBlockScalar ? pos.line + 1 : pos.line,
            proseScope: pairIsResearchNote ? 'research-note' : 'public-biography',
          });
        } else {
          walk(item.value, nextPath, pairIsResearchNote);
        }
      }
    } else if (isSeq(node)) {
      for (const [i, item] of node.items.entries()) {
        walk(item, `${currentPath}[${i}]`, inResearchNote);
      }
    }
  }

  walk(doc.contents, '', false);
  return { fields, errors: [] };
}

export function lintYamlBiographyProse(
  yamlText: string,
  relFile = '<input.yaml>',
  options: {
    readonly profile?: StyleAuditProfile | undefined;
    readonly config?: StyleAuditConfig | undefined;
    readonly includeQuotes?: boolean | undefined;
  } = {}
): StyleAuditFinding[] {
  const profile = options.profile ?? options.config?.profile ?? 'all';
  const includeQuotes = options.includeQuotes ?? options.config?.includeQuotes ?? false;
  const ruleSet = compileRuleSet(profile, options.config ?? {});
  const extracted = extractYamlProseFields(yamlText);
  const findings: StyleAuditFinding[] = [];

  for (const err of extracted.errors) {
    findings.push({
      rule: 'kinloom/yaml-parse-error',
      severity: 'error',
      file: relFile,
      line: err.line,
      column: 1,
      match: relFile,
      message: `Failed to parse YAML: ${err.message}`,
    });
  }

  for (const field of extracted.fields) {
    const lines = field.text.split(/\r?\n/);
    const activeLineFlags: boolean[] = new Array<boolean>(lines.length).fill(false);
    const proseLines: string[] = new Array<string>(lines.length).fill('');
    let activeFence: FenceState | null = null;

    for (const [idx, line] of lines.entries()) {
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
      activeLineFlags[idx] = true;
      proseLines[idx] = maskFootnoteCitations(maskLinkDestinations(maskInlineCode(line)));
    }

    const unquotedProseLines = includeQuotes ? proseLines : maskVerbatimQuotesInLines(proseLines);

    for (let idx = 0; idx < lines.length; idx += 1) {
      if (!activeLineFlags[idx]) {
        continue;
      }
      const lineNo = field.startLine + idx;
      const rawLine = lines[idx] ?? '';
      const proseLine = proseLines[idx] ?? '';
      const unquotedProseLine = unquotedProseLines[idx] ?? proseLine;
      applyProseRulesToLine(
        rawLine,
        proseLine,
        unquotedProseLine,
        relFile,
        lineNo,
        ruleSet,
        field.fieldPath,
        field.proseScope,
        findings
      );
    }
  }

  return findings;
}

export function checkMarkdownLinks(
  rootDir: string,
  relFiles: readonly string[],
  disabledRules: ReadonlySet<string> = new Set()
): StyleAuditFinding[] {
  const findings: StyleAuditFinding[] = [];
  const headingCache = new Map<string, Set<string>>();

  function getHeadings(absPath: string): Set<string> {
    let cached = headingCache.get(absPath);
    if (!cached) {
      cached = extractHeadingSlugs(fs.readFileSync(absPath, 'utf8'));
      headingCache.set(absPath, cached);
    }
    return cached;
  }

  for (const relFile of relFiles) {
    if (!relFile.toLowerCase().endsWith('.md')) {
      continue;
    }
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      continue;
    }

    const content = fs.readFileSync(absFile, 'utf8');
    const links = extractMarkdownLinks(content);

    for (const link of links) {
      const target = link.target;
      if (EXTERNAL_SCHEME_RE.test(target) || target.startsWith('//')) {
        continue;
      }

      const hashIdx = target.indexOf('#');
      const rawPath = hashIdx === -1 ? target : target.slice(0, hashIdx);
      const rawAnchor = hashIdx === -1 ? '' : target.slice(hashIdx + 1);
      const decodedPath = safeDecodeUri(rawPath.split('?')[0] ?? '');
      const decodedAnchor = safeDecodeUri(rawAnchor).trim().toLowerCase();

      const resolvedTarget =
        decodedPath.length === 0
          ? absFile
          : decodedPath.startsWith('/')
            ? path.join(rootDir, decodedPath.slice(1))
            : path.resolve(path.dirname(absFile), decodedPath);

      if (!fs.existsSync(resolvedTarget)) {
        if (!disabledRules.has('kinloom/broken-relative-link')) {
          findings.push({
            rule: 'kinloom/broken-relative-link',
            severity: 'error',
            file: relFile,
            line: link.line,
            match: target,
            message: `Broken link target '${target}' (resolved '${normalizePosix(path.relative(rootDir, resolvedTarget))}').`,
          });
        }
        continue;
      }

      if (
        decodedAnchor.length > 0 &&
        fs.statSync(resolvedTarget).isFile() &&
        resolvedTarget.toLowerCase().endsWith('.md') &&
        !disabledRules.has('kinloom/broken-heading-anchor')
      ) {
        const slugs = getHeadings(resolvedTarget);
        if (!slugs.has(decodedAnchor)) {
          findings.push({
            rule: 'kinloom/broken-heading-anchor',
            severity: 'error',
            file: relFile,
            line: link.line,
            match: `#${decodedAnchor}`,
            message: `Missing heading anchor '#${decodedAnchor}' in '${normalizePosix(path.relative(rootDir, resolvedTarget))}'.`,
          });
        }
      }
    }
  }

  return findings;
}

export function checkSyntheticEmailDomains(
  rootDir: string,
  relFiles: readonly string[],
  disabledRules: ReadonlySet<string> = new Set()
): StyleAuditFinding[] {
  if (disabledRules.has('kinloom/non-synthetic-email-domain')) {
    return [];
  }
  const findings: StyleAuditFinding[] = [];

  for (const relFile of relFiles) {
    if (!relFile.toLowerCase().endsWith('.md')) {
      continue;
    }
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      continue;
    }
    const lines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/);
    for (const [idx, line] of lines.entries()) {
      EMAIL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = EMAIL_RE.exec(line)) !== null) {
        const fullEmail = match[0];
        const domain = String(match[2]).toLowerCase();
        if (!ALLOWED_DOC_EMAIL_DOMAINS.has(domain)) {
          findings.push({
            rule: 'kinloom/non-synthetic-email-domain',
            severity: 'error',
            file: relFile,
            line: idx + 1,
            column: match.index + 1,
            match: fullEmail,
            message: `Email '${fullEmail}' uses disallowed domain '${domain}'. Use one of: ${[...ALLOWED_DOC_EMAIL_DOMAINS].join(', ')}.`,
          });
        }
      }
    }
  }

  return findings;
}

export function runStyleAuditEngine(options: StyleAuditOptions = {}): StyleAuditResult {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const loaded = options.config
    ? { config: options.config, configPath: options.configPath }
    : loadStyleAuditConfig(rootDir, options.configPath);

  const profile: StyleAuditProfile = options.profile ?? loaded.config.profile ?? 'all';
  const includeQuotes = options.includeQuotes ?? loaded.config.includeQuotes ?? false;
  const checkedFiles = discoverStyleAuditFiles(rootDir, { profile, paths: options.paths });
  const disabledRules = new Set<string>(loaded.config.disabledRules ?? []);
  const findings: StyleAuditFinding[] = [];

  for (const relFile of checkedFiles) {
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      findings.push({
        rule: 'kinloom/missing-file',
        severity: 'error',
        file: relFile,
        line: 1,
        column: 1,
        match: relFile,
        message: `Target file '${relFile}' does not exist.`,
      });
      continue;
    }

    const content = fs.readFileSync(absFile, 'utf8');
    const lower = relFile.toLowerCase();
    if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
      findings.push(
        ...lintYamlBiographyProse(content, relFile, { profile, config: loaded.config, includeQuotes })
      );
    } else {
      findings.push(
        ...lintMarkdownProse(content, relFile, { profile, config: loaded.config, includeQuotes })
      );
    }
  }

  if (options.checkLinks) {
    findings.push(...checkMarkdownLinks(rootDir, checkedFiles, disabledRules));
  }

  if (options.checkEmails) {
    findings.push(...checkSyntheticEmailDomains(rootDir, checkedFiles, disabledRules));
  }

  let errorCount = 0;
  let warningCount = 0;
  for (const f of findings) {
    if (f.severity === 'error') {
      errorCount += 1;
    } else {
      warningCount += 1;
    }
  }

  return {
    ok: findings.length === 0,
    profile,
    checkedFiles,
    findings,
    counts: {
      error: errorCount,
      warning: warningCount,
      total: findings.length,
    },
    ...(loaded.configPath ? { configPath: loaded.configPath } : {}),
  };
}

export function buildStyleAuditSarif(result: StyleAuditResult): StyleAuditSarifReport {
  const rulesMap = new Map<string, StyleAuditSarifRule>();
  const sarifResults: StyleAuditSarifResult[] = [];

  for (const finding of result.findings) {
    if (!rulesMap.has(finding.rule)) {
      rulesMap.set(finding.rule, {
        id: finding.rule,
        name: finding.rule,
        shortDescription: {
          text: RULE_DESCRIPTIONS[finding.rule] ?? finding.rule,
        },
        defaultConfiguration: {
          level: finding.severity,
        },
      });
    }

    const fp = crypto
      .createHash('sha256')
      .update([finding.rule, finding.file, finding.line, finding.fieldPath ?? '', finding.match].join('|'))
      .digest('hex')
      .slice(0, 32);

    sarifResults.push({
      ruleId: finding.rule,
      level: finding.severity,
      message: { text: finding.message },
      partialFingerprints: {
        primaryLocationLineHash: fp,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: finding.file },
            region: {
              startLine: finding.line,
              ...(finding.column !== undefined ? { startColumn: finding.column } : {}),
            },
          },
          ...(finding.fieldPath
            ? {
                logicalLocations: [
                  {
                    fullyQualifiedName: finding.fieldPath,
                    kind: 'yaml-field',
                  },
                ],
              }
            : {}),
        },
      ],
    });
  }

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'kinloom/style-audit',
            version: '1.0.0',
            informationUri: 'https://github.com/Tiberriver256/kinloom',
            rules: [...rulesMap.values()],
          },
        },
        results: sarifResults,
      },
    ],
  };
}

export function formatStyleAuditHuman(result: StyleAuditResult, reportOnly = false): string {
  if (result.ok) {
    return `Style audit PASSED (profile: ${result.profile}, ${result.checkedFiles.length} file(s), 0 findings).`;
  }

  const label = reportOnly ? 'REPORT' : 'FAILED';
  const lines: string[] = [
    `Style audit ${label} (profile: ${result.profile}, ${result.counts.total} finding(s): ${result.counts.error} error(s), ${result.counts.warning} warning(s) across ${result.checkedFiles.length} file(s)):`,
    '',
  ];

  const byFile = new Map<string, StyleAuditFinding[]>();
  for (const f of result.findings) {
    const list = byFile.get(f.file) ?? [];
    list.push(f);
    byFile.set(f.file, list);
  }

  for (const [file, fileFindings] of byFile) {
    lines.push(`${file} (${fileFindings.length}):`);
    for (const f of fileFindings) {
      const fieldSuffix = f.fieldPath ? ` (${f.fieldPath})` : '';
      lines.push(`  [${f.severity.toUpperCase()}][${f.rule}] line ${f.line}${fieldSuffix}: ${f.message}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

const VALE_INI_CONTENT = `StylesPath = .vale/styles

MinAlertLevel = suggestion

Vocab = Kinloom

# Optional upstream style packages (install via \`vale sync\` when online):
# Packages = Microsoft, alex

[*.md]
BasedOnStyles = Kinloom
IgnoredScopes = code, tt
SkippedScopes = script, style, pre, figure
`;

const VALE_FILES: Readonly<Record<string, string>> = {
  '.vale.ini': VALE_INI_CONTENT,
  '.vale/styles/Kinloom/Anthropomorphism.yml': `extends: existence
message: "Describe system mechanics objectively instead of anthropomorphizing ('%s')."
ignorecase: true
level: warning
tokens:
  - '(?:Kinloom|the (?:system|app|application|compiler|parser|filter|privacy filter|worker|CLI))\\s+(?:thinks|knows|wants|decides|tries|believes|remembers|understands|feels)'
`,
  '.vale/styles/Kinloom/GenealogyTerminology.yml': `extends: substitution
message: "Use GPS 3-layer source terminology ('%s') instead of '%s'."
ignorecase: true
level: warning
swap:
  primary sources?: original source (or primary information)
  secondary sources?: derivative source or authored work (or secondary information)
`,
  '.vale/styles/Kinloom/InclusiveLanguage.yml': `extends: substitution
message: "Use '%s' instead of '%s' for inclusive, bias-free language."
ignorecase: true
level: error
action:
  name: replace
swap:
  whitelist: allowlist
  whitelisted: allowlisted
  whitelisting: allowlisting
  blacklist: denylist
  blacklisted: denylisted
  blacklisting: denylisting
  sanity[- ]check: verification check
  (?:the )?elderly: older adults
  senior citizens?: older adults
  wheelchair[- ]bound: uses a wheelchair
`,
  '.vale/styles/Kinloom/InputNeutralUI.yml': `extends: substitution
message: "Use input-neutral UI phrasing ('%s') instead of '%s'."
ignorecase: true
level: warning
action:
  name: replace
swap:
  click on: select
  tap on: select
  type into: enter in
  click here: descriptive link text
`,
  '.vale/styles/Kinloom/MinimizingWords.yml': `extends: existence
message: "Avoid minimizing word '%s'; state the step directly without assuming difficulty."
ignorecase: true
level: warning
tokens:
  - simply
  - easily
  - just
  - quick
  - quickly
  - obviously
  - trivial
  - trivially
`,
  '.vale/styles/config/vocabularies/Kinloom/accept.txt': `Kinloom
EDTF
GEDCOM
GEDZip
Wrangler
Cloudflare
Miniflare
D1
R2
Diátaxis
XState
Biome
Vitest
TSDoc
ANSEL
SCHMA
MapLibre
Playwright
SQLite
CTRT
MCP
YAML
WebVTT
`,
  '.vale/styles/config/vocabularies/Kinloom/reject.txt': `whitelist
blacklist
sanity-check
sanity check
simply
easily
obviously
trivial
`,
};

export function initValeConfig(outDir: string, options: InitValeOptions = {}): InitValeResult {
  const resolvedOut = path.resolve(outDir);
  const force = Boolean(options.force);
  const written: string[] = [];
  const skipped: string[] = [];

  for (const [relPath, content] of Object.entries(VALE_FILES)) {
    const absPath = path.join(resolvedOut, relPath);
    if (fs.existsSync(absPath) && !force) {
      skipped.push(relPath);
      continue;
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
    written.push(relPath);
  }

  return {
    ok: true,
    outDir: resolvedOut,
    written,
    skipped,
  };
}
