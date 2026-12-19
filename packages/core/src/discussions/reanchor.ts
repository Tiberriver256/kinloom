import {
  DEFAULT_TEXT_QUOTE_CONTEXT_LENGTH,
  type DiscussionThreadKind,
  type DiscussionThreadStatus,
  MAX_TEXT_QUOTE_CONTEXT_LENGTH,
  MAX_TEXT_QUOTE_EXACT_LENGTH,
  MAX_TEXT_QUOTE_FIELD_LENGTH,
  type MediaRegionAnchor,
  type TextQuoteAnchor,
  TextQuoteAnchorSchema,
} from './schemas.js';

export type TextQuoteReanchorStrategy = 'exact_unique' | 'exact_prefix_suffix' | 'normalized_fallback';

export type AnchorRevisionState = 'current' | 'reanchored';

export interface BuildTextQuoteAnchorParams {
  readonly field: string;
  readonly fullText: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly revisionId: number;
  readonly contextLength?: number | undefined;
}

export type TextQuoteAnchorResolution =
  | {
      readonly status: 'anchored';
      readonly strategy: TextQuoteReanchorStrategy;
      readonly start: number;
      readonly end: number;
      readonly revisionState: AnchorRevisionState;
      readonly originRevisionId: number;
    }
  | {
      readonly status: 'outdated';
      readonly originRevisionId: number;
      readonly exact: string;
      readonly prefix: string;
      readonly suffix: string;
    };

export interface HighlightSpanInput {
  readonly threadId: string;
  readonly start: number;
  readonly end: number;
  readonly threadKind: DiscussionThreadKind;
  readonly status: DiscussionThreadStatus;
}

export interface HighlightedTextSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly threadIds: readonly string[];
  readonly primaryThreadId: string | null;
  readonly hasResearchRequest: boolean;
  readonly hasOpenRequest: boolean;
}

export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ResolveMediaRegionAnchorParams {
  readonly currentRevisionId?: number | undefined;
  readonly mediaFileChanged?: boolean | undefined;
}

export type MediaRegionAnchorResolution =
  | {
      readonly status: 'anchored';
      readonly mediaId: string;
      readonly region: NormalizedRect;
      readonly revisionState: AnchorRevisionState;
      readonly originRevisionId: number;
    }
  | {
      readonly status: 'outdated';
      readonly mediaId: string;
      readonly region: NormalizedRect;
      readonly originRevisionId: number;
    };

const MIN_MEDIA_REGION_EPSILON = 1e-6;
const DEFAULT_MIN_MEDIA_REGION_SIZE = 0.01;
const WHITESPACE_RE = /\s/;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function resolveRevisionState(
  originRevisionId: number,
  currentRevisionId: number | undefined
): AnchorRevisionState {
  return currentRevisionId === undefined || currentRevisionId === originRevisionId ? 'current' : 'reanchored';
}

function clampContextLength(contextLength: number | undefined): number {
  if (contextLength === undefined) {
    return DEFAULT_TEXT_QUOTE_CONTEXT_LENGTH;
  }
  if (!Number.isFinite(contextLength) || contextLength <= 0) {
    return 0;
  }
  return Math.min(MAX_TEXT_QUOTE_CONTEXT_LENGTH, Math.floor(contextLength));
}

/**
 * Builds a W3C Web Annotation TextQuoteSelector anchor from a UTF-16 offset selection.
 * Returns `null` when offsets, field, revisionId, or trimmed quote length fail invariants.
 */
