import {
  type CompleteResearchRequestInput,
  CompleteResearchRequestInputSchema,
  type CreateDiscussionReplyInput,
  CreateDiscussionReplyInputSchema,
  type CreateDiscussionThreadInput,
  CreateDiscussionThreadInputSchema,
  DiscussionCommentSchema,
  type DiscussionEntityType,
  DiscussionEntityTypeSchema,
  DiscussionThreadSchema,
  type DiscussionThreadStatus,
  EntityPayloadSchema,
  EntityTypeSchema,
  ResearchQueueItemSchema,
} from '@kinloom/core';
import { z } from 'zod';
import type {
  AddDiscussionReplyResponse,
  ClaimResearchRequestResponse,
  CompleteResearchRequestResponse,
  CreateDiscussionThreadResponse,
  DeleteDiscussionCommentResponse,
  DiscussionEntityListResponse,
  DiscussionPreferencesResponse,
  DiscussionRequestOptions,
  DiscussionsClient,
  ResearchQueueCountsResponse,
  ResearchQueueListResponse,
  RevisionSnapshotResponse,
} from '../lib/discussionModel.js';
import { ApiClientError } from './httpWiki/httpClient.js';
import { createHttpPluginApiClient, type PluginApiClient } from './pluginApiClient.js';

export type {
  AddDiscussionReplyResponse,
  ClaimResearchRequestResponse,
  CompleteResearchRequestResponse,
  CreateDiscussionThreadResponse,
  DeleteDiscussionCommentResponse,
  DiscussionEntityListResponse,
  DiscussionPreferencesResponse,
  DiscussionRequestOptions,
  DiscussionsClient,
  ResearchQueueCountsResponse,
  ResearchQueueListResponse,
  RevisionSnapshotResponse,
};

const DiscussionEntityListResponseSchema = z.object({
  entity_type: DiscussionEntityTypeSchema,
  entity_id: z.string().min(1),
  current_revision_id: z.number().int().nonnegative(),
  entity_revisions: z.record(z.string(), z.number().int().positive()).optional(),
  threads: z.array(DiscussionThreadSchema),
});

const CreateDiscussionThreadResponseSchema = z.object({
  thread: DiscussionThreadSchema,
});

const AddDiscussionReplyResponseSchema = z.object({
  comment: DiscussionCommentSchema,
});

const DeleteDiscussionCommentResponseSchema = z.object({
  deleted: z.literal(true),
  thread_deleted: z.boolean(),
});

const RevisionSnapshotResponseSchema = z.object({
  revision_id: z.number().int().positive(),
  entity_type: EntityTypeSchema,
  entity_id: z.string().min(1),
  created_at: z.string().min(1),
  summary: z.string(),
  data: EntityPayloadSchema,
});

const ResearchQueueCountsSchema = z.object({
  all: z.number().int().nonnegative(),
  open: z.number().int().nonnegative(),
  in_progress: z.number().int().nonnegative(),
  answered: z.number().int().nonnegative(),
});

const ResearchQueueCountsResponseSchema = z.object({
  counts: ResearchQueueCountsSchema,
});

const ResearchQueueListResponseSchema = z.object({
  items: z.array(ResearchQueueItemSchema),
  counts: ResearchQueueCountsSchema,
});

const ClaimResearchRequestResponseSchema = z.object({
  thread: DiscussionThreadSchema,
});

const CompleteResearchRequestResponseSchema = z.object({
  thread: DiscussionThreadSchema,
  email_sent: z.boolean(),
  email_skipped_reason: z.string().optional(),
});

const DiscussionPreferencesResponseSchema = z.object({
  research_email_opt_out: z.boolean(),
  discussion_reply_email_opt_out: z.boolean().optional().default(false),
  research_request_alert_opt_out: z.boolean().optional().default(false),
});

function parseDiscussionEntityListResponse(raw: unknown): DiscussionEntityListResponse {
  return DiscussionEntityListResponseSchema.parse(raw);
}

function parseCreateDiscussionThreadResponse(raw: unknown): CreateDiscussionThreadResponse {
  return CreateDiscussionThreadResponseSchema.parse(raw);
}

function parseAddDiscussionReplyResponse(raw: unknown): AddDiscussionReplyResponse {
  return AddDiscussionReplyResponseSchema.parse(raw);
}

function parseDeleteDiscussionCommentResponse(raw: unknown): DeleteDiscussionCommentResponse {
  return DeleteDiscussionCommentResponseSchema.parse(raw);
}

function parseRevisionSnapshotResponse(raw: unknown): RevisionSnapshotResponse {
  return RevisionSnapshotResponseSchema.parse(raw);
}

function parseResearchQueueCountsResponse(raw: unknown): ResearchQueueCountsResponse {
  return ResearchQueueCountsResponseSchema.parse(raw);
}

function parseResearchQueueListResponse(raw: unknown): ResearchQueueListResponse {
  return ResearchQueueListResponseSchema.parse(raw);
}

function parseClaimResearchRequestResponse(raw: unknown): ClaimResearchRequestResponse {
  return ClaimResearchRequestResponseSchema.parse(raw);
}

function parseCompleteResearchRequestResponse(raw: unknown): CompleteResearchRequestResponse {
  return CompleteResearchRequestResponseSchema.parse(raw);
}

function parseDiscussionPreferencesResponse(raw: unknown): DiscussionPreferencesResponse {
  return DiscussionPreferencesResponseSchema.parse(raw);
}

