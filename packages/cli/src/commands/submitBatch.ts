import { readFile } from 'node:fs/promises';
import {
  type BatchSubmission,
  BatchSubmissionSchema,
  type ChangeKind,
  type EntityType,
  KinshipEdgeSchema,
  MediaItemSchema,
  NarrativeSchema,
  PlaceSchema,
  parseYaml,
  RawEventSchema,
  RawPersonSchema,
  SourceRecordSchema,
  safeParseEntityPayload,
} from '@kinloom/core';
import type { z } from 'zod';
import {
  assertNoSummaryMessageConflict,
  parseChangeKindFlag,
  resolveChangesetMetadataOrThrow,
} from '../cli/changesetArgs.js';
import { KinloomApiClient, resolveAuthToken, type SubmitBatchResponse } from '../client.js';
import { CliValidationError } from '../errors.js';

export interface SubmitBatchCommandOptions {
  filePath: string;
  siteUrl: string;
  token?: string | undefined;
  kind?: ChangeKind | string | undefined;
  title?: string | undefined;
  notes?: string | undefined;
  message?: string | undefined;
  summary?: string | undefined;
  noDigest?: boolean | undefined;
  dryRun?: boolean;
  fetchImpl?: typeof fetch | undefined;
}

export interface SubmitBatchCommandResult {
  dryRun: boolean;
  batchId: string;
  patchCount: number;
  change_kind: ChangeKind;
  title: string;
  notes: string | null;
  include_in_digest: boolean;
  batch_group_id: string | null;
  response?: SubmitBatchResponse;
}

const PARTIAL_ENTITY_SCHEMAS: Readonly<Record<EntityType, z.ZodType>> = {
  person: RawPersonSchema.partial(),
  event: RawEventSchema.partial(),
  place: PlaceSchema.partial(),
  source: SourceRecordSchema.partial(),
  media: MediaItemSchema.partial(),
  narrative: NarrativeSchema.partial(),
  kinship_edge: KinshipEdgeSchema.partial(),
};

function validatePartialEntityData(
  entityType: EntityType,
  raw: Record<string, unknown>
): z.ZodSafeParseResult<unknown> {
  return PARTIAL_ENTITY_SCHEMAS[entityType].safeParse(raw);
}

function formatZodIssues(prefix: string, error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const subPath = issue.path.length > 0 ? `.${issue.path.join('.')}` : '';
    return `${prefix}${subPath}: ${issue.message}`;
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates a BatchSubmission envelope, its structured changeset metadata,
 * and every per-entity payload strictly at the CLI boundary.
 */
export function validateBatchSubmission(raw: unknown): BatchSubmission {
  const envelope = BatchSubmissionSchema.safeParse(raw);
  if (!envelope.success) {
    throw new CliValidationError(
      'Batch submission failed schema validation.',
      formatZodIssues('batch', envelope.error)
    );
  }

  const batch = envelope.data;
  const canonicalSummary =
    batch.change_kind !== undefined && batch.title !== undefined
      ? `${batch.change_kind}: ${batch.title}`
      : undefined;
  const effectiveSummary =
    canonicalSummary !== undefined && batch.summary === canonicalSummary ? undefined : batch.summary;

  const parsedChangeset = resolveChangesetMetadataOrThrow({
    kind: batch.change_kind,
    title: batch.title,
    notes: batch.notes ?? undefined,
    summary: effectiveSummary,
    includeInDigest: batch.include_in_digest,
  });

  const issues: string[] = [];

  for (let index = 0; index < batch.patches.length; index += 1) {
    const patch = batch.patches[index];
    if (patch === undefined) continue;
    const patchPrefix = `patches[${index}] (${patch.action} ${patch.entity_type}/${patch.entity_id})`;

    switch (patch.action) {
      case 'create': {
        const res = safeParseEntityPayload(patch.entity_type, patch.data);
        if (!res.success) {
          issues.push(...formatZodIssues(`${patchPrefix}.data`, res.error));
        }
        break;
      }
      case 'update': {
        if (Object.keys(patch.data).length === 0) {
          issues.push(`${patchPrefix}.data: Update payload must contain at least one field.`);
          break;
        }
        const res = patch.merge
          ? validatePartialEntityData(patch.entity_type, patch.data)
          : safeParseEntityPayload(patch.entity_type, patch.data);
        if (!res.success) {
          issues.push(...formatZodIssues(`${patchPrefix}.data`, res.error));
        }
        break;
      }
      case 'delete':
        break;
      case 'restore': {
        if (patch.data !== undefined) {
          const res = validatePartialEntityData(patch.entity_type, patch.data);
          if (!res.success) {
            issues.push(...formatZodIssues(`${patchPrefix}.data`, res.error));
          }
        }
        break;
      }
      default: {
        const _exhaustive: never = patch;
        throw new Error(`Unhandled patch action: ${String(_exhaustive)}`);
      }
    }
  }

  if (issues.length > 0) {
    throw new CliValidationError(
      `Batch submission has ${issues.length} payload validation error(s).`,
      issues
    );
  }

  return {
    ...batch,
    change_kind: parsedChangeset.change_kind,
    title: parsedChangeset.title,
    ...(parsedChangeset.notes !== null ? { notes: parsedChangeset.notes } : {}),
    include_in_digest: parsedChangeset.include_in_digest,
    summary: parsedChangeset.summary,
  };
}

function parseBatchText(text: string, filePath: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new CliValidationError(`Batch file '${filePath}' is empty.`);
  }
  if (filePath.toLowerCase().endsWith('.json')) {
    try {
      return JSON.parse(trimmed);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new CliValidationError(`Failed to parse JSON in '${filePath}': ${msg}`);
    }
  }
  try {
    return parseYaml(trimmed);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CliValidationError(`Failed to parse YAML/JSON in '${filePath}': ${msg}`);
  }
}