export function buildTextQuoteAnchor(params: BuildTextQuoteAnchorParams): TextQuoteAnchor | null {
  const field = params.field.trim();
  if (field.length === 0 || field.length > MAX_TEXT_QUOTE_FIELD_LENGTH) {
    return null;
  }
  if (!Number.isInteger(params.revisionId) || params.revisionId <= 0) {
    return null;
  }
  const { fullText, startOffset, endOffset } = params;
  if (
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    endOffset > fullText.length ||
    startOffset >= endOffset
  ) {
    return null;
  }

  let trimmedStart = startOffset;
  let trimmedEnd = endOffset;
  while (trimmedStart < trimmedEnd && WHITESPACE_RE.test(fullText.charAt(trimmedStart))) {
    trimmedStart += 1;
  }
  while (trimmedEnd > trimmedStart && WHITESPACE_RE.test(fullText.charAt(trimmedEnd - 1))) {
    trimmedEnd -= 1;
  }

  const exact = fullText.slice(trimmedStart, trimmedEnd);
  if (exact.length === 0 || exact.length > MAX_TEXT_QUOTE_EXACT_LENGTH) {
    return null;
  }

  const contextLen = clampContextLength(params.contextLength);
  let prefixStart = Math.max(0, trimmedStart - contextLen);
  if (prefixStart > 0 && isLowSurrogate(fullText.charCodeAt(prefixStart))) {
    prefixStart += 1;
  }
  let suffixEnd = Math.min(fullText.length, trimmedEnd + contextLen);
  if (suffixEnd < fullText.length && isHighSurrogate(fullText.charCodeAt(suffixEnd - 1))) {
    suffixEnd -= 1;
  }

  return TextQuoteAnchorSchema.parse({
    kind: 'text_quote',
    field,
    exact,
    prefix: fullText.slice(prefixStart, trimmedStart),
    suffix: fullText.slice(trimmedEnd, suffixEnd),
    revision_id: params.revisionId,
  });
}

function findAllMatches(haystack: string, needle: string): number[] {
  if (needle.length === 0 || haystack.length < needle.length) {
    return [];
  }
  const matches: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx === -1) {
      break;
    }
    matches.push(idx);
    cursor = idx + 1;
  }
  return matches;
}

function scoreContextMatch(
  text: string,
  start: number,
  matchLen: number,
  prefix: string,
  suffix: string
): number {
  let score = 0;
  const maxPrefix = Math.min(start, prefix.length);
  for (let offset = 1; offset <= maxPrefix; offset += 1) {
    if (text.charCodeAt(start - offset) !== prefix.charCodeAt(prefix.length - offset)) {
      break;
    }
    score += 1;
  }
  const afterEnd = start + matchLen;
  const maxSuffix = Math.min(text.length - afterEnd, suffix.length);
  for (let offset = 0; offset < maxSuffix; offset += 1) {
    if (text.charCodeAt(afterEnd + offset) !== suffix.charCodeAt(offset)) {
      break;
    }
    score += 1;
  }
  return score;
}

function pickBestContextMatch(
  text: string,
  matches: readonly [number, ...number[]],
  matchLen: number,
  prefix: string,
  suffix: string
): number {
  let bestStart = matches[0];
  let bestScore = -1;
  for (const idx of matches) {
    const score = scoreContextMatch(text, idx, matchLen, prefix, suffix);
    if (score > bestScore) {
      bestScore = score;
      bestStart = idx;
    }
  }
  return bestStart;
}

export interface NormalizedTextIndex {
  readonly text: string;
  readonly origStarts: readonly number[];
  readonly origEnds: readonly number[];
}

/**
 * Normalizes field text (collapsed whitespace + lowercase) with UTF-16 offset maps back to the
 * original string so multiple fallback `reanchorTextQuote` calls against the same field can reuse
 * one precomputed index.
 */
export function createNormalizedTextIndex(input: string): NormalizedTextIndex {
  const chars: string[] = [];
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input.charAt(i);
    if (WHITESPACE_RE.test(ch)) {
      const runStart = i;
      i += 1;
      while (i < input.length && WHITESPACE_RE.test(input.charAt(i))) {
        i += 1;
      }
      chars.push(' ');
      origStarts.push(runStart);
      origEnds.push(i);
      continue;
    }
    const lowered = ch.toLowerCase();
    for (let k = 0; k < lowered.length; k += 1) {
      chars.push(lowered.charAt(k));
      origStarts.push(i);
      origEnds.push(i + 1);
    }
    i += 1;
  }
  return {
    text: chars.join(''),
    origStarts,
    origEnds,
  };
}