export interface HttpDiscussionsClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly apiClient?: PluginApiClient | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

/**
 * Live HTTP transport adapter for Discussion Mode, Revision Snapshots, and the Researcher Queue.
 * Validates every payload at the HTTP boundary using `@kinloom/core` Zod schemas.
 */
export function createHttpDiscussionsClient(options: HttpDiscussionsClientOptions = {}): DiscussionsClient {
  const api =
    options.apiClient ??
    createHttpPluginApiClient({
      apiBaseUrl: options.apiBaseUrl,
      fetchImpl: options.fetchImpl,
      credentials: options.credentials,
    });

  return {
    isAvailable: true,

    async listDiscussions(
      entityType: DiscussionEntityType,
      entityId: string,
      reqOptions?: DiscussionRequestOptions
    ): Promise<DiscussionEntityListResponse | null> {
      try {
        return await api.requestJson(
          `/api/discussions/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
          parseDiscussionEntityListResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async createThread(
      entityType: DiscussionEntityType,
      entityId: string,
      input: CreateDiscussionThreadInput,
      reqOptions?: DiscussionRequestOptions
    ): Promise<CreateDiscussionThreadResponse> {
      const validated = CreateDiscussionThreadInputSchema.parse(input);
      return api.requestJson(
        `/api/discussions/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}/threads`,
        parseCreateDiscussionThreadResponse,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validated),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async addReply(
      threadId: string,
      input: CreateDiscussionReplyInput,
      reqOptions?: DiscussionRequestOptions
    ): Promise<AddDiscussionReplyResponse> {
      const validated = CreateDiscussionReplyInputSchema.parse(input);
      return api.requestJson(
        `/api/discussions/threads/${encodeURIComponent(threadId)}/replies`,
        parseAddDiscussionReplyResponse,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validated),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async deleteComment(
      commentId: string,
      reqOptions?: DiscussionRequestOptions
    ): Promise<DeleteDiscussionCommentResponse> {
      return api.requestJson(
        `/api/discussions/comments/${encodeURIComponent(commentId)}`,
        parseDeleteDiscussionCommentResponse,
        {
          method: 'DELETE',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async getRevisionSnapshot(
      revisionId: number,
      reqOptions?: DiscussionRequestOptions
    ): Promise<RevisionSnapshotResponse> {
      const safeRevId = Math.trunc(revisionId);
      return api.requestJson(
        `/api/revisions/${encodeURIComponent(String(safeRevId))}`,
        parseRevisionSnapshotResponse,
        reqOptions?.signal ? { signal: reqOptions.signal } : {}
      );
    },

    async getResearchRequestCounts(
      reqOptions?: DiscussionRequestOptions
    ): Promise<ResearchQueueCountsResponse | null> {
      try {
        return await api.requestJson(
          '/api/research-requests/counts',
          parseResearchQueueCountsResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async listResearchRequests(
      status?: DiscussionThreadStatus,
      reqOptions?: DiscussionRequestOptions
    ): Promise<ResearchQueueListResponse | null> {
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      try {
        return await api.requestJson(
          `/api/research-requests${qs}`,
          parseResearchQueueListResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async claimResearchRequest(
      threadId: string,
      reqOptions?: DiscussionRequestOptions
    ): Promise<ClaimResearchRequestResponse> {
      return api.requestJson(
        `/api/research-requests/${encodeURIComponent(threadId)}/claim`,
        parseClaimResearchRequestResponse,
        {
          method: 'POST',
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async completeResearchRequest(
      threadId: string,
      input: CompleteResearchRequestInput,
      reqOptions?: DiscussionRequestOptions
    ): Promise<CompleteResearchRequestResponse> {
      const validated = CompleteResearchRequestInputSchema.parse(input);
      return api.requestJson(
        `/api/research-requests/${encodeURIComponent(threadId)}/complete`,
        parseCompleteResearchRequestResponse,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validated),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async getPreferences(
      reqOptions?: DiscussionRequestOptions
    ): Promise<DiscussionPreferencesResponse | null> {
      try {
        return await api.requestJson(
          '/api/discussions/preferences',
          parseDiscussionPreferencesResponse,
          reqOptions?.signal ? { signal: reqOptions.signal } : {}
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return null;
        }
        throw err;
      }
    },

    async setPreferences(
      input: {
        readonly research_email_opt_out?: boolean | undefined;
        readonly discussion_reply_email_opt_out?: boolean | undefined;
        readonly research_request_alert_opt_out?: boolean | undefined;
      },
      reqOptions?: DiscussionRequestOptions
    ): Promise<DiscussionPreferencesResponse> {
      const payload: Record<string, boolean> = {};
      if (input.research_email_opt_out !== undefined) {
        payload['research_email_opt_out'] = Boolean(input.research_email_opt_out);
      }
      if (input.discussion_reply_email_opt_out !== undefined) {
        payload['discussion_reply_email_opt_out'] = Boolean(input.discussion_reply_email_opt_out);
      }
      if (input.research_request_alert_opt_out !== undefined) {
        payload['research_request_alert_opt_out'] = Boolean(input.research_request_alert_opt_out);
      }
      return api.requestJson('/api/discussions/preferences', parseDiscussionPreferencesResponse, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },
  };
}

export { createUnavailableDiscussionsClient } from './unavailableDiscussionsClient.js';
