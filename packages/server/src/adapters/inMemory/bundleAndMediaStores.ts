import {
  type ArchiveBundle,
  type ArchiveRawSnapshot,
  applyOnboardingPatch,
  asRevisionId,
  type BundleCache,
  type CachedBundleObject,
  type Clock,
  compileArchive,
  createDefaultUserOnboardingState,
  extractCollectionsFromSnapshot,
  type KinloomSiteConfig,
  type MediaByteRange,
  type MediaMultipartUploadedPart,
  type MediaMultipartUploadHandle,
  MediaRangeNotSatisfiableError,
  type MediaStore,
  type PluginSettingScalarValue,
  type PluginSettingsSecretWriteOp,
  type PluginSettingsStore,
  type Pronunciation,
  type PronunciationLexiconStore,
  patchCompiledBundle,
  type RevisionId,
  type RevisionRecord,
  resolveMediaByteRange,
  type Sha256Hex,
  type StoredMediaObject,
  type StoredPluginSecretMetadata,
  type StoredPluginSettingsRecord,
  type StoredUserOnboardingRecord,
  type UpdateOnboardingStateRequest,
  type UserOnboardingStore,
} from '@kinloom/core';
import { bytesToStream, matchesIfNoneMatch, readStreamToBytes, sha256Bytes, toHex } from '../../crypto.js';

/**
 * In-memory incremental BundleCache using @kinloom/core patchCompiledBundle + compileArchive.
 */
export class InMemoryIncrementalBundleCache implements BundleCache {
  readonly adapterKind = 'in-memory';
  private readonly siteConfig: KinloomSiteConfig;
  private readonly clock: Clock;
  private cached: CachedBundleObject | null = null;
  private cachedBundle: ArchiveBundle | null = null;
  public rebuildCount = 0;
  public incrementalPatchCount = 0;

  constructor(siteConfig: KinloomSiteConfig, clock: Clock) {
    this.siteConfig = siteConfig;
    this.clock = clock;
  }

  invalidate(): void {
    this.cached = null;
    this.cachedBundle = null;
  }

  async getCached(
    ifNoneMatch: string | null
  ): Promise<
    | { status: 'not_modified'; etag: string }
    | { status: 'hit'; object: CachedBundleObject }
    | { status: 'miss' }
  > {
    if (!this.cached) {
      return { status: 'miss' };
    }
    if (matchesIfNoneMatch(ifNoneMatch, this.cached.etag)) {
      return { status: 'not_modified', etag: this.cached.etag };
    }
    return {
      status: 'hit',
      object: {
        ...this.cached,
      },
    };
  }

  async rebuildAndStore(snapshot: ArchiveRawSnapshot): Promise<CachedBundleObject> {
    const collections = extractCollectionsFromSnapshot(snapshot);
    const generatedAt = this.clock.nowIso();
    const { bundle } = compileArchive({
      ...collections,
      siteConfig: this.siteConfig,
      mode: 'private',
      generatedAt,
      maxRevisionId: snapshot.head_revision_id,
    });
    this.rebuildCount += 1;
    return this.storeBundle(bundle, snapshot.head_revision_id, generatedAt);
  }

  async tryApplyMutationsFromMemo(mutations: readonly RevisionRecord[]): Promise<CachedBundleObject | null> {
    const first = mutations[0];
    if (!this.cached || !this.cachedBundle || first === undefined) {
      return null;
    }
    if (this.cached.revision_id !== first.revision_id - 1) {
      return null;
    }
    return this.applyMutationsAndStore(this.cachedBundle, mutations);
  }

  async applyMutationsAndStore(
    previous: ArchiveBundle,
    mutations: readonly RevisionRecord[]
  ): Promise<CachedBundleObject> {
    const generatedAt = this.clock.nowIso();
    const patched = patchCompiledBundle(previous, mutations, this.siteConfig, 'private', {
      generatedAt,
    });
    let maxRev = previous.meta.max_revision_id ?? 0;
    for (const m of mutations) {
      if (m.revision_id > maxRev) {
        maxRev = m.revision_id;
      }
    }
    this.incrementalPatchCount += 1;
    return this.storeBundle(patched, asRevisionId(maxRev), generatedAt);
  }

