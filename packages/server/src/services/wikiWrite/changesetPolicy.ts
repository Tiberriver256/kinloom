import {
  CHANGE_TITLE_MAX_LENGTH,
  type ChangeKind,
  defaultIncludeInDigest,
  type EntityType,
  inferLegacyChangeKind,
  isChangeKind,
  parseChangeKindFromSummary,
  type RevisionAction,
} from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';

export const KINLOOM_CHANGESET_VERSION_HEADER = 'x-kinloom-changeset-version';
export const KINLOOM_DEPRECATION_HEADER = 'X-Kinloom-Deprecation';
export const KINLOOM_LEGACY_DEPRECATION_VALUE = 'change_kind required in v0.117.0';

// biome-ignore lint/suspicious/noControlCharactersInRegex: Strip ASCII control characters from legacy untyped summaries.
const ASCII_CONTROL_CHAR_RE = /[\x00-\x1F\x7F]+/g;

export interface ResolvedHttpChangesetMetadata {
  readonly change_kind: ChangeKind;
  readonly title: string;
  readonly notes: string | null;
  readonly summary: string;
  readonly include_in_digest: boolean;
  readonly deprecatedLegacy: boolean;
}

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function splitLegacySummary(rawSummary: string): { firstLine: string; bodyNotes: string | null } {
  const normalized = rawSummary.replace(/^\s*\r?\n/, '');
  const firstNewlineIdx = normalized.search(/\r?\n/);
  const rawFirst = firstNewlineIdx === -1 ? normalized : normalized.slice(0, firstNewlineIdx);
  const firstLine = rawFirst
    .replace(ASCII_CONTROL_CHAR_RE, ' ')
    .trim()
    .slice(0, CHANGE_TITLE_MAX_LENGTH)
    .trim();
  const bodyNotes =
    firstNewlineIdx === -1
      ? null
      : (normalizeOptionalString(normalized.slice(firstNewlineIdx).replace(/^\r?\n/, '')) ?? null);
  return { firstLine, bodyNotes };
}

/**
 * Resolves structured changeset metadata for HTTP mutation routes (`POST /api/batches`,
 * `POST /api/media/upload`) under the v0.116.0 zero-downtime grace window:
 *
 * - Strictly enforces `parseChangeKindFromSummary` whenever `X-Kinloom-Changeset-Version: 1`
 *   or an explicit `change_kind` is present (`400 VALIDATION_ERROR` on invalid/conflicting input).
 * - Accepts canonical v0.116.0 wire envelopes that send matching `change_kind`, `title`, and
 *   normalized `summary: "${change_kind}: ${title}"` together for reverse server-skew compatibility.
 * - For legacy `<=0.115.x` clients sending an untyped `summary` without the v1 header or explicit
 *   `change_kind`, infers `change_kind` via `inferLegacyKind()` and marks `deprecatedLegacy: true`
 *   so the route attaches `X-Kinloom-Deprecation: change_kind required in v0.117.0`.
 */
