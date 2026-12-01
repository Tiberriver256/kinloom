/**
 * Fast YAML-only regex grep across local `<repo>/data/*.yaml` files.
 *
 * Living-person privacy-filter state: `raw`.
 * This scanner reads raw local `data/*.yaml` files directly without running the
 * `@kinloom/core` living-person redaction filter or Zod schema parsers so local
 * private-archive searches stay sub-100ms. Every JSON report explicitly stamps
 * `privacyFilter: 'raw'` to document this state.
 */

import fs from 'node:fs';
import path from 'node:path';
import { CliValidationError } from '../../../errors.js';
import type { QueryGrepMatch, QueryGrepOptions, QueryGrepReport, QueryGrepResult } from './types.js';

export type { QueryGrepMatch, QueryGrepOptions, QueryGrepReport, QueryGrepResult } from './types.js';

const MAX_EXCERPT_LENGTH = 160;
const BLOCK_SCALAR_HEADER_RE = /^[|>](?:[+-]\d?|\d[+-]?)?(?:\s+#.*)?$/;
const YAML_EXTENSION_RE = /\.ya?ml$/i;

interface ResolvedYamlFile {
  readonly relativePath: string;
  readonly absolutePath: string;
}

interface FieldFrame {
  readonly indent: number;
  readonly key: string;
  readonly hasInlineValue: boolean;
}

interface BlockScalarState {
  readonly keyIndent: number;
  readonly field: string | null;
}

interface MutableGrepMatch {
  readonly file: string;
  readonly line: number;
  entityId: string | null;
  readonly field: string | null;
  readonly excerpt: string;
}

interface ParsedYamlKey {
  readonly key: string;
  readonly value: string;
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compileQueryGrepRegex(pattern: string, ignoreCase: boolean): RegExp {
  if (pattern.trim().length === 0) {
    throw new CliValidationError('Option `--grep` requires a non-empty regular expression pattern.');
  }
  try {
    return new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CliValidationError(`Invalid \`--grep\` regular expression '${pattern}': ${detail}`);
  }
}

export function parseQueryGrepFilesCsv(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new CliValidationError('Option `--files` must specify at least one YAML file under data/.');
  }
  return parts;
}

function validateGrepLimit(limit: number | undefined): number | null {
  if (limit === undefined) {
    return null;
  }
  if (!Number.isInteger(limit) || limit < 0) {
    throw new CliValidationError('Option `--limit` must be a non-negative integer.');
  }
  return limit === 0 ? null : limit;
}

function isPathStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveRequestedYamlEntry(rawEntry: string, dataDir: string, realDataDir: string): ResolvedYamlFile {
  const trimmed = rawEntry.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) {
    throw new CliValidationError(`Invalid YAML file specification '${rawEntry}' in \`--files\`.`);
  }
  const posixNormalized = trimmed.replaceAll('\\', '/');
  if (path.isAbsolute(trimmed) || posixNormalized.startsWith('/')) {
    throw new CliValidationError(
      `Path '${rawEntry}' in \`--files\` must be a relative path inside data/ (path traversal is not allowed).`
    );
  }
  const rawSegments = posixNormalized.split('/');
  if (rawSegments.some((segment) => segment === '..')) {
    throw new CliValidationError(
      `Path '${rawEntry}' in \`--files\` escapes data/ (path traversal is not allowed).`
    );
  }

  let relToData = posixNormalized;
  while (relToData.startsWith('./')) {
    relToData = relToData.slice(2);
  }
  if (relToData.startsWith('data/')) {
    relToData = relToData.slice('data/'.length);
  }
  relToData = relToData.replace(/\/+$/, '');
  if (relToData.length === 0) {
    throw new CliValidationError(`Invalid YAML file specification '${rawEntry}' in \`--files\`.`);
  }

  const ext = path.posix.extname(relToData).toLowerCase();
  let candidates: readonly string[];
  if (ext === '.yaml' || ext === '.yml') {
    candidates = [relToData];
  } else if (ext === '') {
    candidates = [`${relToData}.yaml`, `${relToData}.yml`];
  } else {
    throw new CliValidationError(
      `Option \`--files\` only supports .yaml/.yml files under data/ (got '${rawEntry}').`
    );
  }

  for (const candidate of candidates) {
    const absPath = path.resolve(dataDir, candidate);
    if (!isPathStrictlyInside(dataDir, absPath)) {
      throw new CliValidationError(
        `Path '${rawEntry}' in \`--files\` escapes data/ (path traversal is not allowed).`
      );
    }
    let stats: fs.Stats | null = null;
    try {
      stats = fs.statSync(absPath);
    } catch {
      stats = null;
    }
    if (stats?.isFile()) {
      const realAbsPath = fs.realpathSync(absPath);
      if (!isPathStrictlyInside(realDataDir, realAbsPath)) {
        throw new CliValidationError(
          `Path '${rawEntry}' in \`--files\` resolves outside data/ (path traversal is not allowed).`
        );
      }
      return {
        relativePath: `data/${candidate}`,
        absolutePath: absPath,
      };
    }
  }

  throw new CliValidationError(`Requested YAML file not found under data/: data/${candidates[0]}`);
}

