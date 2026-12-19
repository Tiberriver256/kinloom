import type {
  AddDiscussionReplyResponse,
  ClaimResearchRequestResponse,
  CompleteResearchRequestResponse,
  CreateDiscussionThreadResponse,
  DeleteDiscussionCommentResponse,
  DiscussionEntityListResponse,
  DiscussionPreferencesResponse,
  DiscussionsClient,
  ResearchQueueCountsResponse,
  ResearchQueueListResponse,
  RevisionSnapshotResponse,
} from '../lib/discussionModel.js';
import { ApiClientError } from './httpWiki/apiError.js';

function unavailableError(): ApiClientError {
  return new ApiClientError(
    501,
    'DISCUSSIONS_UNAVAILABLE',
    'Discussions require a live Kinloom archive server.'
  );
}

/**
 * Inert DiscussionsClient used on static demo builds and offline archives.
 * Never performs network requests and keeps Zod out of the initial static bundle.
 */
export function createUnavailableDiscussionsClient(): DiscussionsClient {
  return {
    isAvailable: false,
    async listDiscussions(): Promise<DiscussionEntityListResponse | null> {
      return null;
    },
    async createThread(): Promise<CreateDiscussionThreadResponse> {
      throw unavailableError();
    },
    async addReply(): Promise<AddDiscussionReplyResponse> {
      throw unavailableError();
    },
    async deleteComment(): Promise<DeleteDiscussionCommentResponse> {
      throw unavailableError();
    },
    async getRevisionSnapshot(): Promise<RevisionSnapshotResponse> {
      throw unavailableError();
    },
    async getResearchRequestCounts(): Promise<ResearchQueueCountsResponse | null> {
      return null;
    },
    async listResearchRequests(): Promise<ResearchQueueListResponse | null> {
      return null;
    },
    async claimResearchRequest(): Promise<ClaimResearchRequestResponse> {
      throw unavailableError();
    },
    async completeResearchRequest(): Promise<CompleteResearchRequestResponse> {
      throw unavailableError();
    },
    async getPreferences(): Promise<DiscussionPreferencesResponse | null> {
      return null;
    },
    async setPreferences(): Promise<DiscussionPreferencesResponse> {
      throw unavailableError();
    },
  };
}
