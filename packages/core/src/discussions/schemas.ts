import { z } from 'zod';

export const DISCUSSION_ENTITY_TYPES = ['person', 'event', 'place', 'source', 'media', 'narrative'] as const;
export type DiscussionEntityType = (typeof DISCUSSION_ENTITY_TYPES)[number];
export const DiscussionEntityTypeSchema = z.enum(DISCUSSION_ENTITY_TYPES);

export const DISCUSSION_ANCHOR_KINDS = ['text_quote', 'media_region', 'whole_entity'] as const;
export type DiscussionAnchorKind = (typeof DISCUSSION_ANCHOR_KINDS)[number];
export const DiscussionAnchorKindSchema = z.enum(DISCUSSION_ANCHOR_KINDS);

export const DISCUSSION_THREAD_KINDS = ['comment', 'research_request'] as const;
export type DiscussionThreadKind = (typeof DISCUSSION_THREAD_KINDS)[number];
export const DiscussionThreadKindSchema = z.enum(DISCUSSION_THREAD_KINDS);

export const DISCUSSION_THREAD_STATUSES = [
  'open',
  'in_progress',
  'answered',
  'resolved',
  'declined',
] as const;
export type DiscussionThreadStatus = (typeof DISCUSSION_THREAD_STATUSES)[number];
export const DiscussionThreadStatusSchema = z.enum(DISCUSSION_THREAD_STATUSES);

export const DISCUSSION_AUTHOR_ROLES = ['viewer', 'editor', 'admin'] as const;
export type DiscussionAuthorRole = (typeof DISCUSSION_AUTHOR_ROLES)[number];
export const DiscussionAuthorRoleSchema = z.enum(DISCUSSION_AUTHOR_ROLES);

export const DISCUSSION_LINKED_SOURCE_KINDS = ['source', 'person', 'place', 'media'] as const;
export type DiscussionLinkedSourceKind = (typeof DISCUSSION_LINKED_SOURCE_KINDS)[number];
export const DiscussionLinkedSourceKindSchema = z.enum(DISCUSSION_LINKED_SOURCE_KINDS);

export const MAX_TEXT_QUOTE_FIELD_LENGTH = 80;
export const MAX_TEXT_QUOTE_EXACT_LENGTH = 600;
export const MAX_TEXT_QUOTE_CONTEXT_LENGTH = 64;
export const DEFAULT_TEXT_QUOTE_CONTEXT_LENGTH = 48;
export const MAX_DISCUSSION_BODY_LENGTH = 4000;
export const MAX_DISCUSSION_LINKED_SOURCES = 25;
export const MEDIA_REGION_BOUND_EPSILON = 1.0001;

const NonEmptyTrimmedBodySchema = z.string().trim().min(1).max(MAX_DISCUSSION_BODY_LENGTH);

export const TextQuoteAnchorSchema = z.object({
  kind: z.literal('text_quote'),
  field: z.string().trim().min(1).max(MAX_TEXT_QUOTE_FIELD_LENGTH),
  exact: z
    .string()
    .min(1)
    .max(MAX_TEXT_QUOTE_EXACT_LENGTH)
    .refine((value) => value.trim().length > 0, {
      message: 'Exact quote text must contain non-whitespace characters.',
    }),
  prefix: z.string().max(MAX_TEXT_QUOTE_CONTEXT_LENGTH).default(''),
  suffix: z.string().max(MAX_TEXT_QUOTE_CONTEXT_LENGTH).default(''),
  revision_id: z.number().int().positive(),
});
export type TextQuoteAnchor = z.infer<typeof TextQuoteAnchorSchema>;

export const MediaRegionAnchorSchema = z
  .object({
    kind: z.literal('media_region'),
    media_id: z.string().trim().min(1).max(128),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().gt(0).max(1),
    h: z.number().gt(0).max(1),
    revision_id: z.number().int().positive(),
  })
  .refine(
    (region) =>
      Number.isFinite(region.x) &&
      Number.isFinite(region.y) &&
      Number.isFinite(region.w) &&
      Number.isFinite(region.h) &&
      region.x + region.w <= MEDIA_REGION_BOUND_EPSILON &&
      region.y + region.h <= MEDIA_REGION_BOUND_EPSILON,
    {
      message: 'Normalized media region bounds must be finite and remain inside [0, 1].',
    }
  );
export type MediaRegionAnchor = z.infer<typeof MediaRegionAnchorSchema>;

export const WholeEntityAnchorSchema = z.object({
  kind: z.literal('whole_entity'),
  revision_id: z.number().int().positive(),
});
export type WholeEntityAnchor = z.infer<typeof WholeEntityAnchorSchema>;

