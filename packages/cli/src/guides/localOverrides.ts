import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CliValidationError } from '../errors.js';
import { renderEmbeddedGuide, resolveEmbeddedGuide } from './index.js';
import type { EmbeddedGuide } from './types.js';

export const DEFAULT_LOCAL_GUIDES_DIR = '.kinloom/guides';
export const DEFAULT_STYLE_CONFIG_FILENAME = 'style-audit.json';

const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const MAX_DIFF_PREVIEW_LINES = 40;
const MAX_LCS_CELLS = 250_000;

export interface ResolveGuideWithLocalOverrideOptions {
  readonly builtin?: boolean;
  readonly overridesDir?: string;
  readonly includeFooter?: boolean;
}

export interface ResolvedGuideWithOverride {
  readonly content: string;
  readonly source: 'builtin' | 'local';
  readonly localPath?: string;
  readonly guideId?: string;
  readonly subguideKey?: string;
}

export interface ExportGuidesOptions {
  readonly guides: readonly EmbeddedGuide[];
  readonly cwd: string;
  readonly outDir?: string;
  readonly force?: boolean;
  readonly includeStyleConfig?: boolean;
}

export interface ExportGuidesResult {
  readonly written: string[];
  readonly skipped: string[];
  readonly outDir: string;
}

export type LocalGuideDiffStatus = 'missing' | 'identical' | 'modified';

export interface LocalGuideDiffResult {
  readonly status: LocalGuideDiffStatus;
  readonly localPath: string;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly preview: string[];
}

export interface EnsureEditableLocalGuideResult {
  readonly localPath: string;
  readonly created: boolean;
}

export interface StyleAuditStarterConfig {
  readonly $schema: string;
  readonly description: string;
  readonly profile: string;
  readonly disabledRules: readonly string[];
  readonly acceptTerms: readonly string[];
  readonly forbidTerms: readonly string[];
}

function resolveOverridesBaseDir(cwd: string, overridesDir?: string): string {
  const dir = overridesDir ?? DEFAULT_LOCAL_GUIDES_DIR;
  if (dir.trim().length === 0) {
    throw new CliValidationError('Local guides directory must not be empty.');
  }
  return path.resolve(cwd, dir);
}

function validateTopicSegment(segment: string, topic: string): string {
  if (!segment || segment === '.' || segment === '..' || segment.includes('..')) {
    throw new CliValidationError(`Invalid guide topic '${topic}': path traversal segments are not allowed.`);
  }
  if (!SAFE_SEGMENT_PATTERN.test(segment)) {
    throw new CliValidationError(
      `Invalid guide topic '${topic}': segment '${segment}' contains unsupported characters.`
    );
  }
  return segment.toLowerCase();
}