  private storeBundle(
    bundle: ArchiveBundle,
    revisionId: RevisionId,
    generatedAt: string
  ): CachedBundleObject {
    if (this.cached && this.cached.revision_id > revisionId) {
      return { ...this.cached };
    }
    const serialized = JSON.stringify(bundle);
    let byteLength = serialized.length;
    for (let i = 0; i < serialized.length; i += 1) {
      const code = serialized.charCodeAt(i);
      if (code < 0x80) continue;
      if (code < 0x800) {
        byteLength += 1;
      } else if (
        code >= 0xd800 &&
        code <= 0xdbff &&
        i + 1 < serialized.length &&
        (serialized.charCodeAt(i + 1) & 0xfc00) === 0xdc00
      ) {
        byteLength += 2;
        i += 1;
      } else {
        byteLength += 2;
      }
    }
    const object: CachedBundleObject = {
      etag: `"r${revisionId}"`,
      revision_id: revisionId,
      body: serialized,
      byteLength,
      generated_at: generatedAt,
      parsedBundle: bundle,
    };
    this.cached = object;
    this.cachedBundle = bundle;
    return object;
  }
}

interface StoredBlobEntry {
  bytes: Uint8Array;
  contentType: string;
  sha256?: Sha256Hex | undefined;
}

interface ActiveMultipartUpload {
  readonly key: string;
  readonly contentType: string;
  readonly sha256?: Sha256Hex | undefined;
  readonly parts: Map<number, { readonly bytes: Uint8Array; readonly etag: string }>;
}

/**
 * In-memory content-addressed MediaStore with HTTP 206 byte-range slice and multipart upload support.
 */
export class InMemoryMediaStore implements MediaStore {
  readonly adapterKind = 'in-memory';
  private readonly blobs = new Map<string, StoredBlobEntry>();
  private readonly multipartUploads = new Map<string, ActiveMultipartUpload>();
  private nextUploadSeq = 0;
  public putCount = 0;

  async head(key: string): Promise<{
    exists: boolean;
    sizeBytes?: number;
    contentType?: string;
    sha256?: Sha256Hex;
    etag?: string;
  }> {
    const entry = this.blobs.get(key);
    if (!entry) {
      return { exists: false };
    }
    return {
      exists: true,
      sizeBytes: entry.bytes.byteLength,
      contentType: entry.contentType,
      ...(entry.sha256 !== undefined ? { sha256: entry.sha256 } : {}),
    };
  }

  async put(params: {
    key: string;
    body: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>;
    contentType: string;
    sha256?: Sha256Hex | undefined;
  }): Promise<void> {
    const bytes =
      params.body instanceof ArrayBuffer
        ? new Uint8Array(params.body.slice(0))
        : params.body instanceof Uint8Array
          ? new Uint8Array(params.body)
          : await readStreamToBytes(params.body);
    this.blobs.set(params.key, {
      bytes,
      contentType: params.contentType,
      ...(params.sha256 !== undefined ? { sha256: params.sha256 } : {}),
    });
    this.putCount += 1;
  }

