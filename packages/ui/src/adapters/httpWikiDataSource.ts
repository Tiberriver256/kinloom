import type {
  AdminDataSource,
  ArchiveAuthProviders,
  ArchiveBundle,
  ArchiveCapabilities,
  ArchiveDataSource,
  ArchiveSessionState,
  BatchId,
  CalendarTokenResponse,
  EntityPayload,
  EntityType,
  EntityWriteInput,
  GeneratedPronunciationAudioResult,
  GeneratePronunciationAudioInput,
  InvitePreviewDestination,
  InvitePreviewDestinationKind,
  InvitePreviewResponse,
  MediaChecklistItem,
  MediaItem,
  OgPreviewDestinationResponse,
  OgPreviewKeyResponse,
  OnboardingSessionResponse,
  OptimisticConflictError,
  PersonalShareInviteResponse,
  PodcastTokenResponse,
  Pronunciation,
  PronunciationLexicon,
  ReadingsBundle,
  RevisionBatchMeta,
  RevisionId,
  RevisionQuery,
  RevisionRecord,
  SendInviteEmailResponse,
  StewardReviewStamp,
  TalkComment,
  UpdateOnboardingStateRequest,
  UpsertPronunciationTermResult,
} from '@kinloom/core';
import {
  tryValidateArchiveBundle,
  tryValidateMediaChecklistItems,
  tryValidateReadingsBundle,
} from '@kinloom/core';
import type { DiscussionsClient } from '../lib/discussionModel.js';
import { trackedImport } from '../lib/trackedImport.js';
import { createHttpDiscussionsClient } from './discussionsClient.js';
import { createHttpAdminDataSource } from './httpWiki/adminClient.js';
import {
  ApiClientError,
  type HttpWikiDataSourceOptions,
  normalizeAssetBase,
  normalizeConflict,
  parseErrorEnvelope,
  stripTrailingSlash,
} from './httpWiki/httpClient.js';
import {
  parseBatchRevertResponse,
  parseEntityGetResponse,
  parseEntityWriteResponse,
  parseGeneratedPronunciationAudioResponse,
  parseMagicLinkResponse,
  parseMediaUploadResponse,
  parseOnboardingSessionResponse,
  parsePronunciationLexiconResponse,
  parseRevisionListResponse,
  parseRevisionOnlyResponse,
  parseSendInviteEmailResponse,
  parseSessionResponse,
  parseStewardReviewResponse,
  parseTalkCommentListResponse,
  parseTalkCommentResponse,
  parseUpsertPronunciationTermResponse,
} from './httpWiki/responseParsers.js';

export type {
  CreatedAgentTokenResponse,
  CreatedInviteResponse,
  PublicAgentTokenRecord,
} from '@kinloom/core';
export type { HttpWikiDataSourceOptions };
export {
  ApiClientError,
  parseOnboardingSessionResponse,
  parsePronunciationLexiconResponse,
  parseSessionResponse,
};

/**
 * Live HTTP Wiki adapter implementing ArchiveDataSource with segregated `admin` sub-port.
 */
const INVITE_PREVIEW_DESTINATION_KIND_MAP: Readonly<Record<InvitePreviewDestinationKind, true>> = {
  person: true,
  place: true,
  tree: true,
  map: true,
  kinship: true,
  stories: true,
  story: true,
  recipes: true,
  recipe: true,
  book: true,
  podcast: true,
  time: true,
  evidence: true,
  places: true,
  media: true,
};

const INVITE_PREVIEW_DESTINATION_KINDS: ReadonlySet<InvitePreviewDestinationKind> = new Set(
  Object.keys(INVITE_PREVIEW_DESTINATION_KIND_MAP) as InvitePreviewDestinationKind[]
);