/**
 * Re-anchors a W3C TextQuoteSelector against canonical field text across three deterministic passes:
 * 1. Exact substring match (disambiguated by prefix/suffix context when multiple occurrences exist).
 * 2. Collapsed-whitespace, case-folded match mapped back to original UTF-16 offsets.
 * 3. Graceful `outdated` state preserving origin revision and quote context.
 */
export function reanchorTextQuote(
  fullText: string,
  anchor: TextQuoteAnchor,
  currentRevisionId?: number,
  normalizedFullText?: NormalizedTextIndex | (() => NormalizedTextIndex)
): TextQuoteAnchorResolution {
  const revisionState = resolveRevisionState(anchor.revision_id, currentRevisionId);

  const exactMatches = findAllMatches(fullText, anchor.exact);
  const firstExact = exactMatches[0];
  if (firstExact !== undefined) {
    if (exactMatches.length === 1) {
      return {
        status: 'anchored',
        strategy: 'exact_unique',
        start: firstExact,
        end: firstExact + anchor.exact.length,
        revisionState,
        originRevisionId: anchor.revision_id,
      };
    }
    const bestStart = pickBestContextMatch(
      fullText,
      [firstExact, ...exactMatches.slice(1)],
      anchor.exact.length,
      anchor.prefix,
      anchor.suffix
    );
    return {
      status: 'anchored',
      strategy: 'exact_prefix_suffix',
      start: bestStart,
      end: bestStart + anchor.exact.length,
      revisionState,
      originRevisionId: anchor.revision_id,
    };
  }

  const normExact = createNormalizedTextIndex(anchor.exact).text.trim();
  if (normExact.length > 0) {
    const normFull =
      typeof normalizedFullText === 'function'
        ? normalizedFullText()
        : (normalizedFullText ?? createNormalizedTextIndex(fullText));
    const normMatches = findAllMatches(normFull.text, normExact);
    const firstNorm = normMatches[0];
    if (firstNorm !== undefined) {
      const bestNormStart =
        normMatches.length === 1
          ? firstNorm
          : pickBestContextMatch(
              normFull.text,
              [firstNorm, ...normMatches.slice(1)],
              normExact.length,
              createNormalizedTextIndex(anchor.prefix).text,
              createNormalizedTextIndex(anchor.suffix).text
            );
      const origStart = Number(normFull.origStarts[bestNormStart]);
      const origEnd = Number(normFull.origEnds[bestNormStart + normExact.length - 1]);
      return {
        status: 'anchored',
        strategy: 'normalized_fallback',
        start: origStart,
        end: origEnd,
        revisionState,
        originRevisionId: anchor.revision_id,
      };
    }
  }

  return {
    status: 'outdated',
    originRevisionId: anchor.revision_id,
    exact: anchor.exact,
    prefix: anchor.prefix,
    suffix: anchor.suffix,
  };
}

function isOpenStatus(status: DiscussionThreadStatus): boolean {
  return status === 'open' || status === 'in_progress';
}

function getSpanPriority(span: HighlightSpanInput): number {
  const open = isOpenStatus(span.status);
  if (span.threadKind === 'research_request') {
    return open ? 0 : 1;
  }
  return open ? 2 : 3;
}

/**
 * Sweeps all highlight span boundaries to partition `fullText` into ordered, non-overlapping
 * segments while guaranteeing `segments.map((s) => s.text).join('') === fullText`.
 */