export const DiscussionAnchorSchema = z.discriminatedUnion('kind', [
  TextQuoteAnchorSchema,
  MediaRegionAnchorSchema,
  WholeEntityAnchorSchema,
]);
export type DiscussionAnchor = z.infer<typeof DiscussionAnchorSchema>;

export const DiscussionLinkedSourceSchema = z.object({
  id: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  kind: DiscussionLinkedSourceKindSchema.optional(),
});
export type DiscussionLinkedSource = z.infer<typeof DiscussionLinkedSourceSchema>;

export const DiscussionCommentSchema = z.object({
  comment_id: z.string().trim().min(1).max(128),
  thread_id: z.string().trim().min(1).max(128),
  author_key: z.string().trim().min(1).max(128),
  author_name: z.string().trim().min(1).max(160),
  author_role: DiscussionAuthorRoleSchema,
  body_md: z.string().min(1).max(MAX_DISCUSSION_BODY_LENGTH),
  is_resolution: z.boolean(),
  created_at: z.string().trim().min(1),
  edited_at: z.string().trim().min(1).nullable(),
  deleted_at: z.string().trim().min(1).nullable(),
});
export type DiscussionComment = z.infer<typeof DiscussionCommentSchema>;

const DiscussionThreadBaseSchema = z.object({
  thread_id: z.string().trim().min(1).max(128),
  entity_type: DiscussionEntityTypeSchema,
  entity_id: z.string().trim().min(1).max(128),
  revision_id: z.number().int().positive(),
  anchor_kind: DiscussionAnchorKindSchema,
  anchor: DiscussionAnchorSchema,
  thread_kind: DiscussionThreadKindSchema,
  status: DiscussionThreadStatusSchema,
  author_key: z.string().trim().min(1).max(128),
  author_name: z.string().trim().min(1).max(160),
  notify_on_complete: z.boolean(),
  claimed_by_name: z.string().trim().min(1).max(160).nullable(),
  resolution_summary: z.string().min(1).max(MAX_DISCUSSION_BODY_LENGTH).nullable(),
  linked_sources: z.array(DiscussionLinkedSourceSchema).max(MAX_DISCUSSION_LINKED_SOURCES),
  completion_email_sent_at: z.string().trim().min(1).nullable(),
  created_at: z.string().trim().min(1),
  updated_at: z.string().trim().min(1),
  completed_at: z.string().trim().min(1).nullable(),
  comments: z.array(DiscussionCommentSchema),
});

function hasMatchingAnchorKind(thread: {
  readonly anchor_kind: DiscussionAnchorKind;
  readonly anchor: DiscussionAnchor;
}): boolean {
  return thread.anchor_kind === thread.anchor.kind;
}

const ANCHOR_KIND_MISMATCH_ERROR = {
  message: 'Thread anchor_kind must match anchor.kind.',
  path: ['anchor_kind'],
};

export const DiscussionThreadSchema = DiscussionThreadBaseSchema.refine(
  hasMatchingAnchorKind,
  ANCHOR_KIND_MISMATCH_ERROR
);
export type DiscussionThread = z.infer<typeof DiscussionThreadSchema>;

export const CreateDiscussionThreadInputSchema = z.object({
  anchor: DiscussionAnchorSchema,
  thread_kind: DiscussionThreadKindSchema,
  body_md: NonEmptyTrimmedBodySchema,
  notify_on_complete: z.boolean().default(true),
});
export type CreateDiscussionThreadInput = z.infer<typeof CreateDiscussionThreadInputSchema>;

export const CreateDiscussionReplyInputSchema = z.object({
  body_md: NonEmptyTrimmedBodySchema,
});
export type CreateDiscussionReplyInput = z.infer<typeof CreateDiscussionReplyInputSchema>;

export const CompleteResearchRequestInputSchema = z.object({
  resolution_summary: NonEmptyTrimmedBodySchema,
  linked_sources: z.array(DiscussionLinkedSourceSchema).max(MAX_DISCUSSION_LINKED_SOURCES).default([]),
  send_email: z.boolean().default(true),
});
export type CompleteResearchRequestInput = z.infer<typeof CompleteResearchRequestInputSchema>;

export const ResearchQueueItemSchema = DiscussionThreadBaseSchema.extend({
  entity_title: z.string().trim().min(1).max(240),
  entity_slug: z.string().trim().min(1).max(160),
  is_living_linked: z.boolean(),
  opening_comment_preview: z.string().max(400),
  reply_count: z.number().int().nonnegative(),
}).refine(hasMatchingAnchorKind, ANCHOR_KIND_MISMATCH_ERROR);
export type ResearchQueueItem = z.infer<typeof ResearchQueueItemSchema>;