function resolveGrepYamlFiles(
  repoDir: string,
  requestedFiles: readonly string[] | undefined
): ResolvedYamlFile[] {
  const dataDir = path.join(repoDir, 'data');
  let dataStats: fs.Stats;
  try {
    dataStats = fs.statSync(dataDir);
  } catch {
    throw new CliValidationError(`Data directory not found: ${dataDir}`);
  }
  if (!dataStats.isDirectory()) {
    throw new CliValidationError(`Data path is not a directory: ${dataDir}`);
  }

  const realDataDir = fs.realpathSync(dataDir);

  if (requestedFiles === undefined) {
    const names = fs
      .readdirSync(dataDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && YAML_EXTENSION_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareLex);

    return names.map((name) => ({
      relativePath: `data/${name}`,
      absolutePath: path.join(dataDir, name),
    }));
  }

  if (requestedFiles.length === 0) {
    throw new CliValidationError('Option `--files` must specify at least one YAML file under data/.');
  }

  const resolved: ResolvedYamlFile[] = [];
  const seen = new Set<string>();
  for (const rawEntry of requestedFiles) {
    const file = resolveRequestedYamlEntry(rawEntry, dataDir, realDataDir);
    if (!seen.has(file.relativePath)) {
      seen.add(file.relativePath);
      resolved.push(file);
    }
  }
  return resolved;
}

function countLeadingSpaces(line: string): number {
  let indent = 0;
  while (indent < line.length && line.charCodeAt(indent) === 32) {
    indent += 1;
  }
  return indent;
}

function parseYamlMappingKey(text: string): ParsedYamlKey | null {
  if (text.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)+)"\s*:(?:\s+(.*)|\s*)$/.exec(text);
    if (!match) {
      return null;
    }
    const key = match[1] ?? '';
    const value = (match[2] ?? '').trim();
    return key.length > 0 ? { key, value } : null;
  }
  if (text.startsWith("'")) {
    const match = /^'((?:[^']|'')+)'\s*:(?:\s+(.*)|\s*)$/.exec(text);
    if (!match) {
      return null;
    }
    const key = (match[1] ?? '').replace(/''/g, "'");
    const value = (match[2] ?? '').trim();
    return key.length > 0 ? { key, value } : null;
  }
  const match = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:(?:\s+(.*)|\s*)$/.exec(text);
  if (!match) {
    return null;
  }
  const key = match[1] ?? '';
  const value = (match[2] ?? '').trim();
  return key.length > 0 ? { key, value } : null;
}

function isEmptyOrCommentValue(value: string): boolean {
  return value.length === 0 || value.startsWith('#');
}

function parseYamlScalarValue(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(trimmed);
    if (match) {
      const inner = (match[1] ?? '').trim();
      return inner.length > 0 ? inner : null;
    }
  }
  if (trimmed.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(trimmed);
    if (match) {
      const inner = (match[1] ?? '').replace(/''/g, "'").trim();
      return inner.length > 0 ? inner : null;
    }
  }
  const withoutComment = trimmed.replace(/\s+#.*$/, '').trim();
  if (
    withoutComment.length === 0 ||
    withoutComment === 'null' ||
    withoutComment === '~' ||
    BLOCK_SCALAR_HEADER_RE.test(withoutComment)
  ) {
    return null;
  }
  return withoutComment;
}

