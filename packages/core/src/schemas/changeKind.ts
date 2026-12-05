/**
 * Zero-Zod 5-kind archival change taxonomy, Conventional-Commit prefix parser,
 * and deterministic legacy fallback rules for Kinloom structured changesets.
 *
 * Kept strictly free of `zod` imports so `@kinloom/ui` reader bundles can import
 * change labels and helpers without pulling Zod into initial load.
 */

export type ChangeKindEntityType =
  | 'person'
  | 'event'
  | 'place'
  | 'source'
  | 'media'
  | 'narrative'
  | 'kinship_edge';

export const CHANGE_KINDS = ['addition', 'story', 'research', 'fix', 'chore'] as const;

export type ChangeKind = (typeof CHANGE_KINDS)[number];

export type PureRevisionAction = 'create' | 'update' | 'delete' | 'restore' | 'revert';

export const CHANGE_KIND_LABELS: Readonly<Record<ChangeKind, string>> = {
  addition: 'New Addition',
  story: 'Family Story',
  research: 'Research & Source',
  fix: 'Correction',
  chore: 'Minor Cleanup',
};

export const CHANGE_KIND_DIGEST_SECTIONS: Readonly<Record<ChangeKind, string | null>> = {
  addition: 'New People, Places & Photos',
  story: 'New Stories & Memories',
  research: 'New Research & Sources',
  fix: 'Corrections & Fixes',
  chore: null,
};

export const DEFAULT_INCLUDE_IN_DIGEST: Readonly<Record<ChangeKind, boolean>> = {
  addition: true,
  story: true,
  research: true,
  fix: true,
  chore: false,
};

export const CHANGE_KIND_ALIASES: Readonly<Record<string, ChangeKind>> = {
  add: 'addition',
  addition: 'addition',
  photo: 'addition',
  media: 'addition',
  import: 'addition',
  gedcom: 'addition',
  story: 'story',
  narrative: 'story',
  bio: 'story',
  memory: 'story',
  research: 'research',
  source: 'research',
  census: 'research',
  record: 'research',
  fix: 'fix',
  correct: 'fix',
  chore: 'chore',
  cleanup: 'chore',
  tidy: 'chore',
  maint: 'chore',
};

const GIT_PREFIX_HINTS: Readonly<Record<string, ChangeKind>> = {
  feat: 'addition',
  feature: 'addition',
  docs: 'research',
  doc: 'research',
  refactor: 'chore',
  ci: 'chore',
  build: 'chore',
  test: 'chore',
  style: 'chore',
  perf: 'chore',
};

export const CHANGE_TITLE_MIN_LENGTH = 5;
export const CHANGE_TITLE_MAX_LENGTH = 120;

const CONVENTIONAL_SUBJECT_RE = /^([a-zA-Z]+)(?:\(([^)\r\n]{1,32})\))?!?:\s+(.+)$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit ASCII control character rejection for single-line titles.
const ASCII_CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export type ParseChangeKindErrorCode =
  | 'MISSING_PREFIX'
  | 'UNKNOWN_PREFIX'
  | 'CONFLICTING_KIND'
  | 'TITLE_TOO_SHORT'
  | 'TITLE_TOO_LONG'
  | 'CONTROL_CHARS'
  | 'CONFLICTING_FLAGS';

export interface ParseChangeKindError {
  readonly ok: false;
  readonly code: ParseChangeKindErrorCode;
  readonly message: string;
  readonly hint?: string;
}

export interface ParsedChangeMetadata {
  readonly ok: true;
  readonly change_kind: ChangeKind;
  readonly title: string;
  readonly notes: string | null;
  readonly summary: string;
  readonly include_in_digest: boolean;
}

export type ParseChangeKindResult = ParsedChangeMetadata | ParseChangeKindError;

export interface ParseChangeMetadataInput {
  readonly summary?: string | null | undefined;
  readonly change_kind?: ChangeKind | null | undefined;
  readonly title?: string | null | undefined;
  readonly notes?: string | null | undefined;
  readonly include_in_digest?: boolean | undefined;
}

export function isChangeKind(value: unknown): value is ChangeKind {
  return typeof value === 'string' && (CHANGE_KINDS as readonly string[]).includes(value);
}