  async get(key: string, options?: { range?: MediaByteRange }): Promise<StoredMediaObject | null> {
    const entry = this.blobs.get(key);
    if (!entry) {
      return null;
    }
    const total = entry.bytes.byteLength;
    if (options?.range) {
      const resolved = resolveMediaByteRange(options.range, total);
      if (!resolved) {
        throw new MediaRangeNotSatisfiableError(total);
      }
      const slice = entry.bytes.slice(resolved.start, resolved.end + 1);
      return {
        key,
        contentType: entry.contentType,
        sizeBytes: slice.byteLength,
        ...(entry.sha256 !== undefined ? { sha256: entry.sha256 } : {}),
        body: bytesToStream(slice),
        range: {
          start: resolved.start,
          end: resolved.end,
          total,
        },
      };
    }

    return {
      key,
      contentType: entry.contentType,
      sizeBytes: total,
      ...(entry.sha256 !== undefined ? { sha256: entry.sha256 } : {}),
      body: bytesToStream(entry.bytes),
    };
  }

  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
  }

  async createMultipartUpload(
    key: string,
    options?: {
      readonly contentType?: string | undefined;
      readonly sha256?: Sha256Hex | undefined;
    }
  ): Promise<MediaMultipartUploadHandle> {
    this.nextUploadSeq += 1;
    const uploadId = `mpu_${this.nextUploadSeq}`;
    this.multipartUploads.set(`${key}\0${uploadId}`, {
      key,
      contentType: options?.contentType ?? 'application/octet-stream',
      ...(options?.sha256 !== undefined ? { sha256: options.sha256 } : {}),
      parts: new Map(),
    });
    return { uploadId, key };
  }

  async uploadMultipartPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Uint8Array | ReadableStream<Uint8Array>
  ): Promise<MediaMultipartUploadedPart> {
    const upload = this.multipartUploads.get(`${key}\0${uploadId}`);
    if (!upload) {
      throw new Error(`Multipart upload '${uploadId}' for key '${key}' was not found.`);
    }
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new Error(`Invalid multipart partNumber: ${partNumber}.`);
    }
    const bytes = body instanceof Uint8Array ? new Uint8Array(body) : await readStreamToBytes(body);
    const etag = toHex(await sha256Bytes(bytes));
    upload.parts.set(partNumber, { bytes, etag });
    return { partNumber, etag };
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: readonly MediaMultipartUploadedPart[]
  ): Promise<void> {
    const mapKey = `${key}\0${uploadId}`;
    const upload = this.multipartUploads.get(mapKey);
    if (!upload) {
      throw new Error(`Multipart upload '${uploadId}' for key '${key}' was not found.`);
    }
    if (parts.length === 0) {
      throw new Error('Cannot complete multipart upload with zero parts.');
    }
    const ordered = [...parts].toSorted((a, b) => a.partNumber - b.partNumber);
    const seen = new Set<number>();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    for (const part of ordered) {
      if (seen.has(part.partNumber)) {
        throw new Error(`Duplicate multipart partNumber ${part.partNumber}.`);
      }
      seen.add(part.partNumber);
      const storedPart = upload.parts.get(part.partNumber);
      if (!storedPart || storedPart.etag !== part.etag) {
        throw new Error(`Multipart part ${part.partNumber} is missing or has a mismatched etag.`);
      }
      chunks.push(storedPart.bytes);
      totalBytes += storedPart.bytes.byteLength;
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.blobs.set(key, {
      bytes: merged,
      contentType: upload.contentType,
      ...(upload.sha256 !== undefined ? { sha256: upload.sha256 } : {}),
    });
    this.multipartUploads.delete(mapKey);
    this.putCount += 1;
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    this.multipartUploads.delete(`${key}\0${uploadId}`);
  }
}

export class InMemoryPronunciationLexiconStore implements PronunciationLexiconStore {
  readonly adapterKind = 'in-memory';
  private readonly entries = new Map<string, Pronunciation>();

  async list(): Promise<Record<string, Pronunciation>> {
    const out: Record<string, Pronunciation> = {};
    for (const [term, entry] of [...this.entries.entries()].toSorted(([a], [b]) => a.localeCompare(b))) {
      out[term] = structuredClone(entry);
    }
    return out;
  }

  async upsert(
    term: string,
    entry: Pronunciation,
    _updatedBy: string,
    _updatedAt: string
  ): Promise<Pronunciation> {
    const clone = structuredClone(entry);
    this.entries.set(term, clone);
    return structuredClone(clone);
  }

  async delete(term: string): Promise<void> {
    this.entries.delete(term);
  }
}

interface InMemoryStoredSecret {
  readonly value: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

/**
 * In-memory PluginSettingsStore keeping non-secret settings and write-only secrets
 * in separate maps so metadata queries never touch secret plaintext.
 */
export class InMemoryPluginSettingsStore implements PluginSettingsStore {
  readonly adapterKind = 'in-memory';
  private readonly settingsByPlugin = new Map<string, StoredPluginSettingsRecord>();
  private readonly secretsByPlugin = new Map<string, Map<string, InMemoryStoredSecret>>();

  async getSettings(pluginId: string): Promise<StoredPluginSettingsRecord | null> {
    const existing = this.settingsByPlugin.get(pluginId);
    if (!existing) {
      return null;
    }
    return {
      plugin_id: existing.plugin_id,
      values: { ...existing.values },
      updated_at: existing.updated_at,
      updated_by: existing.updated_by,
    };
  }

