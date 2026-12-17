import { z } from 'zod';
import { CHANGE_KINDS } from './changeKind.js';
import {
  KinshipEdgeSchema,
  MediaItemSchema,
  NarrativeSchema,
  PlaceSchema,
  RawEventSchema,
  RawPersonSchema,
  SourceRecordSchema,
} from './entities.js';
import {
  tryFastParseKinshipEdge,
  tryFastParseMediaItem,
  tryFastParseNarrative,
  tryFastParsePlace,
  tryFastParseRawEvent,
  tryFastParseRawPerson,
  tryFastParseSourceRecord,
} from './fastEntities.js';

export {
  buildEntityId,
  deriveKinshipEdgeId,
  ENTITY_ID_PREFIX,
  toEntityPayload,
} from './pureHelpers.js';

export const ChangeKindSchema = z.enum(CHANGE_KINDS);

export const EntityTypeSchema = z.enum([
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
]);

export const RevisionActionSchema = z.enum(['create', 'update', 'delete', 'restore', 'revert']);

export const AuthorTypeSchema = z.enum(['human', 'agent', 'system_seed']);

export const AgentTokenScopeSchema = z.enum(['write_batch', 'read_backup']);

export const UserRoleSchema = z.enum(['admin', 'editor', 'viewer']);

export const EntityPayloadSchema = z.record(z.string(), z.unknown());

export const FieldDiffKindSchema = z.enum(['added', 'removed', 'changed']);

export const FieldDiffSchema = z.object({
  path: z.string(),
  kind: FieldDiffKindSchema,
  before: z.unknown().optional(),
  after: z.unknown().optional(),
});

export const EntityDiffSummarySchema = z.object({
  fields: z.array(FieldDiffSchema),
  addedCount: z.number().int().nonnegative(),
  removedCount: z.number().int().nonnegative(),
  changedCount: z.number().int().nonnegative(),
  hasChanges: z.boolean(),
});

export const OptimisticConflictErrorSchema = z.object({
  kind: z.literal('conflict').default('conflict'),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  expected_parent_revision_id: z.number().int().positive().nullable(),
  server_revision_id: z.number().int().positive(),
  server_entity: EntityPayloadSchema.nullable(),
  server_deleted_at: z.string().nullable(),
  last_author_name: z.string(),
  last_updated_at: z.string(),
  diff: EntityDiffSummarySchema,
});

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
  }),
});

export const EntityWriteInputSchema = z.object({
  entity_id: z.string().min(1).optional(),
  data: EntityPayloadSchema,
  expected_parent_revision_id: z.number().int().positive().optional(),
  merge: z.boolean().optional(),
  summary: z.string().trim().min(3, 'Edit summary must be at least 3 characters'),
  has_primary_source: z.boolean(),
  change_kind: ChangeKindSchema.optional(),
  include_in_digest: z.boolean().optional(),
});

export const EntityUpdateInputSchema = EntityWriteInputSchema.extend({
  expected_parent_revision_id: z.number().int().positive(),
});

export const EntityDeleteInputSchema = z.object({
  expected_parent_revision_id: z.number().int().positive(),
  summary: z.string().trim().min(3, 'Edit summary must be at least 3 characters'),
  change_kind: ChangeKindSchema.optional(),
  include_in_digest: z.boolean().optional(),
});

export const EntityRestoreInputSchema = z.object({
  expected_parent_revision_id: z.number().int().positive(),
  data: EntityPayloadSchema.optional(),
  summary: z.string().trim().min(3, 'Edit summary must be at least 3 characters'),
  change_kind: ChangeKindSchema.optional(),
  include_in_digest: z.boolean().optional(),
});

export const ENTITY_SCHEMA_BY_TYPE = {
  person: RawPersonSchema,
  event: RawEventSchema,
  place: PlaceSchema,
  source: SourceRecordSchema,
  media: MediaItemSchema,
  narrative: NarrativeSchema,
  kinship_edge: KinshipEdgeSchema,
} as const satisfies Record<z.infer<typeof EntityTypeSchema>, z.ZodTypeAny>;

export type TypedEntityByType = {
  [K in keyof typeof ENTITY_SCHEMA_BY_TYPE]: z.infer<(typeof ENTITY_SCHEMA_BY_TYPE)[K]>;
};

const FAST_ENTITY_PARSER_BY_TYPE: {
  readonly [K in keyof TypedEntityByType]: (raw: unknown) => TypedEntityByType[K] | null;
} = {
  person: tryFastParseRawPerson,
  event: tryFastParseRawEvent,
  place: tryFastParsePlace,
  source: tryFastParseSourceRecord,
  media: tryFastParseMediaItem,
  narrative: tryFastParseNarrative,
  kinship_edge: tryFastParseKinshipEdge,
};

export function parseEntityPayload<T extends EntityType>(entityType: T, raw: unknown): TypedEntityByType[T] {
  const fast = FAST_ENTITY_PARSER_BY_TYPE[entityType](raw);
  if (fast !== null) {
    return fast;
  }
  const schema = ENTITY_SCHEMA_BY_TYPE[entityType];
  return schema.parse(raw) as TypedEntityByType[T];
}

export function safeParseEntityPayload<T extends EntityType>(
  entityType: T,
  raw: unknown
): z.ZodSafeParseResult<TypedEntityByType[T]> {
  const fast = FAST_ENTITY_PARSER_BY_TYPE[entityType](raw);
  if (fast !== null) {
    return { success: true, data: fast };
  }
  const schema = ENTITY_SCHEMA_BY_TYPE[entityType];
  return schema.safeParse(raw) as z.ZodSafeParseResult<TypedEntityByType[T]>;
}

