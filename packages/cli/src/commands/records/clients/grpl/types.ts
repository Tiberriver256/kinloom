import type { HostAllowRule, UrlSecurityPolicy } from '../../runtime/http.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';

export const GRPL_ORIGIN = 'https://digital.grpl.org';
export const GRPL_AUTH_LANDING_URL = `${GRPL_ORIGIN}/Search/advanced/objects`;
export const GRPL_DEFAULT_CACHE_SUBDIR = 'kinloom-grpl';
export const GRPL_DEFAULT_CACHE_TTL_HOURS = 24;
export const GRPL_DEFAULT_MIN_INTERVAL_MS = 500;
export const GRPL_DEFAULT_TIMEOUT_MS = 30_000;
export const GRPL_DEFAULT_LIMIT = 24;
export const GRPL_MAX_LIMIT = 100;

export const GRPL_ALLOWED_HOSTS: readonly HostAllowRule[] = ['digital.grpl.org', '.grpl.org'];

export const GRPL_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: GRPL_ALLOWED_HOSTS,
  blockPrivateIps: true,
};

export const GRPL_SEARCH_TYPES = ['objects', 'publications', 'collections', 'entities', 'multi'] as const;
export type GrplSearchType = (typeof GRPL_SEARCH_TYPES)[number];

export const GRPL_DETAIL_TYPES = ['objects', 'publications', 'collections', 'entities'] as const;
export type GrplDetailType = (typeof GRPL_DETAIL_TYPES)[number];

export type GrplErrorCode =
  | 'INTERACTIVE_HUMAN_AUTH_REQUIRED'
  | 'BAN_GATE_ACTIVE'
  | 'CLOUDFLARE_CHALLENGE'
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED_HOST'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'INVALID_MEDIA'
  | 'BROWSER_UNAVAILABLE'
  | 'TRANSPORT_ERROR';

export interface GrplErrorOptions {
  readonly exitCode?: number | undefined;
  readonly requiresInteractiveHuman?: boolean | undefined;
  readonly actionRequired?: string | undefined;
  readonly status?: number | undefined;
}

export class GrplError extends RecordRuntimeError {
  readonly errorCode: GrplErrorCode;
  readonly requiresInteractiveHuman: boolean;
  readonly actionRequired: string | undefined;
  readonly status: number | undefined;

  constructor(code: GrplErrorCode, message: string, options: GrplErrorOptions = {}) {
    const defaultExit =
      code === 'INTERACTIVE_HUMAN_AUTH_REQUIRED' || code === 'INVALID_ARGUMENT' || code === 'UNSUPPORTED_HOST'
        ? 2
        : 1;
    super(message, options.exitCode ?? defaultExit);
    this.name = 'GrplError';
    this.errorCode = code;
    this.requiresInteractiveHuman =
      options.requiresInteractiveHuman ??
      (code === 'INTERACTIVE_HUMAN_AUTH_REQUIRED' ||
        code === 'BAN_GATE_ACTIVE' ||
        code === 'CLOUDFLARE_CHALLENGE');
    this.actionRequired = options.actionRequired;
    this.status = options.status;
  }
}

export const GRPL_INTERACTIVE_AUTH_ACTION =
  'Run `kinloom grpl auth` (or `kinloom grpl auth --cdp-url auto` with Chrome remote debugging enabled) and complete any /Ban/confirm or Cloudflare verification in the visible browser window.';

export interface StoredGrplSession {
  readonly schema: 1;
  readonly cdp_url?: string | undefined;
  readonly profile_dir?: string | undefined;
  readonly cookie?: string | undefined;
  readonly authenticated_at: string;
}

export type GrplBridgeStatus =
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

export interface GrplSearchParams {
  readonly query?: string | undefined;
  readonly type: GrplSearchType;
  readonly title?: string | undefined;
  readonly idno?: string | undefined;
  readonly date?: string | undefined;
  readonly collection?: string | undefined;
  readonly page: number;
  readonly limit: number;
}

export interface GrplSearchItem {
  readonly objectId: string;
  readonly recordType: GrplDetailType;
  readonly title: string;
  readonly identifier: string | null;
  readonly date: string | null;
  readonly collection: string | null;
  readonly detailUrl: string;
  readonly thumbnailUrl: string | null;
}

export interface GrplSearchResult {
  readonly ok: true;
  readonly source: 'grpl';
  readonly type: GrplSearchType;
  readonly query: string;
  readonly page: number;
  readonly resultCount: number;
  readonly returned: number;
  readonly hasNextPage: boolean;
  readonly nextPageUrl: string | null;
  readonly searchUrl: string;
  readonly items: readonly GrplSearchItem[];
}

export type GrplMediaKind = 'image' | 'pdf' | 'iiif' | 'download';

export interface GrplMediaRepresentation {
  readonly url: string;
  readonly kind: GrplMediaKind;
  readonly label: string | null;
  readonly representationId: string | null;
  readonly mimeHint: string | null;
}

export interface GrplObjectDetail {
  readonly ok: true;
  readonly source: 'grpl';
  readonly objectId: string;
  readonly recordType: GrplDetailType;
  readonly title: string;
  readonly identifier: string | null;
  readonly dates: readonly string[];
  readonly description: string | null;
  readonly collection: string | null;
  readonly hierarchy: readonly string[];
  readonly physicalNotes: readonly string[];
  readonly subjects: readonly string[];
  readonly rights: string | null;
  readonly detailUrl: string;
  readonly fields: Readonly<Record<string, readonly string[]>>;
  readonly media: readonly GrplMediaRepresentation[];
}

export interface GrplDownloadFileResult {
  readonly objectId: string;
  readonly sourceUrl: string;
  readonly outputPath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly format: 'jpeg' | 'png' | 'tiff' | 'pdf' | 'gif' | 'webp';
  readonly contentType: string;
}

export interface GrplBrowserFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bodyBase64: string;
  readonly cfMitigated?: string | null | undefined;
  readonly retryAfter?: string | null | undefined;
  readonly location?: string | null | undefined;
}

export interface GrplBrowserHandle {
  readonly kind: 'persistent' | 'cdp';
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  goto(url: string, timeoutMs: number): Promise<{ readonly url: string; readonly html: string }>;
  currentState(): Promise<{ readonly url: string; readonly html: string }>;
  hasCookie(name: string): Promise<boolean>;
  fetchInContext(url: string, acceptHeader: string, timeoutMs: number): Promise<GrplBrowserFetchResponse>;
  close(): Promise<void>;
  readonly onDisconnected?: ((listener: () => void) => void) | undefined;
}

export type GrplBrowserFactory = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
}) => Promise<GrplBrowserHandle>;

export interface GrplBridgeSpawnResult {
  readonly pid?: number | undefined;
  readonly exited?: Promise<number | null> | undefined;
}

export type GrplBridgeDaemonSpawner = (options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cdpTarget: string;
  readonly idleTimeoutMs: number;
}) => GrplBridgeSpawnResult | Promise<GrplBridgeSpawnResult>;

export interface GrplCommandOverrides {
  readonly isInteractive?: ((env: NodeJS.ProcessEnv) => boolean) | undefined;
  readonly waitForEnter?: ((prompt: string) => Promise<void>) | undefined;
  readonly browserFactory?: GrplBrowserFactory | undefined;
  readonly bridgeSpawner?: GrplBridgeDaemonSpawner | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly authPollIntervalMs?: number | undefined;
  readonly onAuthProgress?: ((message: string, ctx: RecordCommandContext) => void) | undefined;
}