function parseTopicSegments(topic: string): readonly [string] | readonly [string, string] {
  const raw = topic.trim();
  if (!raw) {
    throw new CliValidationError('Guide topic must not be empty.');
  }

  if (
    raw.includes('\0') ||
    raw.includes('\\') ||
    raw.startsWith('/') ||
    raw.endsWith('/') ||
    /^[a-zA-Z]:/.test(raw)
  ) {
    throw new CliValidationError(
      `Invalid guide topic '${topic}': absolute paths, backslashes, and path traversal are not allowed.`
    );
  }

  const segments = raw.split('/');
  if (segments.length > 2) {
    throw new CliValidationError(
      `Invalid guide topic '${topic}': expected '<guide>' or '<guide>/<subguide>'.`
    );
  }

  const first = validateTopicSegment(segments[0] ?? '', topic);
  if (segments.length === 1) {
    return [first];
  }
  const second = validateTopicSegment(segments[1] ?? '', topic);
  return [first, second];
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function getCanonicalTopic(topic: string): string | undefined {
  const resolved = resolveEmbeddedGuide(topic);
  if (!resolved) {
    return undefined;
  }
  return resolved.subguideKey !== undefined
    ? `${resolved.guide.command}/${resolved.subguideKey}`
    : resolved.guide.command;
}

function findExistingLocalGuidePath(topic: string, cwd: string, overridesDir?: string): string | undefined {
  const exactPath = getLocalGuidePath(topic, cwd, overridesDir);
  if (isExistingFile(exactPath)) {
    return exactPath;
  }

  const canonicalTopic = getCanonicalTopic(topic);
  if (canonicalTopic !== undefined) {
    const canonicalPath = getLocalGuidePath(canonicalTopic, cwd, overridesDir);
    if (canonicalPath !== exactPath && isExistingFile(canonicalPath)) {
      return canonicalPath;
    }
  }

  return undefined;
}

function normalizeMarkdownLines(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  if (normalized.length === 0) {
    return [];
  }
  return normalized.split('\n');
}

interface LineDiffOp {
  readonly kind: 'add' | 'remove';
  readonly line: string;
}

function computeLineDiff(before: readonly string[], after: readonly string[]): LineDiffOp[] {
  let prefix = 0;
  const minLength = Math.min(before.length, after.length);
  while (prefix < minLength && before[prefix] === after[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLength - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const beforeMid = before.slice(prefix, before.length - suffix);
  const afterMid = after.slice(prefix, after.length - suffix);

  const ops: LineDiffOp[] = [];
  const m = beforeMid.length;
  const n = afterMid.length;

  if (m === 0) {
    for (const line of afterMid) {
      ops.push({ kind: 'add', line });
    }
    return ops;
  }

  if (n === 0) {
    for (const line of beforeMid) {
      ops.push({ kind: 'remove', line });
    }
    return ops;
  }

  if (m * n > MAX_LCS_CELLS) {
    for (const line of beforeMid) {
      ops.push({ kind: 'remove', line });
    }
    for (const line of afterMid) {
      ops.push({ kind: 'add', line });
    }
    return ops;
  }

  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (beforeMid[i] === afterMid[j]) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        dp[rowOffset + j] = Math.max(dp[nextRowOffset + j] ?? 0, dp[rowOffset + j + 1] ?? 0);
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const left = beforeMid[i] ?? '';
    const right = afterMid[j] ?? '';
    if (left === right) {
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
      ops.push({ kind: 'remove', line: left });
      i += 1;
    } else {
      ops.push({ kind: 'add', line: right });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ kind: 'remove', line: beforeMid[i] ?? '' });
    i += 1;
  }
  while (j < n) {
    ops.push({ kind: 'add', line: afterMid[j] ?? '' });
    j += 1;
  }

  return ops;
}

function buildStarterStyleConfig(): StyleAuditStarterConfig {
  return {
    $schema: 'https://kinloom.org/schemas/style-audit.v1.json',
    description:
      'Local Kinloom style-audit configuration for plugin authors and biographers. Customize the active profile, disable built-in rules, accept project-specific terms, or forbid deprecated terminology.',
    profile: 'default',
    disabledRules: [],
    acceptTerms: [],
    forbidTerms: [],
  };
}

export function getLocalGuidePath(topic: string, cwd: string, overridesDir?: string): string {
  const baseDir = resolveOverridesBaseDir(cwd, overridesDir);
  const segments = parseTopicSegments(topic);
  const relativeFile =
    segments.length === 1 ? `${segments[0]}.md` : path.join(segments[0], `${segments[1]}.md`);
  return path.resolve(baseDir, relativeFile);
}

export function hasLocalGuideOverride(topic: string, cwd: string, overridesDir?: string): boolean {
  return findExistingLocalGuidePath(topic, cwd, overridesDir) !== undefined;
}

export function resolveGuideWithLocalOverride(
  topic: string,
  cwd: string,
  options?: ResolveGuideWithLocalOverrideOptions
): ResolvedGuideWithOverride | undefined {
  const useBuiltin = options?.builtin ?? false;
  const includeFooter = options?.includeFooter ?? true;
  const resolvedEmbedded = resolveEmbeddedGuide(topic);

  if (!useBuiltin) {
    const existingLocalPath = findExistingLocalGuidePath(topic, cwd, options?.overridesDir);
    if (existingLocalPath !== undefined) {
      const rawContent = readFileSync(existingLocalPath, 'utf8');
      const relPath = toPosixPath(path.relative(cwd, existingLocalPath));
      const content = includeFooter
        ? `${rawContent.trimEnd()}\n\n---\nSource: ${relPath} (local override; pass --builtin to view the bundled default)`
        : rawContent;

      return {
        content,
        source: 'local',
        localPath: existingLocalPath,
        ...(resolvedEmbedded !== undefined ? { guideId: resolvedEmbedded.guide.id } : {}),
        ...(resolvedEmbedded?.subguideKey !== undefined ? { subguideKey: resolvedEmbedded.subguideKey } : {}),
      };
    }
  }

  if (!resolvedEmbedded) {
    return undefined;
  }

  const content = renderEmbeddedGuide(topic, { includeFooter });
  return {
    content,
    source: 'builtin',
    guideId: resolvedEmbedded.guide.id,
    ...(resolvedEmbedded.subguideKey !== undefined ? { subguideKey: resolvedEmbedded.subguideKey } : {}),
  };
}

export function exportGuidesToDirectory(options: ExportGuidesOptions): ExportGuidesResult {
  const outDir = resolveOverridesBaseDir(options.cwd, options.outDir);
  const force = options.force ?? false;
  const written: string[] = [];
  const skipped: string[] = [];

  mkdirSync(outDir, { recursive: true });

  const writeOrSkip = (filePath: string, content: string): void => {
    if (!force && isExistingFile(filePath)) {
      skipped.push(filePath);
      return;
    }
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
    written.push(filePath);
  };

  for (const guide of options.guides) {
    const guidePath = getLocalGuidePath(guide.command, options.cwd, outDir);
    writeOrSkip(guidePath, `${guide.body.trimEnd()}\n`);

    if (guide.subguides) {
      for (const [subKey, subBody] of Object.entries(guide.subguides)) {
        const subguidePath = getLocalGuidePath(`${guide.command}/${subKey}`, options.cwd, outDir);
        writeOrSkip(subguidePath, `${subBody.trimEnd()}\n`);
      }
    }
  }

  if (options.includeStyleConfig) {
    const styleConfigPath = path.resolve(options.cwd, '.kinloom', DEFAULT_STYLE_CONFIG_FILENAME);
    const starterJson = `${JSON.stringify(buildStarterStyleConfig(), null, 2)}\n`;
    writeOrSkip(styleConfigPath, starterJson);
  }

  return {
    written,
    skipped,
    outDir,
  };
}

export function diffLocalGuide(topic: string, cwd: string, overridesDir?: string): LocalGuideDiffResult {
  // Validate topic up front so path traversal always throws CliValidationError.
  const exactPath = getLocalGuidePath(topic, cwd, overridesDir);
  const resolvedEmbedded = resolveEmbeddedGuide(topic);
  if (!resolvedEmbedded) {
    throw new CliValidationError(`Unknown bundled guide topic: '${topic}'.`);
  }

  const canonicalTopic =
    resolvedEmbedded.subguideKey !== undefined
      ? `${resolvedEmbedded.guide.command}/${resolvedEmbedded.subguideKey}`
      : resolvedEmbedded.guide.command;
  const canonicalPath = getLocalGuidePath(canonicalTopic, cwd, overridesDir);
  const existingPath = isExistingFile(exactPath)
    ? exactPath
    : isExistingFile(canonicalPath)
      ? canonicalPath
      : undefined;

  if (existingPath === undefined) {
    return {
      status: 'missing',
      localPath: canonicalPath,
      addedLines: 0,
      removedLines: 0,
      preview: [],
    };
  }

  const localRaw = readFileSync(existingPath, 'utf8');
  const bundledLines = normalizeMarkdownLines(resolvedEmbedded.content);
  const localLines = normalizeMarkdownLines(localRaw);

  const diffOps = computeLineDiff(bundledLines, localLines);
  let addedLines = 0;
  let removedLines = 0;
  const changedPreview: string[] = [];

  for (const op of diffOps) {
    if (op.kind === 'add') {
      addedLines += 1;
      changedPreview.push(`+ ${op.line}`);
    } else {
      removedLines += 1;
      changedPreview.push(`- ${op.line}`);
    }
  }

  if (addedLines === 0 && removedLines === 0) {
    return {
      status: 'identical',
      localPath: existingPath,
      addedLines: 0,
      removedLines: 0,
      preview: [],
    };
  }

  const preview =
    changedPreview.length > MAX_DIFF_PREVIEW_LINES
      ? [
          ...changedPreview.slice(0, MAX_DIFF_PREVIEW_LINES),
          `... (${changedPreview.length - MAX_DIFF_PREVIEW_LINES} more diff lines omitted)`,
        ]
      : changedPreview;

  return {
    status: 'modified',
    localPath: existingPath,
    addedLines,
    removedLines,
    preview,
  };
}

export function ensureEditableLocalGuide(
  topic: string,
  cwd: string,
  overridesDir?: string
): EnsureEditableLocalGuideResult {
  // Validate topic up front so path traversal always throws CliValidationError.
  getLocalGuidePath(topic, cwd, overridesDir);

  const existingPath = findExistingLocalGuidePath(topic, cwd, overridesDir);
  if (existingPath !== undefined) {
    return {
      localPath: existingPath,
      created: false,
    };
  }

  const resolvedEmbedded = resolveEmbeddedGuide(topic);
  if (!resolvedEmbedded) {
    throw new CliValidationError(`Unknown guide topic: '${topic}'.`);
  }

  const canonicalTopic =
    resolvedEmbedded.subguideKey !== undefined
      ? `${resolvedEmbedded.guide.command}/${resolvedEmbedded.subguideKey}`
      : resolvedEmbedded.guide.command;
  const targetPath = getLocalGuidePath(canonicalTopic, cwd, overridesDir);

  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, `${resolvedEmbedded.content.trimEnd()}\n`, 'utf8');

  return {
    localPath: targetPath,
    created: true,
  };
}