  async getSecretMetadata(pluginId: string): Promise<Readonly<Record<string, StoredPluginSecretMetadata>>> {
    const secrets = this.secretsByPlugin.get(pluginId);
    if (!secrets) {
      return {};
    }
    const out: Record<string, StoredPluginSecretMetadata> = {};
    for (const [key, entry] of secrets.entries()) {
      out[key] = {
        configured: true,
        updated_at: entry.updatedAt,
      };
    }
    return out;
  }

  async getSecretValue(pluginId: string, fieldKey: string): Promise<string | null> {
    return this.secretsByPlugin.get(pluginId)?.get(fieldKey)?.value ?? null;
  }

  async savePluginSettings(params: {
    readonly pluginId: string;
    readonly values: Readonly<Record<string, PluginSettingScalarValue>>;
    readonly secretMutations: readonly PluginSettingsSecretWriteOp[];
    readonly updatedBy: string;
    readonly updatedAt: string;
  }): Promise<{
    readonly settings: StoredPluginSettingsRecord;
    readonly secretMetadata: Readonly<Record<string, StoredPluginSecretMetadata>>;
  }> {
    const record: StoredPluginSettingsRecord = {
      plugin_id: params.pluginId,
      values: { ...params.values },
      updated_at: params.updatedAt,
      updated_by: params.updatedBy,
    };
    this.settingsByPlugin.set(params.pluginId, record);

    if (params.secretMutations.length > 0) {
      let secretMap = this.secretsByPlugin.get(params.pluginId);
      if (!secretMap) {
        secretMap = new Map<string, InMemoryStoredSecret>();
        this.secretsByPlugin.set(params.pluginId, secretMap);
      }
      for (const mutation of params.secretMutations) {
        if (mutation.action === 'clear') {
          secretMap.delete(mutation.key);
        } else if (mutation.action === 'set' && mutation.value !== undefined) {
          secretMap.set(mutation.key, {
            value: mutation.value,
            updatedAt: params.updatedAt,
            updatedBy: params.updatedBy,
          });
        }
      }
    }

    return {
      settings: {
        plugin_id: record.plugin_id,
        values: { ...record.values },
        updated_at: record.updated_at,
        updated_by: record.updated_by,
      },
      secretMetadata: await this.getSecretMetadata(params.pluginId),
    };
  }
}

export class InMemoryUserOnboardingStore implements UserOnboardingStore {
  readonly adapterKind = 'in-memory';
  private readonly records = new Map<string, StoredUserOnboardingRecord>();

  private cloneRecord(record: StoredUserOnboardingRecord): StoredUserOnboardingRecord {
    return {
      email: record.email,
      first_login_pending: record.first_login_pending,
      state: {
        ...record.state,
        completed_step_ids: [...record.state.completed_step_ids],
        skipped_step_ids: [...record.state.skipped_step_ids],
        completed_chapter_ids: [...record.state.completed_chapter_ids],
      },
    };
  }

  async get(email: string): Promise<StoredUserOnboardingRecord | null> {
    const existing = this.records.get(email.trim().toLowerCase());
    return existing ? this.cloneRecord(existing) : null;
  }

  async markFirstLoginIfUnset(email: string, nowIso: string): Promise<StoredUserOnboardingRecord> {
    const normalized = email.trim().toLowerCase();
    const existing = this.records.get(normalized);
    if (existing) {
      return this.cloneRecord(existing);
    }
    const created: StoredUserOnboardingRecord = {
      email: normalized,
      first_login_pending: true,
      state: createDefaultUserOnboardingState(nowIso),
    };
    this.records.set(normalized, created);
    return this.cloneRecord(created);
  }

  async patch(
    email: string,
    mutation: UpdateOnboardingStateRequest,
    nowIso: string
  ): Promise<StoredUserOnboardingRecord> {
    const normalized = email.trim().toLowerCase();
    const existing = this.records.get(normalized) ?? {
      email: normalized,
      first_login_pending: false,
      state: createDefaultUserOnboardingState(null),
    };
    const next = applyOnboardingPatch(existing, mutation, nowIso);
    const updated: StoredUserOnboardingRecord = {
      email: normalized,
      first_login_pending: next.first_login_pending,
      state: next.state,
    };
    this.records.set(normalized, updated);
    return this.cloneRecord(updated);
  }
}