export function resolveHttpChangesetMetadata(params: {
  readonly summary?: string | null | undefined;
  readonly change_kind?: unknown;
  readonly title?: string | null | undefined;
  readonly notes?: string | null | undefined;
  readonly include_in_digest?: boolean | undefined;
  readonly changesetVersionHeader?: string | null | undefined;
  readonly inferLegacyKind: () => ChangeKind;
}): ResolvedHttpChangesetMetadata {
  const rawSummary = typeof params.summary === 'string' ? params.summary : undefined;
  const hasSummary = rawSummary !== undefined && rawSummary.trim().length > 0;
  const rawTitle = normalizeOptionalString(params.title);
  const hasExplicitTitle = rawTitle !== undefined;
  const explicitNotes = normalizeOptionalString(params.notes) ?? null;

  let explicitKind: ChangeKind | undefined;
  if (params.change_kind !== undefined && params.change_kind !== null && params.change_kind !== '') {
    if (!isChangeKind(params.change_kind)) {
      throw new KinloomHttpError(
        400,
        'VALIDATION_ERROR',
        'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
      );
    }
    explicitKind = params.change_kind;
  }

  const strict = params.changesetVersionHeader?.trim() === '1' || explicitKind !== undefined;

  // Canonical normalized wire envelope: client sent change_kind + title + matching summary
  if (explicitKind !== undefined && hasExplicitTitle && hasSummary) {
    const summaryParsed = parseChangeKindFromSummary(rawSummary);
    const notesCompatible =
      summaryParsed.ok &&
      (summaryParsed.notes === null || explicitNotes === null || summaryParsed.notes === explicitNotes);
    if (
      summaryParsed.ok &&
      summaryParsed.change_kind === explicitKind &&
      summaryParsed.title === rawTitle &&
      notesCompatible
    ) {
      const validated = parseChangeKindFromSummary({
        change_kind: explicitKind,
        title: rawTitle,
        notes: explicitNotes ?? summaryParsed.notes,
        include_in_digest: params.include_in_digest,
      });
      if (!validated.ok) {
        throw new KinloomHttpError(
          400,
          'VALIDATION_ERROR',
          validated.hint ? `${validated.message} ${validated.hint}` : validated.message,
          { code: validated.code, ...(validated.hint ? { hint: validated.hint } : {}) }
        );
      }
      return {
        change_kind: validated.change_kind,
        title: validated.title,
        notes: validated.notes,
        summary: validated.summary,
        include_in_digest: validated.include_in_digest,
        deprecatedLegacy: false,
      };
    }

    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      'Conflicting change_kind/title and summary. Summary must match "<change_kind>: <title>" when all three are provided.',
      { code: 'CONFLICTING_FLAGS' }
    );
  }

  const parsed = parseChangeKindFromSummary({
    summary: rawSummary,
    change_kind: explicitKind,
    title: rawTitle,
    notes: explicitNotes,
    include_in_digest: params.include_in_digest,
  });

  if (parsed.ok) {
    if (hasExplicitTitle && explicitKind === undefined && parsed.title !== rawTitle) {
      if (strict) {
        throw new KinloomHttpError(
          400,
          'VALIDATION_ERROR',
          'Conflicting title and summary. Title must match the summary subject.',
          { code: 'CONFLICTING_FLAGS' }
        );
      }
    }
    return {
      change_kind: parsed.change_kind,
      title: parsed.title,
      notes: parsed.notes,
      summary: parsed.summary,
      include_in_digest: parsed.include_in_digest,
      deprecatedLegacy: false,
    };
  }

  if (strict) {
    throw new KinloomHttpError(
      400,
      'VALIDATION_ERROR',
      parsed.hint ? `${parsed.message} ${parsed.hint}` : parsed.message,
      { code: parsed.code, ...(parsed.hint ? { hint: parsed.hint } : {}) }
    );
  }

  // Legacy <=0.115.x grace window: untyped summary without X-Kinloom-Changeset-Version: 1
  if (!hasSummary || rawSummary.trim().length < 3) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Edit summary must be at least 3 characters.');
  }

  const inferredKind = params.inferLegacyKind();
  const { firstLine, bodyNotes } = splitLegacySummary(rawSummary);
  const title = firstLine || rawSummary.trim().slice(0, CHANGE_TITLE_MAX_LENGTH);
  const notes = explicitNotes ?? bodyNotes;
  const includeInDigest = params.include_in_digest ?? defaultIncludeInDigest(inferredKind);

  return {
    change_kind: inferredKind,
    title,
    notes,
    summary: rawSummary.trim(),
    include_in_digest: includeInDigest,
    deprecatedLegacy: true,
  };
}

export function resolveStandaloneEntityChangeset(
  entityType: EntityType,
  action: RevisionAction,
  changeKind?: ChangeKind | undefined,
  includeInDigest?: boolean | undefined
): { readonly change_kind: ChangeKind; readonly include_in_digest: boolean } {
  const resolvedKind = changeKind ?? inferLegacyChangeKind(entityType, action) ?? 'chore';
  const resolvedInclude = includeInDigest ?? defaultIncludeInDigest(resolvedKind);
  return {
    change_kind: resolvedKind,
    include_in_digest: resolvedInclude,
  };
}