export function resolveHighlightSegments(
  fullText: string,
  spans: readonly HighlightSpanInput[]
): HighlightedTextSegment[] {
  if (fullText.length === 0) {
    return [];
  }

  const clampedSpans: HighlightSpanInput[] = [];
  const boundarySet = new Set<number>([0, fullText.length]);

  for (const span of spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) {
      continue;
    }
    const start = Math.max(0, Math.min(fullText.length, Math.trunc(span.start)));
    const end = Math.max(0, Math.min(fullText.length, Math.trunc(span.end)));
    if (start >= end) {
      continue;
    }
    clampedSpans.push({
      threadId: span.threadId,
      start,
      end,
      threadKind: span.threadKind,
      status: span.status,
    });
    boundarySet.add(start);
    boundarySet.add(end);
  }

  const boundaries = [...boundarySet].sort((a, b) => a - b);
  const segments: HighlightedTextSegment[] = [];
  let prev = 0;

  for (const boundary of boundaries) {
    if (boundary <= prev) {
      continue;
    }
    const segStart = prev;
    const segEnd = boundary;
    prev = boundary;

    const covering = clampedSpans
      .filter((span) => span.start <= segStart && span.end >= segEnd)
      .sort(
        (a, b) =>
          getSpanPriority(a) - getSpanPriority(b) ||
          a.end - a.start - (b.end - b.start) ||
          a.start - b.start ||
          a.threadId.localeCompare(b.threadId)
      );

    const threadIds: string[] = [];
    const seenIds = new Set<string>();
    let hasResearchRequest = false;
    let hasOpenRequest = false;

    for (const span of covering) {
      if (!seenIds.has(span.threadId)) {
        seenIds.add(span.threadId);
        threadIds.push(span.threadId);
      }
      if (span.threadKind === 'research_request') {
        hasResearchRequest = true;
        if (isOpenStatus(span.status)) {
          hasOpenRequest = true;
        }
      }
    }

    segments.push({
      start: segStart,
      end: segEnd,
      text: fullText.slice(segStart, segEnd),
      threadIds,
      primaryThreadId: threadIds[0] ?? null,
      hasResearchRequest,
      hasOpenRequest,
    });
  }

  return segments;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampAxis(origin: number, delta: number, minSpan: number): { start: number; span: number } {
  const safeOrigin = Number.isFinite(origin) ? origin : 0;
  const safeDelta = Number.isFinite(delta) ? delta : 0;

  if (safeDelta >= minSpan && safeOrigin >= 0 && safeOrigin + safeDelta <= 1) {
    return { start: safeOrigin, span: safeDelta };
  }

  const rawStart = Math.min(safeOrigin, safeOrigin + safeDelta);
  const rawEnd = Math.max(safeOrigin, safeOrigin + safeDelta);

  let start = clamp01(rawStart);
  const end = clamp01(rawEnd);
  let span = end - start;

  if (span < minSpan) {
    span = minSpan;
    if (start + span > 1) {
      start = Math.max(0, 1 - span);
    }
  }

  return { start, span };
}

/**
 * Normalizes and clamps a dragged media region inside `[0, 1]`, reversing negative drags
 * and enforcing a minimum box size so accidental clicks cannot produce invisible regions.
 */
export function clampMediaRegion(
  region: NormalizedRect,
  minSize = DEFAULT_MIN_MEDIA_REGION_SIZE
): NormalizedRect {
  const effectiveMin = Number.isFinite(minSize)
    ? Math.max(MIN_MEDIA_REGION_EPSILON, Math.min(1, minSize))
    : DEFAULT_MIN_MEDIA_REGION_SIZE;

  const horizontal = clampAxis(region.x, region.w, effectiveMin);
  const vertical = clampAxis(region.y, region.h, effectiveMin);

  return {
    x: horizontal.start,
    y: vertical.start,
    w: horizontal.span,
    h: vertical.span,
  };
}

/**
 * Resolves a normalized media region anchor against the current media revision.
 * Marks the anchor `outdated` when the underlying archival image file was replaced.
 */
export function resolveMediaRegionAnchor(
  anchor: MediaRegionAnchor,
  params: ResolveMediaRegionAnchorParams = {}
): MediaRegionAnchorResolution {
  const region = clampMediaRegion({
    x: anchor.x,
    y: anchor.y,
    w: anchor.w,
    h: anchor.h,
  });

  if (params.mediaFileChanged === true) {
    return {
      status: 'outdated',
      mediaId: anchor.media_id,
      region,
      originRevisionId: anchor.revision_id,
    };
  }

  return {
    status: 'anchored',
    mediaId: anchor.media_id,
    region,
    revisionState: resolveRevisionState(anchor.revision_id, params.currentRevisionId),
    originRevisionId: anchor.revision_id,
  };
}
