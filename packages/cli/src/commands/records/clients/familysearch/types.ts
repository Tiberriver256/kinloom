import type { HostAllowRule, UrlSecurityPolicy } from '../../runtime/http.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';

export type FamilySearchEnv = 'production' | 'beta' | 'integration';
export type FamilySearchAuthMode = 'oauth' | 'browser';
export type FamilySearchResolveMode = 'auto' | FamilySearchAuthMode;
export type FamilySearchSearchScope = 'records' | 'tree';
export type FamilySearchMemoryType = 'photo' | 'document' | 'story' | 'audio';
export type FamilySearchMemoryFilter = FamilySearchMemoryType | 'all';

export type FamilySearchErrorCode =
  | 'INTERACTIVE_HUMAN_AUTH_REQUIRED'
  | 'SESSION_EXPIRED'
  | 'ANTI_BOT_CHALLENGE'
  | 'INVALID_IDENTIFIER'
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED_HOST'
  | 'NOT_FOUND'
  | 'IMAGE_RESTRICTED'
  | 'IMAGE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TRANSPORT_ERROR'
  | 'OAUTH_STATE_MISMATCH'
  | 'OAUTH_ERROR'
  | 'BROWSER_UNAVAILABLE';

export interface FamilySearchEndpoints {
  readonly env: FamilySearchEnv;
  readonly webOrigin: string;
  readonly apiOrigin: string;
  readonly identOrigin: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
}

export const FAMILYSEARCH_ENDPOINTS: Readonly<Record<FamilySearchEnv, FamilySearchEndpoints>> = {
  production: {
    env: 'production',
    webOrigin: 'https://www.familysearch.org',
    apiOrigin: 'https://api.familysearch.org',
    identOrigin: 'https://ident.familysearch.org',
    authorizeUrl: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
    tokenUrl: 'https://ident.familysearch.org/cis-web/oauth2/v3/token',
  },
  beta: {
    env: 'beta',
    webOrigin: 'https://beta.familysearch.org',
    apiOrigin: 'https://apibeta.familysearch.org',
    identOrigin: 'https://identbeta.familysearch.org',
    authorizeUrl: 'https://identbeta.familysearch.org/cis-web/oauth2/v3/authorization',
    tokenUrl: 'https://identbeta.familysearch.org/cis-web/oauth2/v3/token',
  },
  integration: {
    env: 'integration',
    webOrigin: 'https://integration.familysearch.org',
    apiOrigin: 'https://api-integ.familysearch.org',
    identOrigin: 'https://identint.familysearch.org',
    authorizeUrl: 'https://identint.familysearch.org/cis-web/oauth2/v3/authorization',
    tokenUrl: 'https://identint.familysearch.org/cis-web/oauth2/v3/token',
  },
};

export const FAMILYSEARCH_ALLOWED_HOSTS: readonly HostAllowRule[] = [
  '.familysearch.org',
  '.familysearchcdn.org',
  '.fsstatic.org',
];

export const FAMILYSEARCH_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: FAMILYSEARCH_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const FAMILYSEARCH_LIVING_WARNING =
  'Living person record detected. Never publish living people details (exact birth dates, portraits, addresses, or pronunciations) in public Kinloom archives or public repositories.';

export const FAMILYSEARCH_MAX_BATCH_SIZE = 50;
export const FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE = 25;
export const FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY = 2;
export const FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY = 4;
export const FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR = 1945;
export const FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS = 105;

export const FAMILYSEARCH_RECORD_PRIVACY_WARNING =
  'Potentially living people may be named in this post-1945 or recent-birth record. Verify living status before storing or publishing non-principal household members or survivors in Kinloom archives.';

export const FAMILYSEARCH_DOSSIER_PRIVACY_WARNING =
  'Potentially living relatives detected in this dossier. Verify living status before storing or publishing non-principal relatives in Kinloom archives.';

export const FAMILYSEARCH_RECORD_TYPES = [
  'Birth',
  'Marriage',
  'Death',
  'Census',
  'Migration',
  'Military',
  'Probate',
  'Other',
] as const;

export type FamilySearchRecordType = (typeof FAMILYSEARCH_RECORD_TYPES)[number];

