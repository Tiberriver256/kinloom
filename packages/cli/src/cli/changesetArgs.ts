import {
  CHANGE_KINDS,
  CHANGE_TITLE_MAX_LENGTH,
  type ChangeKind,
  isChangeKind,
  type ParsedChangeMetadata,
  parseChangeKindFromSummary,
  resolveChangeKindAlias,
} from '@kinloom/core';
import { CliValidationError } from '../errors.js';

export interface ChangesetFlagInput {
  readonly kind?: string | undefined;
  readonly title?: string | undefined;
  readonly notes?: string | undefined;
  readonly message?: string | undefined;
  readonly summary?: string | undefined;
  readonly noDigest?: boolean | undefined;
  readonly includeInDigest?: boolean | undefined;
}

export function parseChangeKindFlag(raw: string | undefined): ChangeKind | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!isChangeKind(trimmed)) {
    const alias = resolveChangeKindAlias(trimmed);
    const hint = alias
      ? `Did you mean "--kind ${alias}"? Valid kinds: ${CHANGE_KINDS.join(', ')}.`
      : `Valid kinds: ${CHANGE_KINDS.join(', ')}. Example: --kind research --title "Added 1880 census for Sidney Jones"`;
    throw new CliValidationError(`UNKNOWN_PREFIX: Invalid --kind "${raw}". ${hint}`, ['UNKNOWN_PREFIX']);
  }
  return trimmed;
}

export function assertNoSummaryMessageConflict(
  message: string | undefined,
  summary: string | undefined
): void {
  if (message !== undefined && summary !== undefined) {
    throw new CliValidationError(
      'CONFLICTING_FLAGS: Cannot pass both -m/--message and deprecated --summary. Use -m/--message alone.',
      ['CONFLICTING_FLAGS']
    );
  }
}

export function assertNoDigestFlagConflict(
  noDigest: boolean | undefined,
  includeInDigest: boolean | undefined
): void {
  if (noDigest && includeInDigest) {
    throw new CliValidationError('CONFLICTING_FLAGS: Cannot pass both --no-digest and --include-in-digest.', [
      'CONFLICTING_FLAGS',
    ]);
  }
}

export function resolveChangesetMetadataOrThrow(input: {
  readonly kind?: ChangeKind | string | null | undefined;
  readonly title?: string | null | undefined;
  readonly notes?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly noDigest?: boolean | undefined;
  readonly includeInDigest?: boolean | undefined;
}): ParsedChangeMetadata {
  assertNoSummaryMessageConflict(input.message ?? undefined, input.summary ?? undefined);
  assertNoDigestFlagConflict(input.noDigest, input.includeInDigest);

  const resolvedKind =
    input.kind === null || input.kind === undefined ? undefined : parseChangeKindFlag(input.kind);
  const rawSummary = input.message ?? input.summary ?? undefined;
  const includeInDigestOverride = input.noDigest
    ? false
    : input.includeInDigest === true
      ? true
      : input.includeInDigest === false
        ? false
        : undefined;

  const parsed = parseChangeKindFromSummary({
    change_kind: resolvedKind,
    title: input.title ?? undefined,
    notes: input.notes ?? undefined,
    summary: rawSummary,
    include_in_digest: includeInDigestOverride,
  });

  if (!parsed.ok) {
    const parts = [`${parsed.code}: ${parsed.message}`];
    if (parsed.hint) {
      parts.push(parsed.hint);
    } else if (
      parsed.code === 'TITLE_TOO_SHORT' ||
      parsed.code === 'TITLE_TOO_LONG' ||
      parsed.code === 'CONTROL_CHARS'
    ) {
      parts.push(
        `Valid kinds: ${CHANGE_KINDS.join(', ')}. Example: -m "research: Added 1880 census for Sidney Jones"`
      );
    }
    throw new CliValidationError(parts.join(' '), [parsed.code]);
  }

  return parsed;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: Strip ASCII control chars when building default titles.
const DEFAULT_TITLE_CONTROL_CHARS_RE = /[\x00-\x1F\x7F]+/g;

export function clampDefaultChangeTitle(rawTitle: string): string {
  const cleaned = rawTitle.replace(DEFAULT_TITLE_CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= CHANGE_TITLE_MAX_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, CHANGE_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}