export function resolveChangeKindAlias(rawPrefix: string): ChangeKind | null {
  const key = rawPrefix.trim().toLowerCase();
  return Object.hasOwn(CHANGE_KIND_ALIASES, key) ? (CHANGE_KIND_ALIASES[key] ?? null) : null;
}

export function defaultIncludeInDigest(kind: ChangeKind): boolean {
  return DEFAULT_INCLUDE_IN_DIGEST[kind];
}

function validateCleanTitle(rawTitle: string): ParseChangeKindError | string {
  const trimmed = rawTitle.trim();
  if (ASCII_CONTROL_CHAR_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'CONTROL_CHARS',
      message: 'Change title must be single-line text without ASCII control characters.',
    };
  }
  if (trimmed.length < CHANGE_TITLE_MIN_LENGTH) {
    return {
      ok: false,
      code: 'TITLE_TOO_SHORT',
      message: `Change title must be at least ${CHANGE_TITLE_MIN_LENGTH} characters (got ${trimmed.length}).`,
    };
  }
  if (trimmed.length > CHANGE_TITLE_MAX_LENGTH) {
    return {
      ok: false,
      code: 'TITLE_TOO_LONG',
      message: `Change title must be at most ${CHANGE_TITLE_MAX_LENGTH} characters (got ${trimmed.length}).`,
    };
  }
  return trimmed;
}