function isSafeRelativeOgImageUrl(url: string): boolean {
  if (!url.startsWith('/og/') || url.includes('\\')) {
    return false;
  }
  const pathOnly = url.split(/[?#]/, 1)[0] ?? '';
  if (pathOnly.includes('//')) {
    return false;
  }
  const segments = pathOnly.slice(1).split('/');
  return !segments.some((segment) => segment === '.' || segment === '..');
}

export function parseInvitePreviewDestination(raw: unknown): InvitePreviewDestination | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const record = raw as { kind?: unknown; title?: unknown; description?: unknown; imageUrl?: unknown };
  if (
    typeof record.kind !== 'string' ||
    !INVITE_PREVIEW_DESTINATION_KINDS.has(record.kind as InvitePreviewDestinationKind) ||
    typeof record.title !== 'string'
  ) {
    return null;
  }
  const title = record.title.trim();
  if (!title) {
    return null;
  }
  const description = typeof record.description === 'string' ? record.description.trim() : '';
  const rawImageUrl = typeof record.imageUrl === 'string' ? record.imageUrl.trim() : '';
  const imageUrl = isSafeRelativeOgImageUrl(rawImageUrl) ? rawImageUrl : '';
  return {
    kind: record.kind as InvitePreviewDestinationKind,
    title,
    ...(description ? { description } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  };
}

export class HttpWikiDataSource implements ArchiveDataSource {
  readonly admin: AdminDataSource;
  readonly discussions: DiscussionsClient;
  private readonly apiBase: string;
  private readonly assetBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly hasReadingsOption?: boolean | undefined;
  private readonly hasMediaChecklistOption?: boolean | undefined;
  private cachedCapabilities: ArchiveCapabilities | null = null;
  private cachedBundle: ArchiveBundle | null = null;
  private cachedEtag: string | null = null;
  private cachedPrincipalKey: string | null = null;
  private cacheGeneration = 0;

  constructor(options: HttpWikiDataSourceOptions = {}) {
    this.apiBase = stripTrailingSlash(options.apiBaseUrl ?? '');
    this.assetBase = normalizeAssetBase(options.assetBaseUrl);
    this.hasReadingsOption = options.hasReadings;
    this.hasMediaChecklistOption = options.hasMediaChecklist;
    this.cachedCapabilities = options.initialCapabilities ?? null;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.admin = createHttpAdminDataSource({
      apiUrl: (path) => this.apiUrl(path),
      fetchImpl: this.fetchImpl,
      requestJson: (path, parse, init) => this.requestJson(path, parse, init),
    });
    this.discussions = createHttpDiscussionsClient({
      apiBaseUrl: this.apiBase,
      fetchImpl: this.fetchImpl,
    });
  }

  private apiUrl(path: string): string {
    return `${this.apiBase}${path}`;
  }

  private async requestJson<T>(path: string, parse: (raw: unknown) => T, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchImpl(this.apiUrl(path), {
      credentials: 'same-origin',
      ...init,
      headers: {
        accept: 'application/json',
        ...init.headers,
      },
    });
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }
    try {
      const raw: unknown = await res.json();
      return parse(raw);
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid response payload from ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private hasBrowserIndexedDb(): boolean {
    try {
      const factory = globalThis.indexedDB;
      return Boolean(factory && typeof factory.open === 'function');
    } catch {
      return false;
    }
  }

  private loadBundleIdbCache(): Promise<typeof import('./httpWiki/bundleIdbCache.js')> {
    return trackedImport(() => import('./httpWiki/bundleIdbCache.js'));
  }

  canUsePersistedArchiveCache(): boolean {
    return this.hasBrowserIndexedDb();
  }

  clearInMemoryArchiveCache(): void {
    this.cacheGeneration += 1;
    this.cachedBundle = null;
    this.cachedEtag = null;
    this.cachedPrincipalKey = null;
  }

  async readCachedArchive(
    principalKey: string
  ): Promise<{ bundle: ArchiveBundle; etag: string | null } | null> {
    if (this.cachedPrincipalKey !== null && this.cachedPrincipalKey !== principalKey) {
      this.cachedBundle = null;
      this.cachedEtag = null;
      this.cachedPrincipalKey = null;
    }
    if (!this.hasBrowserIndexedDb()) {
      return null;
    }
    const generation = this.cacheGeneration;
    try {
      const mod = await this.loadBundleIdbCache();
      if (this.cacheGeneration !== generation) {
        return null;
      }
      const key = mod.buildArchiveCacheKey({
        origin: mod.resolveCurrentOrigin(),
        apiBase: this.apiBase,
        principalKey,
      });
      const entry = await mod.readCachedArchiveBundle(key);
      if (!entry || this.cacheGeneration !== generation) {
        return null;
      }
      if (this.cachedBundle === null || this.cachedPrincipalKey !== principalKey) {
        this.cachedBundle = entry.bundle;
        this.cachedEtag = entry.etag;
        this.cachedPrincipalKey = principalKey;
      }
      return { bundle: entry.bundle, etag: entry.etag };
    } catch {
      return null;
    }
  }

  async writeCachedArchive(
    principalKey: string,
    entry: { bundle: ArchiveBundle; etag: string | null }
  ): Promise<void> {
    const generation = this.cacheGeneration;
    this.cachedPrincipalKey = principalKey;
    if (!this.hasBrowserIndexedDb()) {
      return;
    }
    try {
      const mod = await this.loadBundleIdbCache();
      if (this.cacheGeneration !== generation) {
        return;
      }
      const key = mod.buildArchiveCacheKey({
        origin: mod.resolveCurrentOrigin(),
        apiBase: this.apiBase,
        principalKey,
      });
      await mod.writeCachedArchiveBundle(key, {
        bundle: entry.bundle,
        etag: entry.etag,
      });
    } catch {
      // Ignore storage persistence errors so archive loading never fails.
    }
  }

  async clearPersistedArchiveCache(): Promise<void> {
    this.clearInMemoryArchiveCache();
    if (!this.hasBrowserIndexedDb()) {
      return;
    }
    try {
      const mod = await this.loadBundleIdbCache();
      await mod.clearCachedArchiveBundles();
    } catch {
      // Ignore storage clear errors so sign-out never fails.
    }
  }

  async loadArchive(options?: { ifNoneMatch?: string }): Promise<{
    bundle: ArchiveBundle;
    etag: string | null;
    notModified: boolean;
  }> {
    const generation = this.cacheGeneration;
    const headers: Record<string, string> = { accept: 'application/json' };
    const candidateEtag = options?.ifNoneMatch ?? this.cachedEtag ?? undefined;
    if (candidateEtag) {
      headers['if-none-match'] = candidateEtag;
    }

    let res = await this.fetchImpl(this.apiUrl('/api/bundle'), {
      credentials: 'same-origin',
      headers,
    });

    if (res.status === 304) {
      if (this.cachedBundle) {
        const resolvedEtag = res.headers.get('etag') ?? candidateEtag ?? this.cachedEtag;
        if (this.cacheGeneration === generation) {
          this.cachedEtag = resolvedEtag;
        }
        return {
          bundle: this.cachedBundle,
          etag: resolvedEtag,
          notModified: true,
        };
      }
      // Recover cleanly if a conditional request got 304 after in-memory state was cleared.
      res = await this.fetchImpl(this.apiUrl('/api/bundle'), {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        void this.clearPersistedArchiveCache();
      }
      throw await parseErrorEnvelope(res);
    }

    let raw: unknown;
    try {
      raw = await res.json();
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid archive bundle payload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    let bundle = tryValidateArchiveBundle(raw);
    if (bundle === null) {
      try {
        const { ArchiveBundleSchema } = await trackedImport(
          () => import('@kinloom/core/schemas/bundle-lazy')
        );
        bundle = ArchiveBundleSchema.parse(raw);
      } catch (err) {
        throw new ApiClientError(
          res.status,
          'INVALID_API_RESPONSE',
          `Invalid archive bundle payload: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    const etag = res.headers.get('etag');
    if (this.cacheGeneration === generation) {
      this.cachedBundle = bundle;
      this.cachedEtag = etag;
    }

    return { bundle, etag, notModified: false };
  }

  async loadReadings(): Promise<ReadingsBundle | null> {
    if (
      this.hasReadingsOption === false ||
      (this.hasReadingsOption === undefined && this.cachedCapabilities?.hasReadings === false)
    ) {
      return null;
    }
    const res = await this.fetchImpl(`${this.assetBase}data/readings.json`, {
      credentials: 'same-origin',
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }
    try {
      const raw: unknown = await res.json();
      const fast = tryValidateReadingsBundle(raw);
      if (fast !== null) {
        return fast;
      }
      const { ReadingsBundleSchema } = await trackedImport(() => import('@kinloom/core/schemas/bundle-lazy'));
      return ReadingsBundleSchema.parse(raw);
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid readings payload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async loadMediaChecklist(): Promise<MediaChecklistItem[]> {
    if (
      this.hasMediaChecklistOption === false ||
      (this.hasMediaChecklistOption === undefined && this.cachedCapabilities?.hasMediaChecklist === false)
    ) {
      return [];
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.assetBase}data/media-checklist.json`, {
        credentials: 'same-origin',
      });
    } catch {
      return [];
    }
    if (!res.ok) {
      return [];
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid media checklist payload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (typeof raw !== 'object' || raw === null || !('items' in raw) || !Array.isArray(raw.items)) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        'Invalid media checklist payload: expected object with items array'
      );
    }
    const fast = tryValidateMediaChecklistItems(raw.items);
    if (fast !== null) {
      return fast;
    }
    try {
      const { MediaChecklistItemSchema } = await trackedImport(
        () => import('@kinloom/core/schemas/bundle-lazy')
      );
      return raw.items.map((item) => MediaChecklistItemSchema.parse(item));
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid media checklist payload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async getSession(options?: { signal?: AbortSignal }): Promise<{
    session: ArchiveSessionState;
    capabilities: ArchiveCapabilities;
    authProviders?: ArchiveAuthProviders;
  }> {
    const result = await this.requestJson(
      '/api/auth/me',
      parseSessionResponse,
      options?.signal ? { signal: options.signal } : {}
    );
    this.cachedCapabilities = result.capabilities;
    return result;
  }

  async getOnboardingState(options?: { signal?: AbortSignal }): Promise<OnboardingSessionResponse> {
    return this.requestJson('/api/auth/me/onboarding', parseOnboardingSessionResponse, {
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async updateOnboardingState(
    patch: UpdateOnboardingStateRequest,
    options?: { signal?: AbortSignal }
  ): Promise<OnboardingSessionResponse> {
    return this.requestJson('/api/auth/me/onboarding', parseOnboardingSessionResponse, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async getEntity(
    entityType: EntityType,
    entityId: string,
    options?: { signal?: AbortSignal }
  ): Promise<{
    entity: EntityPayload;
    current_revision_id: RevisionId;
    has_primary_source: boolean;
    deleted_at: string | null;
    updated_at: string;
  }> {
    return this.requestJson(
      `/api/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
      parseEntityGetResponse,
      options?.signal ? { signal: options.signal } : {}
    );
  }

  async createEntity(
    entityType: EntityType,
    input: EntityWriteInput
  ): Promise<{ entity: EntityPayload; revision: RevisionRecord; etag: string }> {
    return this.requestJson(`/api/entities/${encodeURIComponent(entityType)}`, parseEntityWriteResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async updateEntity(
    entityType: EntityType,
    entityId: string,
    input: EntityWriteInput,
    options?: { signal?: AbortSignal }
  ): Promise<
    | { ok: true; entity: EntityPayload; revision: RevisionRecord; etag: string }
    | { ok: false; conflict: OptimisticConflictError }
  > {
    const res = await this.fetchImpl(
      this.apiUrl(`/api/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`),
      {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(input),
        ...(options?.signal ? { signal: options.signal } : {}),
      }
    );

    if (res.status === 409) {
      const err = await parseErrorEnvelope(res);
      if (err.details !== undefined) {
        try {
          return { ok: false, conflict: normalizeConflict(err.details) };
        } catch {
          throw err;
        }
      }
      throw err;
    }
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }

    try {
      const raw: unknown = await res.json();
      const parsed = parseEntityWriteResponse(raw);
      return { ok: true, ...parsed };
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid response payload from /api/entities/${entityType}/${entityId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async deleteEntity(
    entityType: EntityType,
    entityId: string,
    input: { expected_parent_revision_id: RevisionId; summary: string }
  ): Promise<{ revision: RevisionRecord; etag: string }> {
    return this.requestJson(
      `/api/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
      parseRevisionOnlyResponse,
      {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }
    );
  }

  async restoreEntity(
    entityType: EntityType,
    entityId: string,
    input: { expected_parent_revision_id: RevisionId; data?: EntityPayload; summary: string }
  ): Promise<{ entity: EntityPayload; revision: RevisionRecord; etag: string }> {
    return this.requestJson(
      `/api/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}/restore`,
      parseEntityWriteResponse,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }
    );
  }

  async listRevisions(query: RevisionQuery = {}): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
    total?: number;
    batches?: Readonly<Record<string, RevisionBatchMeta>>;
  }> {
    const params = new URLSearchParams();
    if (query.entity_type) {
      params.set('entity_type', query.entity_type);
    }
    if (query.entity_id) {
      params.set('entity_id', query.entity_id);
    }
    if (query.batch_id) {
      params.set('batch_id', query.batch_id);
    }
    if (query.author_type) {
      params.set('author_type', query.author_type);
    }
    if (query.change_kind) {
      params.set('change_kind', query.change_kind);
    }
    if (query.from) {
      params.set('from', query.from);
    }
    if (query.to) {
      params.set('to', query.to);
    }
    if (query.cursor !== undefined) {
      params.set('cursor', String(query.cursor));
    }
    if (query.limit !== undefined) {
      params.set('limit', String(query.limit));
    }
    const qs = params.toString();
    return this.requestJson(`/api/revisions${qs ? `?${qs}` : ''}`, parseRevisionListResponse);
  }

  async revertRevision(
    revisionId: RevisionId,
    summary?: string
  ): Promise<{ revision: RevisionRecord; etag: string }> {
    return this.requestJson(`/api/revisions/${revisionId}/revert`, parseRevisionOnlyResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(summary ? { summary } : {}),
    });
  }

  async revertBatch(
    batchId: BatchId,
    summary?: string
  ): Promise<{ revisions: readonly RevisionRecord[]; etag: string }> {
    return this.requestJson(`/api/batches/${encodeURIComponent(batchId)}/revert`, parseBatchRevertResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(summary ? { summary } : {}),
    });
  }

  async markRevisionReviewed(
    revisionId: RevisionId,
    note?: string | null
  ): Promise<{ review: StewardReviewStamp }> {
    return this.requestJson(`/api/revisions/${revisionId}/review`, parseStewardReviewResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(note ? { note } : {}),
    });
  }

  async clearRevisionReview(revisionId: RevisionId): Promise<void> {
    const res = await this.fetchImpl(this.apiUrl(`/api/revisions/${revisionId}/review`), {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (!res.ok && res.status !== 204) {
      throw await parseErrorEnvelope(res);
    }
  }

  async markBatchReviewed(batchId: BatchId, note?: string | null): Promise<{ review: StewardReviewStamp }> {
    return this.requestJson(
      `/api/batches/${encodeURIComponent(batchId)}/review`,
      parseStewardReviewResponse,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(note ? { note } : {}),
      }
    );
  }

  async clearBatchReview(batchId: BatchId): Promise<void> {
    const res = await this.fetchImpl(this.apiUrl(`/api/batches/${encodeURIComponent(batchId)}/review`), {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (!res.ok && res.status !== 204) {
      throw await parseErrorEnvelope(res);
    }
  }

  async uploadMedia(
    formData: FormData,
    options?: { signal?: AbortSignal }
  ): Promise<{ media: MediaItem; url: string; revision: RevisionRecord; etag: string }> {
    const res = await this.fetchImpl(this.apiUrl('/api/media/upload'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Kinloom-Changeset-Version': '1',
      },
      body: formData,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }
    try {
      const raw: unknown = await res.json();
      return parseMediaUploadResponse(raw);
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid response payload from /api/media/upload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async listTalkComments(entityType: EntityType, entityId: string): Promise<readonly TalkComment[]> {
    return this.requestJson(
      `/api/talk/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
      parseTalkCommentListResponse
    );
  }

  async postTalkComment(entityType: EntityType, entityId: string, bodyMd: string): Promise<TalkComment> {
    return this.requestJson(
      `/api/talk/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
      parseTalkCommentResponse,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body_md: bodyMd }),
      }
    );
  }

  async deleteTalkComment(entityType: EntityType, entityId: string, commentId: number): Promise<void> {
    const res = await this.fetchImpl(
      this.apiUrl(`/api/talk/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}/${commentId}`),
      { method: 'DELETE', credentials: 'same-origin' }
    );
    if (!res.ok && res.status !== 204) {
      throw await parseErrorEnvelope(res);
    }
  }

  async requestMagicLink(
    email: string,
    options?: { next?: string; inviteToken?: string; signal?: AbortSignal }
  ): Promise<{ sent: boolean }> {
    const payload: { email: string; next?: string; invite_token?: string } = { email };
    if (options?.next) {
      payload.next = options.next;
    }
    if (options?.inviteToken) {
      payload.invite_token = options.inviteToken;
    }
    return this.requestJson('/api/auth/magic-link/request', parseMagicLinkResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async logout(): Promise<void> {
    void this.clearPersistedArchiveCache();
    const res = await this.fetchImpl(this.apiUrl('/api/auth/logout'), {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (!res.ok && res.status !== 204) {
      throw await parseErrorEnvelope(res);
    }
  }

  async loadPronunciations(options?: { signal?: AbortSignal }): Promise<PronunciationLexicon | undefined> {
    const res = await this.fetchImpl(this.apiUrl('/api/pronunciations'), {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (res.status === 404) {
      return undefined;
    }
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }
    try {
      const raw: unknown = await res.json();
      return parsePronunciationLexiconResponse(raw);
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid pronunciations payload: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  async upsertPronunciationTerm(
    term: string,
    entry: Pronunciation,
    options?: { signal?: AbortSignal }
  ): Promise<UpsertPronunciationTermResult> {
    const trimmedTerm = term.trim();
    return this.requestJson(
      `/api/pronunciations/${encodeURIComponent(trimmedTerm)}`,
      parseUpsertPronunciationTermResponse,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(entry),
        ...(options?.signal ? { signal: options.signal } : {}),
      }
    );
  }

  async generatePronunciationAudio(
    input: GeneratePronunciationAudioInput,
    options?: { signal?: AbortSignal }
  ): Promise<GeneratedPronunciationAudioResult> {
    return this.requestJson('/api/pronunciation/generate', parseGeneratedPronunciationAudioResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async getOrCreatePersonalShareInvite(input?: {
    next?: string;
    label?: string;
  }): Promise<PersonalShareInviteResponse> {
    return this.requestJson(
      '/api/invites/personal',
      (raw): PersonalShareInviteResponse => {
        if (typeof raw !== 'object' || raw === null || !('share_url' in raw) || !('invite' in raw)) {
          throw new Error('Invalid personal share invite response');
        }
        return raw as PersonalShareInviteResponse;
      },
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input ?? {}),
      }
    );
  }

  async sendPersonalShareInviteEmail(input: {
    recipient_email: string;
    personal_note?: string;
    next?: string;
    page_title?: string;
    include_invite?: boolean;
  }): Promise<SendInviteEmailResponse> {
    return this.requestJson('/api/invites/personal/send-email', parseSendInviteEmailResponse, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }

  async mintOgPreviewKey(
    input: { readonly path: string },
    options?: { readonly signal?: AbortSignal }
  ): Promise<OgPreviewKeyResponse> {
    return this.requestJson(
      '/api/og/preview-key',
      (raw): OgPreviewKeyResponse => {
        if (typeof raw !== 'object' || raw === null || !('key' in raw)) {
          throw new Error('Invalid OG preview key response');
        }
        const record = raw as { key?: unknown; query_param?: unknown };
        if (record.key !== null && typeof record.key !== 'string') {
          throw new Error('Invalid OG preview key value');
        }
        return {
          key: record.key,
          query_param: 'og',
        };
      },
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        ...(options?.signal ? { signal: options.signal } : {}),
      }
    );
  }

  async previewOgDestination(
    input: { readonly path: string; readonly og: string },
    options?: { readonly signal?: AbortSignal }
  ): Promise<OgPreviewDestinationResponse> {
    const params = new URLSearchParams({
      path: input.path,
      og: input.og,
    });
    return this.requestJson(
      `/api/og/preview?${params.toString()}`,
      (raw): OgPreviewDestinationResponse => {
        if (typeof raw !== 'object' || raw === null || !('destination' in raw)) {
          throw new Error('Invalid OG preview response');
        }
        const record = raw as { destination?: unknown };
        return {
          destination: parseInvitePreviewDestination(record.destination),
        };
      },
      options?.signal ? { signal: options.signal } : undefined
    );
  }

  getGoogleSignInUrl(nextPath?: string, options?: { selectAccount?: boolean; inviteToken?: string }): string {
    const params = new URLSearchParams();
    if (nextPath) {
      params.set('next', nextPath);
    }
    if (options?.selectAccount) {
      params.set('select_account', '1');
    }
    if (options?.inviteToken) {
      params.set('invite_token', options.inviteToken);
    }
    const qs = params.toString();
    return this.apiUrl(`/api/auth/google/start${qs ? `?${qs}` : ''}`);
  }

  async previewInvite(
    token: string,
    options?: { next?: string; signal?: AbortSignal }
  ): Promise<InvitePreviewResponse> {
    const qs = options?.next && options.next !== '/' ? `?next=${encodeURIComponent(options.next)}` : '';
    return this.requestJson(
      `/api/auth/invite/${encodeURIComponent(token)}/preview${qs}`,
      (raw): InvitePreviewResponse => {
        if (typeof raw !== 'object' || raw === null || !('status' in raw)) {
          throw new Error('Invalid invite preview response');
        }
        const record = raw as {
          status?: unknown;
          label?: unknown;
          expires_at?: unknown;
          destination?: unknown;
        };
        const status = record.status;
        if (status !== 'active' && status !== 'expired' && status !== 'revoked' && status !== 'not_found') {
          throw new Error('Invalid invite preview status');
        }
        const destination = parseInvitePreviewDestination(record.destination);
        return {
          status,
          label: typeof record.label === 'string' ? record.label : null,
          expires_at: typeof record.expires_at === 'string' ? record.expires_at : null,
          ...(destination !== null || 'destination' in record ? { destination } : {}),
        };
      },
      options?.signal ? { signal: options.signal } : undefined
    );
  }

  getInviteGuestPreviewUrl(token: string, nextPath?: string): string {
    const base = `/api/auth/invite/${encodeURIComponent(token)}`;
    const qs = nextPath && nextPath !== '/' ? `?next=${encodeURIComponent(nextPath)}` : '';
    return this.apiUrl(`${base}${qs}`);
  }

  private requestFeedToken<T>(path: string, urlKey: string, label: string, method?: 'POST'): Promise<T> {
    return this.requestJson(
      path,
      (raw): T => {
        if (
          typeof raw !== 'object' ||
          raw === null ||
          !('token' in raw) ||
          !('feed_url' in raw) ||
          !(urlKey in raw)
        ) {
          throw new Error(`Invalid ${label} response`);
        }
        return raw as T;
      },
      method ? { method } : undefined
    );
  }

  async getCalendarToken(): Promise<CalendarTokenResponse> {
    return this.requestFeedToken('/api/calendar/token', 'webcal_url', 'calendar token');
  }

  async rotateCalendarToken(): Promise<CalendarTokenResponse> {
    return this.requestFeedToken(
      '/api/calendar/token/rotate',
      'webcal_url',
      'calendar token rotation',
      'POST'
    );
  }

  async getPodcastToken(): Promise<PodcastTokenResponse> {
    return this.requestFeedToken('/api/podcast/token', 'podcast_url', 'podcast token');
  }

  async rotatePodcastToken(): Promise<PodcastTokenResponse> {
    return this.requestFeedToken(
      '/api/podcast/token/rotate',
      'podcast_url',
      'podcast token rotation',
      'POST'
    );
  }
}

export function createHttpWikiDataSource(options?: HttpWikiDataSourceOptions): HttpWikiDataSource {
  return new HttpWikiDataSource(options);
}