export const StewardReviewTargetKindSchema = z.enum(['revision', 'batch']);

export const StewardReviewStampSchema = z.object({
  target_kind: StewardReviewTargetKindSchema,
  target_id: z.string().min(1),
  reviewer_id: z.string().min(1),
  reviewer_name: z.string().min(1),
  note: z.string().max(500).nullable().default(null),
  reviewed_at: z.string().min(1),
});

export const StewardReviewInputSchema = z.object({
  note: z.string().trim().max(500).nullable().optional(),
});

const NullableBooleanFromSqlSchema = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform((v) => Boolean(v));

export const RevisionBatchMetaSchema = z.object({
  batch_id: z.string().min(1),
  batch_group_id: z.string().min(1).nullable().default(null),
  change_kind: ChangeKindSchema,
  title: z.string().min(1).max(120),
  notes: z.string().nullable().default(null),
  include_in_digest: NullableBooleanFromSqlSchema,
  revision_count: z.number().int().nonnegative(),
  author_id: z.string().min(1),
  author_name: z.string().min(1),
  author_type: AuthorTypeSchema,
  reverted_at: z.string().nullable().default(null),
  updated_at: z.string().nullable().default(null),
  updated_by: z.string().nullable().default(null),
  created_at: z.string().min(1),
});

export const RevisionRecordSchema = z.object({
  revision_id: z.number().int().positive(),
  batch_id: z.string().nullable().default(null),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  parent_revision_id: z.number().int().positive().nullable().default(null),
  action: RevisionActionSchema,
  reverted_revision_id: z.number().int().positive().nullable().default(null),
  author_id: z.string().min(1),
  author_name: z.string().min(1),
  author_type: AuthorTypeSchema,
  summary: z.string().min(3, 'Edit summary must be at least 3 characters'),
  has_primary_source: NullableBooleanFromSqlSchema,
  change_kind: ChangeKindSchema.nullable().optional(),
  include_in_digest: NullableBooleanFromSqlSchema.nullable().optional(),
  before_json: EntityPayloadSchema.nullable(),
  after_json: EntityPayloadSchema.nullable(),
  created_at: z.string().min(1),
  review: StewardReviewStampSchema.nullable().optional(),
});

export const EntityPatchCreateSchema = z.object({
  action: z.literal('create'),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  data: EntityPayloadSchema,
  summary: z.string().min(3).optional(),
  has_primary_source: z.boolean().optional(),
});

export const EntityPatchUpdateSchema = z.object({
  action: z.literal('update'),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  parent_revision_id: z.number().int().positive().optional(),
  data: EntityPayloadSchema,
  merge: z.boolean().default(true),
  summary: z.string().min(3).optional(),
  has_primary_source: z.boolean().optional(),
});

export const EntityPatchDeleteSchema = z.object({
  action: z.literal('delete'),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  parent_revision_id: z.number().int().positive().optional(),
  summary: z.string().min(3).optional(),
});

export const EntityPatchRestoreSchema = z.object({
  action: z.literal('restore'),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  parent_revision_id: z.number().int().positive().optional(),
  data: EntityPayloadSchema.optional(),
  summary: z.string().min(3).optional(),
});

export const EntityPatchSchema = z.discriminatedUnion('action', [
  EntityPatchCreateSchema,
  EntityPatchUpdateSchema,
  EntityPatchDeleteSchema,
  EntityPatchRestoreSchema,
]);

export const BatchSubmissionSchema = z
  .object({
    batch_id: z.string().min(1),
    batch_group_id: z.string().min(1).optional(),
    author_type: AuthorTypeSchema.default('agent'),
    change_kind: ChangeKindSchema.optional(),
    title: z.string().trim().min(5).max(120).optional(),
    notes: z.string().trim().nullable().optional(),
    include_in_digest: z.boolean().optional(),
    summary: z.string().min(3, 'Batch summary must be at least 3 characters').optional(),
    has_primary_source: z.boolean().default(true),
    patches: z.array(EntityPatchSchema).min(1, 'Batch submission must include at least one patch'),
  })
  .refine((val) => Boolean(val.summary) || (Boolean(val.change_kind) && Boolean(val.title)), {
    message: 'Batch submission requires summary or both change_kind and title',
    path: ['summary'],
  });

export const TalkCommentSchema = z.object({
  comment_id: z.number().int().positive(),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  author_id: z.string().min(1),
  author_name: z.string().min(1),
  body_md: z.string().min(1),
  created_at: z.string().min(1),
  edited_at: z.string().nullable().default(null),
  deleted_at: z.string().nullable().default(null),
});

export type EntityType = z.infer<typeof EntityTypeSchema>;
export type RevisionAction = z.infer<typeof RevisionActionSchema>;
export type AuthorType = z.infer<typeof AuthorTypeSchema>;
export type AgentTokenScope = z.infer<typeof AgentTokenScopeSchema>;
export type UserRole = z.infer<typeof UserRoleSchema>;
export type EntityPayload = z.infer<typeof EntityPayloadSchema>;
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;
export type RevisionBatchMeta = z.infer<typeof RevisionBatchMetaSchema>;
export type RevisionRecord = z.infer<typeof RevisionRecordSchema>;
export type StewardReviewTargetKind = z.infer<typeof StewardReviewTargetKindSchema>;
export type StewardReviewStamp = z.infer<typeof StewardReviewStampSchema>;
export type StewardReviewInput = z.infer<typeof StewardReviewInputSchema>;
export type EntityPatch = z.infer<typeof EntityPatchSchema>;
export type BatchSubmission = z.infer<typeof BatchSubmissionSchema>;
export type TalkComment = z.infer<typeof TalkCommentSchema>;