export interface FamilySearchErrorOptions {
  readonly exitCode?: number | undefined;
  readonly requiresInteractiveHuman?: boolean | undefined;
  readonly actionRequired?: string | undefined;
  readonly hint?: string | undefined;
  readonly status?: number | undefined;
}

export function normalizeNonZeroExitCode(code: number | undefined, fallback = 1): number {
  if (typeof code === 'number' && Number.isInteger(code) && code > 0) {
    return code;
  }
  return fallback;
}

export class FamilySearchError extends RecordRuntimeError {
  readonly errorCode: FamilySearchErrorCode;
  readonly requiresInteractiveHuman: boolean;
  readonly actionRequired: string | undefined;
  readonly hint: string | undefined;
  readonly status: number | undefined;

  constructor(code: FamilySearchErrorCode, message: string, options: FamilySearchErrorOptions = {}) {
    const defaultExit =
      code === 'INTERACTIVE_HUMAN_AUTH_REQUIRED' ||
      code === 'INVALID_IDENTIFIER' ||
      code === 'INVALID_ARGUMENT' ||
      code === 'UNSUPPORTED_HOST'
        ? 2
        : 1;
    super(message, normalizeNonZeroExitCode(options.exitCode, defaultExit));
    this.name = 'FamilySearchError';
    this.errorCode = code;
    this.requiresInteractiveHuman =
      options.requiresInteractiveHuman ??
      (code === 'INTERACTIVE_HUMAN_AUTH_REQUIRED' ||
        code === 'SESSION_EXPIRED' ||
        code === 'ANTI_BOT_CHALLENGE');
    this.actionRequired = options.actionRequired;
    this.hint = options.hint;
    this.status = options.status;
  }
}

export interface FamilySearchUserSummary {
  readonly id?: string | undefined;
  readonly contact_name?: string | undefined;
  readonly person_id?: string | undefined;
}

export interface StoredOAuthSession {
  readonly schema: 1;
  readonly mode: 'oauth';
  readonly env: FamilySearchEnv;
  readonly client_id: string;
  readonly access_token: string;
  readonly token_type: string;
  readonly refresh_token?: string | undefined;
  readonly expires_at?: string | undefined;
  readonly obtained_at: string;
  readonly user?: FamilySearchUserSummary | undefined;
}

export interface StoredBrowserSession {
  readonly schema: 1;
  readonly mode: 'browser';
  readonly env: FamilySearchEnv;
  readonly profile_dir?: string | undefined;
  readonly cdp_url?: string | undefined;
  readonly authenticated_at: string;
  readonly user?: FamilySearchUserSummary | undefined;
}

export type StoredFamilySearchSession = StoredOAuthSession | StoredBrowserSession;

export interface FsFactSummary {
  readonly type: string;
  readonly date: string | null;
  readonly place: string | null;
  readonly value: string | null;
}

export interface FsRelatedPerson {
  readonly pid: string;
  readonly name: string | null;
  readonly relationship: 'parent' | 'spouse' | 'child';
  readonly living: boolean | null;
  readonly lifespan: string | null;
}

export interface FsSpouseSummary extends FsRelatedPerson {
  readonly relationship: 'spouse';
  readonly marriage_date: string | null;
  readonly marriage_place: string | null;
}