function applyCliChangesetOverrides(parsedRaw: unknown, options: SubmitBatchCommandOptions): unknown {
  if (!isPlainRecord(parsedRaw)) {
    return parsedRaw;
  }

  const cliSummary = options.message ?? options.summary;
  const cliKind = parseChangeKindFlag(options.kind);
  const cliTitle = options.title;
  const cliNotes = options.notes;

  if (cliKind !== undefined && cliTitle !== undefined && cliSummary !== undefined) {
    throw new CliValidationError(
      'CONFLICTING_FLAGS: Cannot pass --kind + --title together with -m/--message.',
      ['CONFLICTING_FLAGS']
    );
  }

  const merged: Record<string, unknown> = { ...parsedRaw };

  if (cliSummary !== undefined) {
    merged['summary'] = cliSummary;
    if (cliKind === undefined) {
      delete merged['change_kind'];
    }
    if (cliTitle === undefined) {
      delete merged['title'];
    }
  }
  if (cliKind !== undefined) {
    merged['change_kind'] = cliKind;
    if (cliSummary === undefined && (cliTitle !== undefined || typeof merged['title'] === 'string')) {
      delete merged['summary'];
    }
  }
  if (cliTitle !== undefined) {
    merged['title'] = cliTitle;
    if (cliSummary === undefined) {
      delete merged['summary'];
    }
  }
  if (cliNotes !== undefined) {
    merged['notes'] = cliNotes;
  }
  if (options.noDigest) {
    merged['include_in_digest'] = false;
  }

  return merged;
}

export async function runSubmitBatchCommand(
  options: SubmitBatchCommandOptions
): Promise<SubmitBatchCommandResult> {
  assertNoSummaryMessageConflict(options.message, options.summary);
  parseChangeKindFlag(options.kind);

  const filePath = options.filePath.trim();
  if (!filePath) {
    throw new CliValidationError('`--file` patch spec path is required for `kinloom submit-batch`.');
  }

  const rawText = await readFile(filePath, 'utf8');
  const parsedRaw = parseBatchText(rawText, filePath);
  const withOverrides = applyCliChangesetOverrides(parsedRaw, options);
  const batch = validateBatchSubmission(withOverrides);

  const changeKind = batch.change_kind ?? 'chore';
  const title = batch.title ?? '';
  const notes = batch.notes ?? null;
  const includeInDigest = batch.include_in_digest ?? false;
  const batchGroupId = batch.batch_group_id ?? null;

  if (options.dryRun) {
    return {
      dryRun: true,
      batchId: batch.batch_id,
      patchCount: batch.patches.length,
      change_kind: changeKind,
      title,
      notes,
      include_in_digest: includeInDigest,
      batch_group_id: batchGroupId,
    };
  }

  const client = new KinloomApiClient({
    baseUrl: options.siteUrl,
    token: resolveAuthToken(options.token),
    fetchImpl: options.fetchImpl,
  });

  const response = await client.submitBatch(batch);
  return {
    dryRun: false,
    batchId: response.batch_id,
    patchCount: batch.patches.length,
    change_kind: changeKind,
    title,
    notes,
    include_in_digest: includeInDigest,
    batch_group_id: batchGroupId,
    response,
  };
}