function formatFieldPath(stack: readonly FieldFrame[]): string | null {
  if (stack.length === 0) {
    return null;
  }
  return stack.map((frame) => frame.key).join('.');
}

function popFramesToIndent(stack: FieldFrame[], targetIndent: number, strictGreater: boolean): void {
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (!top) {
      break;
    }
    if (strictGreater ? top.indent > targetIndent : top.indent >= targetIndent) {
      stack.pop();
    } else {
      break;
    }
  }
}

export function buildGrepExcerpt(rawLine: string, regex: RegExp, maxLength = MAX_EXCERPT_LENGTH): string {
  const trimmed = rawLine.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  const match = regex.exec(trimmed);
  if (!match) {
    return `${trimmed.slice(0, maxLength - 3)}...`;
  }
  const matchStart = match.index;
  const matchLen = Math.max(match[0].length, 1);

  if (matchStart + matchLen <= maxLength - 3) {
    return `${trimmed.slice(0, maxLength - 3)}...`;
  }
  if (trimmed.length - matchStart <= maxLength - 3) {
    return `...${trimmed.slice(trimmed.length - (maxLength - 3))}`;
  }

  const windowLen = Math.max(1, maxLength - 6);
  const idealStart = matchStart - Math.floor((windowLen - Math.min(matchLen, windowLen)) / 2);
  const start = Math.max(0, Math.min(trimmed.length - windowLen, idealStart));
  const end = Math.min(trimmed.length, start + windowLen);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < trimmed.length ? '...' : '';
  return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

/**
 * Single-pass YAML-aware line scanner that maps matching lines to their
 * enclosing YAML entity ID (`id:`) and field path without full YAML parsing.
 */
export function grepYamlText(
  file: string,
  content: string,
  regex: RegExp,
  options?: { readonly maxMatches?: number | null | undefined }
): { readonly matches: readonly QueryGrepMatch[]; readonly totalMatches: number } {
  const maxMatches = options?.maxMatches ?? null;
  const lines = content.split(/\r?\n/);

  if (maxMatches === 0) {
    let totalMatches = 0;
    for (const line of lines) {
      if (regex.test(line)) {
        totalMatches += 1;
      }
    }
    return { matches: [], totalMatches };
  }

  const matches: MutableGrepMatch[] = [];
  let totalMatches = 0;

  let entityListIndent: number | null = null;
  let inEntityRecord = false;
  let currentEntityId: string | null = null;
  let pendingMatches: MutableGrepMatch[] = [];
  let blockScalar: BlockScalarState | null = null;
  const fieldStack: FieldFrame[] = [];

  const recordMatchIfMatched = (lineNumber: number, rawLine: string, field: string | null): void => {
    if (!regex.test(rawLine)) {
      return;
    }
    totalMatches += 1;
    if (maxMatches !== null && matches.length >= maxMatches) {
      return;
    }
    const entry: MutableGrepMatch = {
      file,
      line: lineNumber,
      entityId: currentEntityId,
      field,
      excerpt: buildGrepExcerpt(rawLine, regex),
    };
    matches.push(entry);
    if (inEntityRecord && currentEntityId === null) {
      pendingMatches.push(entry);
    }
  };

  const assignEntityIdIfTopLevel = (key: string, rawValue: string): void => {
    if (!inEntityRecord || fieldStack.length !== 1 || key !== 'id') {
      return;
    }
    const parsedId = parseYamlScalarValue(rawValue);
    if (parsedId === null) {
      return;
    }
    currentEntityId = parsedId;
    if (pendingMatches.length > 0) {
      for (const pending of pendingMatches) {
        pending.entityId = parsedId;
      }
      pendingMatches = [];
    }
  };

  const startNewEntity = (dashIndent: number): void => {
    entityListIndent = dashIndent;
    inEntityRecord = true;
    currentEntityId = null;
    pendingMatches = [];
    fieldStack.length = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    const lineNumber = index + 1;
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      recordMatchIfMatched(
        lineNumber,
        rawLine,
        blockScalar ? blockScalar.field : formatFieldPath(fieldStack)
      );
      continue;
    }

    const indent = countLeadingSpaces(rawLine);

    if (blockScalar !== null) {
      if (indent > blockScalar.keyIndent) {
        recordMatchIfMatched(lineNumber, rawLine, blockScalar.field);
        continue;
      }
      blockScalar = null;
    }

    if (trimmed.startsWith('#')) {
      recordMatchIfMatched(lineNumber, rawLine, null);
      continue;
    }

    if (indent === 0 && (trimmed === '---' || trimmed === '...')) {
      entityListIndent = null;
      inEntityRecord = false;
      currentEntityId = null;
      pendingMatches = [];
      fieldStack.length = 0;
      recordMatchIfMatched(lineNumber, rawLine, null);
      continue;
    }

    const isListItem = trimmed === '-' || trimmed.startsWith('- ');
    if (isListItem) {
      const restRaw = rawLine.slice(indent + 1);
      const restLeadingSpaces = countLeadingSpaces(restRaw);
      const afterDashText = restRaw.slice(restLeadingSpaces).trim();
      const afterDashColumn = indent + 1 + restLeadingSpaces;
      const parsedAfterDash = afterDashText.length > 0 ? parseYamlMappingKey(afterDashText) : null;

      const isRootWrappedEntityStart =
        entityListIndent === null &&
        indent > 0 &&
        fieldStack.length === 1 &&
        (fieldStack[0]?.indent ?? -1) === 0 &&
        !(fieldStack[0]?.hasInlineValue ?? true) &&
        (parsedAfterDash !== null || afterDashText.length === 0);

      const isTopLevelEntityStart =
        (entityListIndent === null && indent === 0) ||
        (entityListIndent !== null && indent === entityListIndent);

      if (isTopLevelEntityStart || isRootWrappedEntityStart) {
        startNewEntity(indent);
        if (parsedAfterDash) {
          const isBlockHeader = BLOCK_SCALAR_HEADER_RE.test(parsedAfterDash.value);
          const hasInlineValue = !isEmptyOrCommentValue(parsedAfterDash.value) && !isBlockHeader;
          fieldStack.push({
            indent: afterDashColumn,
            key: parsedAfterDash.key,
            hasInlineValue,
          });
          assignEntityIdIfTopLevel(parsedAfterDash.key, parsedAfterDash.value);
          const field = formatFieldPath(fieldStack);
          if (isBlockHeader) {
            blockScalar = { keyIndent: afterDashColumn, field };
          }
          recordMatchIfMatched(lineNumber, rawLine, field);
        } else {
          if (BLOCK_SCALAR_HEADER_RE.test(afterDashText)) {
            blockScalar = { keyIndent: indent, field: null };
          }
          recordMatchIfMatched(lineNumber, rawLine, null);
        }
        continue;
      }

      // Nested list item inside an entity or root mapping
      popFramesToIndent(fieldStack, indent, true);
      if (parsedAfterDash) {
        const isBlockHeader = BLOCK_SCALAR_HEADER_RE.test(parsedAfterDash.value);
        const hasInlineValue = !isEmptyOrCommentValue(parsedAfterDash.value) && !isBlockHeader;
        fieldStack.push({
          indent: afterDashColumn,
          key: parsedAfterDash.key,
          hasInlineValue,
        });
        const field = formatFieldPath(fieldStack);
        if (isBlockHeader) {
          blockScalar = { keyIndent: afterDashColumn, field };
        }
        recordMatchIfMatched(lineNumber, rawLine, field);
      } else {
        const field = formatFieldPath(fieldStack);
        if (BLOCK_SCALAR_HEADER_RE.test(afterDashText)) {
          blockScalar = { keyIndent: indent, field };
        }
        recordMatchIfMatched(lineNumber, rawLine, field);
      }
      continue;
    }

    // A non-list line dedented before an active wrapped entity list closes that entity section.
    if (entityListIndent !== null && indent < entityListIndent) {
      entityListIndent = null;
      inEntityRecord = false;
      currentEntityId = null;
      pendingMatches = [];
      fieldStack.length = 0;
    }

    // Continuation line of an inline scalar value cannot introduce a child mapping key.
    const topFrame = fieldStack[fieldStack.length - 1];
    const isScalarContinuation = Boolean(topFrame?.hasInlineValue) && indent > (topFrame?.indent ?? -1);
    const parsedKey = isScalarContinuation ? null : parseYamlMappingKey(trimmed);

    if (parsedKey) {
      popFramesToIndent(fieldStack, indent, false);
      const isBlockHeader = BLOCK_SCALAR_HEADER_RE.test(parsedKey.value);
      const hasInlineValue = !isEmptyOrCommentValue(parsedKey.value) && !isBlockHeader;
      fieldStack.push({
        indent,
        key: parsedKey.key,
        hasInlineValue,
      });
      assignEntityIdIfTopLevel(parsedKey.key, parsedKey.value);
      const field = formatFieldPath(fieldStack);
      if (isBlockHeader) {
        blockScalar = { keyIndent: indent, field };
      }
      recordMatchIfMatched(lineNumber, rawLine, field);
      continue;
    }

    recordMatchIfMatched(lineNumber, rawLine, formatFieldPath(fieldStack));
  }

  return { matches, totalMatches };
}