export interface FsPersonResult {
  readonly ok: true;
  readonly id: string;
  readonly pid: string;
  readonly requested_pid?: string | undefined;
  readonly redirected_from?: string | undefined;
  readonly name: string;
  readonly gender: string | null;
  readonly living: boolean;
  readonly living_warning: string | null;
  readonly lifespan: string | null;
  readonly birth: { readonly date: string | null; readonly place: string | null };
  readonly death: { readonly date: string | null; readonly place: string | null };
  readonly facts: readonly FsFactSummary[];
  readonly parents: readonly FsRelatedPerson[];
  readonly spouses: readonly FsSpouseSummary[];
  readonly children: readonly FsRelatedPerson[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export type FsPersonBatchItem =
  | { readonly target: string; readonly pid: string; readonly ok: true; readonly result: FsPersonResult }
  | {
      readonly target: string;
      readonly pid: string;
      readonly ok: false;
      readonly error_code: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

export interface FsPersonBatchResult {
  readonly ok: boolean;
  readonly batch: true;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly FsPersonBatchItem[];
}

export interface FsSourceItem {
  readonly id: string;
  readonly title: string;
  readonly citation: string | null;
  readonly url: string | null;
  readonly ark: string | null;
  readonly memory_id: string | null;
  readonly notes: readonly string[];
  readonly modified: string | null;
}

export interface FsSourcesResult {
  readonly ok: true;
  readonly pid: string;
  readonly total: number;
  readonly truncated: boolean;
  readonly sources: readonly FsSourceItem[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export type FsSourcesBatchItem =
  | { readonly target: string; readonly pid: string; readonly ok: true; readonly result: FsSourcesResult }
  | {
      readonly target: string;
      readonly pid: string;
      readonly ok: false;
      readonly error_code: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

export interface FsSourcesBatchResult {
  readonly ok: boolean;
  readonly batch: true;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly FsSourcesBatchItem[];
}

export interface FsAncestryEntry {
  readonly ascendancy_number: number;
  readonly generation: number;
  readonly pid: string;
  readonly name: string;
  readonly living: boolean;
  readonly lifespan: string | null;
  readonly birth_date: string | null;
  readonly birth_place: string | null;
  readonly death_date: string | null;
  readonly death_place: string | null;
  readonly url: string;
}

export interface FsAncestryResult {
  readonly ok: true;
  readonly pid: string;
  readonly generations: number;
  readonly contains_living: boolean;
  readonly living_warning: string | null;
  readonly ancestors: readonly FsAncestryEntry[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export interface FsMemoryItem {
  readonly id: string;
  readonly title: string;
  readonly media_type: FamilySearchMemoryType;
  readonly content_type: string | null;
  readonly url: string | null;
  readonly artifact_url: string | null;
  readonly thumbnail_url: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly size: number | null;
  readonly filename: string | null;
  readonly description: string | null;
}

export interface FsMemoriesResult {
  readonly ok: true;
  readonly pid: string;
  readonly filter_type: FamilySearchMemoryFilter;
  readonly total: number;
  readonly truncated: boolean;
  readonly memories: readonly FsMemoryItem[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export type FsMemoriesBatchItem =
  | { readonly target: string; readonly pid: string; readonly ok: true; readonly result: FsMemoriesResult }
  | {
      readonly target: string;
      readonly pid: string;
      readonly ok: false;
      readonly error_code: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

export interface FsMemoriesBatchResult {
  readonly ok: boolean;
  readonly batch: true;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly FsMemoriesBatchItem[];
}

export interface FsDownloadResult {
  readonly ok: true;
  readonly source_url: string;
  readonly path: string;
  readonly output_path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly content_type: string;
  readonly extension_mismatch: boolean;
  readonly suggested_extension: string | null;
  readonly warning?: string | undefined;
  /**
   * 3:1/3:2 ARK when the target or metadata includes one; null for raw DGS/APID
   * downloads because FamilySearch /das/v2/ frame nodes omit 3:1:* ARKs.
   */
  readonly ark: string | null;
  readonly dgs_number: string | null;
  readonly image_number: number | null;
  readonly viewer_url: string | null;
  readonly transport: FamilySearchAuthMode;
}

export type FsDownloadBatchItem =
  | { readonly target: string; readonly ok: true; readonly result: FsDownloadResult }
  | {
      readonly target: string;
      readonly ok: false;
      readonly error_code: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

export interface FsDownloadBatchResult {
  readonly ok: boolean;
  readonly batch: true;
  readonly out_dir: string;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly FsDownloadBatchItem[];
}

export interface FsSearchParams {
  readonly scope: FamilySearchSearchScope;
  readonly name?: string | undefined;
  readonly given?: string | undefined;
  readonly surname?: string | undefined;
  readonly place?: string | undefined;
  readonly eventPlace?: string | undefined;
  readonly eventType?: string | undefined;
  readonly eventYear?: string | undefined;
  readonly residencePlace?: string | undefined;
  readonly birthPlace?: string | undefined;
  readonly birthYear?: string | undefined;
  readonly deathPlace?: string | undefined;
  readonly deathYear?: string | undefined;
  readonly fatherGiven?: string | undefined;
  readonly fatherSurname?: string | undefined;
  readonly motherGiven?: string | undefined;
  readonly motherSurname?: string | undefined;
  readonly spouseGiven?: string | undefined;
  readonly spouseSurname?: string | undefined;
  readonly exact?: boolean | undefined;
  readonly exactSurname?: boolean | undefined;
  readonly exactYear?: boolean | undefined;
  readonly exactPlace?: boolean | undefined;
  readonly exactRelatives?: boolean | undefined;
  readonly collection?: string | undefined;
  readonly filmNumber?: string | undefined;
  readonly dgs?: string | undefined;
  readonly country?: string | undefined;
  readonly query?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit: number;
}

export interface FsSearchHit {
  readonly id: string;
  readonly pid: string | null;
  readonly living: boolean | null;
  readonly title: string | null;
  readonly citation: string | null;
  readonly score: number | null;
  readonly confidence: number | null;
  readonly name: string;
  readonly lifespan: string | null;
  readonly parents: readonly string[];
  readonly spouses: readonly string[];
  readonly birth: { readonly date: string | null; readonly place: string | null };
  readonly death: { readonly date: string | null; readonly place: string | null };
  readonly birth_date: string | null;
  readonly birth_place: string | null;
  readonly death_date: string | null;
  readonly death_place: string | null;
  readonly event_type: string | null;
  readonly event_date: string | null;
  readonly event_place: string | null;
  readonly collection_id: string | null;
  readonly collection_title: string | null;
  readonly ark: string | null;
  readonly image_ark: string | null;
  readonly url: string | null;
  readonly snippet: string | null;
}

export interface FsSearchResult {
  readonly ok: true;
  readonly scope: FamilySearchSearchScope;
  readonly query_summary: string;
  readonly total: number;
  readonly returned: number;
  readonly hits: readonly FsSearchHit[];
  readonly warnings: readonly string[];
  readonly hint?: string;
  readonly web_url: string;
  readonly transport: FamilySearchAuthMode;
}

export interface FsRecordPerson {
  readonly id: string;
  readonly ark: string | null;
  readonly name: string;
  readonly role: string | null;
  readonly gender: string | null;
  readonly age: string | null;
  readonly birth_date: string | null;
  readonly facts: readonly FsFactSummary[];
  readonly indexed_fields: Readonly<Record<string, string>>;
}

export interface FsRecordRelationship {
  readonly type: string;
  readonly person1_id: string | null;
  readonly person1_name: string | null;
  readonly person2_id: string | null;
  readonly person2_name: string | null;
  readonly facts: readonly FsFactSummary[];
}

export interface FsRecordRelationshipFact extends FsFactSummary {
  readonly relationship_type: string;
  readonly person1_id: string | null;
  readonly person1_name: string | null;
  readonly person2_id: string | null;
  readonly person2_name: string | null;
}

export interface FsRecordResult {
  readonly ok: true;
  readonly ark: string;
  readonly record_ark: string | null;
  readonly title: string;
  readonly collection_id: string | null;
  readonly collection_title: string | null;
  readonly event_type: string | null;
  readonly event_date: string | null;
  readonly event_place: string | null;
  readonly citation: string | null;
  readonly principal_name: string | null;
  readonly principal: FsRecordPerson | null;
  readonly queried_person: FsRecordPerson | null;
  readonly persons: readonly FsRecordPerson[];
  readonly relationships: readonly FsRecordRelationship[];
  readonly relationship_facts: readonly FsRecordRelationshipFact[];
  readonly record_fields: Readonly<Record<string, string>>;
  readonly dgs_number: string | null;
  readonly film_number: string | null;
  readonly fhl_film_number: string | null;
  readonly digital_film_number: string | null;
  readonly image_number: string | null;
  readonly image_number_note?: string;
  readonly privacy_warning: string | null;
  readonly image_ark: string | null;
  readonly image_url: string | null;
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export type FsRecordBatchItem =
  | { readonly target: string; readonly ok: true; readonly result: FsRecordResult }
  | {
      readonly target: string;
      readonly ok: false;
      readonly error_code: FamilySearchErrorCode | 'UNKNOWN_ERROR';
      readonly message: string;
    };

export interface FsRecordBatchResult {
  readonly ok: boolean;
  readonly batch: true;
  readonly requested: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly FsRecordBatchItem[];
}

export interface FsFilmFrame {
  readonly image_number: number;
  readonly name: string;
  readonly apid: string;
  readonly locator: string;
  readonly ark: string | null;
  readonly viewer_url: string;
  readonly restricted: boolean | null;
}

export interface FsFilmResult {
  readonly ok: true;
  readonly dgs_number: string | null;
  readonly film_apid: string | null;
  readonly total_images: number;
  readonly start: number;
  readonly limit: number;
  readonly returned: number;
  readonly truncated: boolean;
  readonly restricted: boolean | null;
  readonly warnings: readonly string[];
  readonly current_image_number: number | null;
  readonly current_image_ark: string | null;
  readonly prev_image_ark: string | null;
  readonly next_image_ark: string | null;
  readonly prev_frame: FsFilmFrame | null;
  readonly next_frame: FsFilmFrame | null;
  readonly waypoint_image_index: number | null;
  readonly waypoint_image_count: number | null;
  readonly frames: readonly FsFilmFrame[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode;
}

export interface FsCatalogParams {
  readonly query?: string | undefined;
  readonly title?: string | undefined;
  readonly subject?: string | undefined;
  readonly place?: string | undefined;
  readonly surname?: string | undefined;
  readonly author?: string | undefined;
  readonly filmNumber?: string | undefined;
  readonly dgs?: string | undefined;
  readonly wiki: boolean;
  readonly offset?: number | undefined;
  readonly limit: number;
}

export interface FsCatalogItem {
  readonly id: string;
  readonly kind: 'catalog' | 'wiki';
  readonly title: string;
  readonly author: string | null;
  readonly place: string | null;
  readonly inclusive_dates: string | null;
  readonly url: string;
  readonly summary: string | null;
  readonly available_online: boolean | null;
  readonly repositories: readonly string[];
  readonly dgs_numbers: readonly string[];
  readonly film_numbers: readonly string[];
  readonly score: number | null;
}

export interface FsCatalogFilmNote {
  readonly dgs_number: string | null;
  readonly film_number: string | null;
  readonly note: string | null;
  readonly items: string | null;
  readonly volume: string | null;
  readonly inclusive_dates: string | null;
  readonly digital_film_rights: string | null;
  readonly available_online: boolean | null;
  readonly location: string | null;
}

export interface FsCatalogDetailResult {
  readonly ok: true;
  readonly mode: 'catalog_item';
  readonly id: string;
  readonly title: string;
  readonly author: string | null;
  readonly format: string | null;
  readonly inclusive_dates: string | null;
  readonly available_online: boolean | null;
  readonly online_urls: readonly string[];
  readonly subjects: readonly string[];
  readonly notes: readonly string[];
  readonly repositories: readonly string[];
  readonly dgs_numbers: readonly string[];
  readonly film_numbers: readonly string[];
  readonly films: readonly FsCatalogFilmNote[];
  readonly url: string;
  readonly transport: FamilySearchAuthMode | 'public';
}

export interface FsCatalogResult {
  readonly ok: true;
  readonly mode: 'catalog' | 'wiki';
  readonly query_summary: string;
  readonly total: number;
  readonly offset: number;
  readonly returned: number;
  readonly total_is_corpus_estimate: boolean;
  readonly items: readonly FsCatalogItem[];
  readonly warnings: readonly string[];
  readonly hint?: string;
  readonly web_url: string;
  readonly transport: FamilySearchAuthMode | 'public';
}

export interface FsStatusVerifyResult {
  readonly verified: boolean;
  readonly authenticated: boolean;
  readonly user?: FamilySearchUserSummary | undefined;
  readonly detail?: string | undefined;
}

export type FsBridgeStatus =
  | {
      readonly active: true;
      readonly pid: number;
      readonly cdp_target: string;
      readonly idle_timeout_ms: number;
      readonly expires_at: string;
    }
  | {
      readonly active: false;
      readonly pid: null;
      readonly cdp_target: null;
      readonly idle_timeout_ms: null;
      readonly expires_at: null;
    };

export type FsDossierSection = 'person' | 'sources' | 'ancestry' | 'memories';

export interface FsDossierWarning {
  readonly section: FsDossierSection;
  readonly error_code: FamilySearchErrorCode | 'TRUNCATED' | 'UNKNOWN_ERROR';
  readonly message: string;
}

export interface FsDossierResult {
  readonly ok: true;
  readonly pid: string;
  readonly requested_pid?: string | undefined;
  readonly redirected_from?: string | undefined;
  readonly living: boolean;
  readonly living_warning: string | null;
  readonly privacy_warning: string | null;
  readonly person: FsPersonResult | null;
  readonly sources: FsSourcesResult | null;
  readonly ancestry: FsAncestryResult | null;
  readonly memories: FsMemoriesResult | null;
  readonly source_memory_ids: readonly string[];
  readonly warnings: readonly FsDossierWarning[];
  readonly transport: FamilySearchAuthMode;
}

export interface FamilySearchTransport {
  readonly mode: FamilySearchAuthMode;
  readonly env: FamilySearchEnv;
  withSession?<T>(fn: () => Promise<T>): Promise<T>;
  verifyStatus(): Promise<FsStatusVerifyResult>;
  getPerson(pid: string): Promise<FsPersonResult>;
  getSources(pid: string, limit: number): Promise<FsSourcesResult>;
  getAncestry(pid: string, generations: number): Promise<FsAncestryResult>;
  getMemories(pid: string, filterType: FamilySearchMemoryFilter, limit: number): Promise<FsMemoriesResult>;
  downloadMemory(
    memoryIdOrUrl: string,
    options?: { readonly offset?: number | undefined }
  ): Promise<{
    readonly sourceUrl: string;
    readonly bytes: Buffer;
    readonly contentType: string;
    readonly ark: string | null;
    readonly dgsNumber: string | null;
    readonly imageNumber: number | null;
  }>;
  getFilm(
    target: string,
    options: { readonly start?: number | undefined; readonly limit: number }
  ): Promise<FsFilmResult>;
  search(params: FsSearchParams): Promise<FsSearchResult>;
  getRecord(arkOrUrl: string): Promise<FsRecordResult>;
  searchCatalog(params: FsCatalogParams): Promise<FsCatalogResult>;
  getCatalogItem(catalogId: string): Promise<FsCatalogDetailResult>;
}

export interface HeadedBrowserFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bodyBase64: string;
  readonly retryAfter?: string | null | undefined;
  readonly location?: string | null | undefined;
  readonly xEntityForwardedId?: string | null | undefined;
}

export interface HeadedBrowserHandle {
  readonly kind: 'persistent' | 'cdp';
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  goto(url: string, timeoutMs: number): Promise<{ readonly url: string; readonly html: string }>;
  currentState(): Promise<{ readonly url: string; readonly html: string }>;
  fetchInContext(url: string, acceptHeader: string, timeoutMs: number): Promise<HeadedBrowserFetchResponse>;
  close(): Promise<void>;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}

export type HeadedBrowserFactory = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly webOrigin?: string | undefined;
  readonly timeoutMs: number;
}) => Promise<HeadedBrowserHandle>;

export interface BridgeSpawnResult {
  readonly pid?: number | undefined;
  readonly exited?: Promise<number | null> | undefined;
}

export type BridgeDaemonSpawner = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly familySearchEnv: FamilySearchEnv;
  readonly cdpTarget: string;
  readonly idleTimeoutMs: number;
}) => BridgeSpawnResult | Promise<BridgeSpawnResult>;

export type OAuthCallbackResult =
  | { readonly code: string; readonly state: string }
  | { readonly error: string; readonly errorDescription?: string | undefined };

export interface FamilySearchOverrides {
  readonly isInteractive?: ((env: NodeJS.ProcessEnv) => boolean) | undefined;
  readonly openBrowser?: ((url: string, ctx: RecordCommandContext) => Promise<void>) | undefined;
  readonly waitForEnter?: ((prompt: string) => Promise<void>) | undefined;
  readonly oauthCallbackHook?:
    | ((params: {
        readonly authorizeUrl: string;
        readonly state: string;
        readonly redirectUri: string;
      }) => Promise<OAuthCallbackResult>)
    | undefined;
  readonly browserFactory?: HeadedBrowserFactory | undefined;
  readonly bridgeSpawner?: BridgeDaemonSpawner | undefined;
  readonly random?: (() => number) | undefined;
}