function normalizeNotes(rawNotes: string | null | undefined): string | null {
  if (rawNotes === undefined || rawNotes === null) {
    return null;
  }
  const trimmed = rawNotes.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parse structured archival change metadata from a Conventional-Commit style summary
 * (`"<kind>: <title>"` or `"<kind>(scope): <title>\n<notes>"`) and/or explicit flags.
 */
export function parseChangeKindFromSummary(input: string | ParseChangeMetadataInput): ParseChangeKindResult {
  const opts: ParseChangeMetadataInput = typeof input === 'string' ? { summary: input } : input;
  const rawSummary = typeof opts.summary === 'string' ? opts.summary : undefined;
  const explicitKind = opts.change_kind ?? undefined;
  const explicitTitle = typeof opts.title === 'string' ? opts.title : undefined;
  const explicitNotes = normalizeNotes(opts.notes);

  const hasSummary = rawSummary !== undefined && rawSummary.trim().length > 0;
  const hasExplicitTitle = explicitTitle !== undefined && explicitTitle.trim().length > 0;

  if (explicitKind !== undefined && hasExplicitTitle && hasSummary) {
    return {
      ok: false,
      code: 'CONFLICTING_FLAGS',
      message: 'Cannot pass --kind + --title together with -m/--message.',
    };
  }

  // Case A: Explicit --kind + --title (no prefix required)
  if (explicitKind !== undefined && hasExplicitTitle) {
    const validatedTitle = validateCleanTitle(explicitTitle);
    if (typeof validatedTitle !== 'string') {
      return validatedTitle;
    }
    const includeInDigest = opts.include_in_digest ?? defaultIncludeInDigest(explicitKind);
    return {
      ok: true,
      change_kind: explicitKind,
      title: validatedTitle,
      notes: explicitNotes,
      summary: `${explicitKind}: ${validatedTitle}`,
      include_in_digest: includeInDigest,
    };
  }

  // Case B: Summary string present (with optional explicitKind)
  if (!hasSummary) {
    return {
      ok: false,
      code: 'MISSING_PREFIX',
      message:
        'Missing change summary. Use "<kind>: <title>" (kinds: addition, story, research, fix, chore) or pass --kind and --title.',
      hint: 'Example: -m "research: Added 1880 US Federal Census for Sidney Jones"',
    };
  }

  const normalizedSummary = rawSummary.replace(/^\s*\r?\n/, '');
  const firstNewlineIdx = normalizedSummary.search(/\r?\n/);
  const subjectLine = (
    firstNewlineIdx === -1 ? normalizedSummary : normalizedSummary.slice(0, firstNewlineIdx)
  ).trim();
  const bodyNotes =
    firstNewlineIdx === -1
      ? null
      : normalizeNotes(normalizedSummary.slice(firstNewlineIdx).replace(/^\r?\n/, ''));

  if (bodyNotes !== null && explicitNotes !== null) {
    return {
      ok: false,
      code: 'CONFLICTING_FLAGS',
      message: 'Cannot pass both multiline notes in -m/--message and an explicit --notes flag.',
    };
  }

  const finalNotes = bodyNotes ?? explicitNotes;
  const match = CONVENTIONAL_SUBJECT_RE.exec(subjectLine);

  if (!match) {
    if (explicitKind !== undefined) {
      const validatedTitle = validateCleanTitle(subjectLine);
      if (typeof validatedTitle !== 'string') {
        return validatedTitle;
      }
      const includeInDigest = opts.include_in_digest ?? defaultIncludeInDigest(explicitKind);
      return {
        ok: true,
        change_kind: explicitKind,
        title: validatedTitle,
        notes: finalNotes,
        summary: `${explicitKind}: ${validatedTitle}`,
        include_in_digest: includeInDigest,
      };
    }
    return {
      ok: false,
      code: 'MISSING_PREFIX',
      message: `Summary must start with a change kind prefix (addition, story, research, fix, chore): "${subjectLine}"`,
      hint: 'Example: -m "research: Added 1880 US Federal Census for Sidney Jones"',
    };
  }

  const rawPrefix = match[1] ?? '';
  const bodyTitle = match[3] ?? '';
  const resolvedKind = resolveChangeKindAlias(rawPrefix);

  if (!resolvedKind) {
    const lowerPrefix = rawPrefix.toLowerCase();
    const suggested = Object.hasOwn(GIT_PREFIX_HINTS, lowerPrefix)
      ? GIT_PREFIX_HINTS[lowerPrefix]
      : undefined;
    const hint = suggested
      ? `Did you mean "${suggested}:"? Valid kinds: addition, story, research, fix, chore.`
      : 'Valid kinds: addition (add, photo, media, import), story (narrative, bio, memory), research (source, census, record), fix (correct), chore (cleanup, tidy, maint).';
    return {
      ok: false,
      code: 'UNKNOWN_PREFIX',
      message: `Unknown change kind prefix "${rawPrefix}:".`,
      hint,
    };
  }

  if (explicitKind !== undefined && explicitKind !== resolvedKind) {
    return {
      ok: false,
      code: 'CONFLICTING_KIND',
      message: `Conflicting change kind: --kind "${explicitKind}" does not match prefix "${rawPrefix}:" (resolved to "${resolvedKind}").`,
    };
  }

  const validatedTitle = validateCleanTitle(bodyTitle);
  if (typeof validatedTitle !== 'string') {
    return validatedTitle;
  }

  const includeInDigest = opts.include_in_digest ?? defaultIncludeInDigest(resolvedKind);
  return {
    ok: true,
    change_kind: resolvedKind,
    title: validatedTitle,
    notes: finalNotes,
    summary: `${resolvedKind}: ${validatedTitle}`,
    include_in_digest: includeInDigest,
  };
}

/**
 * Deterministic legacy change-kind fallback for pre-0011 rows and silent Web UI inference.
 * Returns `null` for `revert` actions (which are never digest-eligible).
 */
export function inferLegacyChangeKind(
  entityType: ChangeKindEntityType,
  action: PureRevisionAction
): ChangeKind | null {
  if (action === 'revert') {
    return null;
  }
  if (entityType === 'narrative' && (action === 'create' || action === 'update')) {
    return 'story';
  }
  if (action === 'create') {
    if (entityType === 'person' || entityType === 'media' || entityType === 'place') {
      return 'addition';
    }
    return 'research';
  }
  return 'fix';
}

const LEGACY_BATCH_PRECEDENCE: Readonly<Record<ChangeKind, number>> = {
  addition: 0,
  story: 1,
  research: 2,
  fix: 3,
  chore: 4,
};

/**
 * Deterministic multi-row batch fallback precedence: `addition > story > research > fix > chore`.
 */
export function inferLegacyBatchChangeKind(
  rows: readonly { readonly entity_type: ChangeKindEntityType; readonly action: PureRevisionAction }[]
): ChangeKind {
  let best: ChangeKind | null = null;
  for (const row of rows) {
    const inferred = inferLegacyChangeKind(row.entity_type, row.action);
    if (!inferred) {
      continue;
    }
    if (best === null || LEGACY_BATCH_PRECEDENCE[inferred] < LEGACY_BATCH_PRECEDENCE[best]) {
      best = inferred;
    }
  }
  return best ?? 'chore';
}