export function formatQueryGrepTextReport(report: QueryGrepReport): string {
  const flags = report.ignoreCase ? 'i' : '';
  const matchWord = report.count === 1 ? 'match' : 'matches';
  const fileWord = report.files.length === 1 ? 'file' : 'files';
  const lines: string[] = [
    `Grep /${report.pattern}/${flags} in ${report.repo} (${report.count} ${matchWord} across ${report.files.length} YAML ${fileWord})`,
  ];

  if (report.count === 0) {
    lines.push('  (no matches)');
    return `${lines.join('\n')}\n`;
  }

  for (const match of report.matches) {
    lines.push(
      `${match.file}:${match.line}  [${match.entityId ?? '-'}]  ${match.field ?? '-'}: ${match.excerpt}`
    );
  }

  if (report.truncated) {
    const shownLimit = report.limit ?? report.count;
    lines.push(`... truncated at --limit ${shownLimit} (${report.totalMatches} total matches)`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Run a fast YAML-only regex search over raw local `<repo>/data/*.yaml` files.
 *
 * Living-person privacy-filter state: `raw` (does not apply `@kinloom/core`
 * living-person redaction; intended for local private archive inspection).
 */
export function runQueryGrepCommand(options: QueryGrepOptions): QueryGrepResult {
  const ignoreCase = Boolean(options.ignoreCase);
  const regex = compileQueryGrepRegex(options.pattern, ignoreCase);
  const effectiveLimit = validateGrepLimit(options.limit);
  const repoDir = path.resolve(options.repoDir ?? process.cwd());
  const resolvedFiles = resolveGrepYamlFiles(repoDir, options.files);

  const allMatches: QueryGrepMatch[] = [];
  let totalMatches = 0;

  for (const file of resolvedFiles) {
    const content = fs.readFileSync(file.absolutePath, 'utf8');
    const remaining = effectiveLimit === null ? null : Math.max(0, effectiveLimit - allMatches.length);
    const scanned = grepYamlText(file.relativePath, content, regex, { maxMatches: remaining });
    totalMatches += scanned.totalMatches;
    for (const match of scanned.matches) {
      allMatches.push(match);
    }
  }

  const report: QueryGrepReport = {
    ok: true,
    target: 'grep',
    repo: repoDir,
    privacyFilter: 'raw',
    pattern: options.pattern,
    ignoreCase,
    files: resolvedFiles.map((file) => file.relativePath),
    limit: effectiveLimit,
    totalMatches,
    truncated: totalMatches > allMatches.length,
    count: allMatches.length,
    matches: allMatches,
  };

  const rendered = options.json ? `${JSON.stringify(report, null, 2)}\n` : formatQueryGrepTextReport(report);

  return { ...report, rendered };
}
