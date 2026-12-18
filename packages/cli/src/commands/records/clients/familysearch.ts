import { CliValidationError } from '../../../errors.js';
import { getCliPackageVersion, parseVersionInvocation } from '../../../version.js';
import { isBrokenPipeError } from '../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandOutcome,
  type RecordHandler,
  RecordRuntimeError,
} from '../runtime/types.js';
import {
  renderFamilySearchRootHelp,
  runAncestrySubcommand,
  runBridgeSubcommand,
  runCatalogSubcommand,
  runDisconnectSubcommand,
  runDossierSubcommand,
  runDownloadSubcommand,
  runFilmSubcommand,
  runLoginSubcommand,
  runLogoutSubcommand,
  runMemoriesSubcommand,
  runPersonSubcommand,
  runRecordSubcommand,
  runSearchSubcommand,
  runSourcesSubcommand,
  runStatusSubcommand,
} from './familysearch/commands.js';
import { collectSecretsFromEnv, redactFamilySearchSecrets } from './familysearch/session.js';
import {
  FamilySearchError,
  type FamilySearchOverrides,
  normalizeNonZeroExitCode,
} from './familysearch/types.js';

export {
  BRIDGE_ENV_IDLE_MS_VAR,
  BRIDGE_ENV_NO_BRIDGE_VAR,
  BRIDGE_ENV_START_TIMEOUT_MS_VAR,
  BRIDGE_TRANSIENT_BASE_DELAY_MS,
  BRIDGE_TRANSIENT_MAX_DELAY_MS,
  BRIDGE_TRANSIENT_MAX_RETRIES,
  type BridgeMetadata,
  type BridgePingResult,
  type BridgeRpcPayload,
  type BridgeRpcRequest,
  type BridgeServerHandle,
  buildBridgeSpawnArgs,
  callBridgeRpc,
  cleanupBridgeFiles,
  computeTransientRetryDelayMs,
  createBridgeClientHandle,
  DEFAULT_BRIDGE_IDLE_TIMEOUT_MS,
  DEFAULT_BRIDGE_READY_TIMEOUT_MS,
  defaultSpawnBridgeDaemon,
  type EnsureBridgeRunningOptions,
  ensureBridgeRunning,
  inspectBridgeStatus,
  isBridgeDisabled,
  isTransientBridgeOrCdpError,
  MAX_ENV_BRIDGE_IDLE_TIMEOUT_MS,
  MAX_ENV_BRIDGE_START_TIMEOUT_MS,
  MIN_ENV_BRIDGE_IDLE_TIMEOUT_MS,
  MIN_ENV_BRIDGE_START_TIMEOUT_MS,
  MIN_INJECTABLE_BRIDGE_IDLE_TIMEOUT_MS,
  MIN_INJECTABLE_BRIDGE_START_TIMEOUT_MS,
  pingBridge,
  readBridgeMetadata,
  resolveBridgeCliEntry,
  resolveBridgeIdleTimeoutMs,
  resolveBridgeLockPath,
  resolveBridgeMetadataPath,
  resolveBridgeSocketPath,
  resolveBridgeStartTimeoutMs,
  type StartBridgeServerOptions,
  type StopRunningBridgeResult,
  startFamilySearchBridgeServer,
  stopRunningBridge,
  verifyBridgeAuthToken,
  writeBridgeMetadata,
} from './familysearch/bridge.js';

export {
  assertBrowserNotChallengedOrSignedOut,
  type CdpTargetSpec,
  createBrowserTransport,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  defaultHeadedBrowserFactory,
  formatStoredCdpTarget,
  getDefaultDevToolsActivePortPaths,
  isReusableFamilySearchPageUrl,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightHeadedModule,
  type PlaywrightPageLike,
  parseCdpTarget,
  type ResolveCdpEndpointOptions,
  resolveCdpEndpoint,
  runBrowserLogin,
  validateCdpUrl,
} from './familysearch/browserTransport.js';
export { renderFamilySearchRootHelp, suggestFamilySearchOption } from './familysearch/commands.js';
export {
  assembleFilmResult,
  assertAllowedFamilySearchUrl,
  assertDasFilmFramesAvailable,
  assertDasFilmNodeAccessible,
  assertValidBinaryDownloadResponse,
  assertValidRecordsSearchParams,
  buildAncestryWebUrl,
  buildCatalogSearchQuery,
  buildCatalogWebUrl,
  buildDasFilmErrorHint,
  buildDownloadOutputFilename,
  buildFilmFrameViewerUrl,
  buildFilmViewerUrl,
  buildGedcomXSearchQuery,
  buildMemoriesWebUrl,
  buildPersonWebUrl,
  buildRecordImageDirectDownloadUrl,
  buildRecordRequestUrl,
  buildSearchQueryParams,
  buildSearchWebUrl,
  buildSourcesWebUrl,
  checkDownloadExtensionMismatch,
  classifyDasErrorPayload,
  computeDossierPrivacyWarning,
  computeDossierSourceMemoryIds,
  computeRateLimitDelayMs,
  computeRecordPrivacyWarning,
  type DasErrorClassification,
  type DasFilmNodeInfo,
  type DasFrameIdentity,
  type DasParentDgsInfo,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  extractAccessControlRestriction,
  extractArtifactUrlFromMemoryPayload,
  extractCatalogOnlineUrls,
  extractCollectionId,
  extractDasFrameIdentityFromName,
  extractDasFrameIdentityFromNode,
  extractDasNodeArk,
  extractForwardedPersonPid,
  extractMarcTitleAuthor,
  extractRecordFilmMetadata,
  extractRecordImageNavigation,
  extractRecordPrimaryEvent,
  extractSearchHitImageArk,
  extractSourceMemoryId,
  FAMILYSEARCH_RATE_LIMIT_BASE_DELAY_MS,
  FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
  type FsDownloadExtensionCheck,
  type FsRecordFilmMetadata,
  type FsRecordPrimaryEvent,
  inferDownloadExtension,
  isPlausiblePersonalNameQuery,
  MAX_DIRECT_OFFSET_LINK_HOPS,
  normalizeAncestryResponse,
  normalizeCatalogFilmNumber,
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  normalizeCurrentUser,
  normalizeDgsNumber,
  normalizeMemoriesResponse,
  normalizeMemoryType,
  normalizePersonResponse,
  normalizePlaceText,
  normalizeRecordResponse,
  normalizeSearchDgs,
  normalizeSearchEventType,
  normalizeSearchResponse,
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
  normalizeSourcesResponse,
  type ParsedFilmTarget,
  type ParsedMemoryDownloadTarget,
  parseArkOrUrl,
  parseCatalogIdTarget,
  parseDasFilmChildrenResponse,
  parseDasFilmNodeResponse,
  parseDasParentsResponse,
  parseDownloadImageSpec,
  parseFilmTarget,
  parseMemoryDownloadTarget,
  parseRecordTarget,
  parseYearOrRange,
  type RecordImageNavigation,
  type RecordImageResolution,
  type ResolvedSearchFilmFilters,
  type ResolveFamilySearchFilmJsonRequest,
  resolveAdjacentRecordImageArkByLinks,
  resolveCatalogFilmNumbers,
  resolveDasNodeDownload,
  resolveDownloadFrameIdentity,
  resolveDownloadTargetsWithImages,
  resolveDownloadTargetWithImage,
  resolveFamilySearchFilm,
  resolveFilmNoteOnlineAvailability,
  resolveRecordImageDownload,
  resolveSearchFilmFilters,
  scrubSsnText,
  splitCombinedName,
  stripHtmlTags,
  stripLeadingCatalogArticle,
  suggestPluralCatalogKeyword,
  validateCollectionId,
  validatePid,
} from './familysearch/domain.js';
export {
  buildAuthorizationUrl,
  buildCatalogItemRequestUrl,
  buildCatalogRequestUrl,
  createOAuthTransport,
  defaultOpenSystemBrowser,
  deriveCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
  runOAuthLogin,
  runPublicCatalogItemFetch,
  startLoopbackCallbackServer,
  verifyOAuthState,
} from './familysearch/oauth.js';
export {
  assertInteractiveHuman,
  clearSession,
  isInteractiveTerminal,
  isOAuthSessionExpired,
  loadSession,
  redactFamilySearchSecrets,
  resolveBrowserProfileDir,
  resolveConfigDir,
  resolveFamilySearchEnv,
  resolveSessionPath,
  saveSession,
} from './familysearch/session.js';
export {
  type BridgeDaemonSpawner,
  type BridgeSpawnResult,
  FAMILYSEARCH_ALLOWED_HOSTS,
  FAMILYSEARCH_DEFAULT_DOWNLOAD_CONCURRENCY,
  FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_MAX_BATCH_SIZE,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FAMILYSEARCH_MAX_DOWNLOAD_CONCURRENCY,
  FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR,
  FAMILYSEARCH_RECORD_PRIVACY_WARNING,
  FAMILYSEARCH_RECORD_TYPES,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchErrorCode,
  type FamilySearchOverrides,
  type FamilySearchRecordType,
  type FsBridgeStatus,
  type FsCatalogDetailResult,
  type FsCatalogFilmNote,
  type FsCatalogItem,
  type FsCatalogResult,
  type FsDossierResult,
  type FsDossierSection,
  type FsDossierWarning,
  type FsDownloadBatchItem,
  type FsDownloadBatchResult,
  type FsDownloadResult,
  type FsFilmFrame,
  type FsFilmResult,
  type FsMemoriesBatchItem,
  type FsMemoriesBatchResult,
  type FsPersonBatchItem,
  type FsPersonBatchResult,
  type FsRecordBatchItem,
  type FsRecordBatchResult,
  type FsRecordPerson,
  type FsRecordRelationship,
  type FsRecordRelationshipFact,
  type FsRelatedPerson,
  type FsSourceItem,
  type FsSourcesBatchItem,
  type FsSourcesBatchResult,
  type FsSourcesResult,
  type FsSpouseSummary,
  type HeadedBrowserFactory,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
  normalizeNonZeroExitCode,
  type StoredBrowserSession,
  type StoredFamilySearchSession,
  type StoredOAuthSession,
} from './familysearch/types.js';

export function createFamilySearchCommand(overrides?: FamilySearchOverrides): RecordHandler {
  return async (args, ctx): Promise<RecordCommandOutcome> => {
    const trackedSecrets = new Set<string>(collectSecretsFromEnv(ctx.env));
    const trackSecret = (secret: string | undefined): void => {
      const trimmed = secret?.trim();
      if (trimmed) {
        trackedSecrets.add(trimmed);
      }
    };
    const wantsJson = args.includes('--json');
    const stdoutErrors = new WeakSet<object>();
    const scopedCtx = {
      ...ctx,
      io: {
        stdout: (line: string): void => {
          try {
            ctx.io.stdout(line);
          } catch (err: unknown) {
            if (typeof err === 'object' && err !== null) {
              stdoutErrors.add(err);
            }
            throw err;
          }
        },
        stderr: (line: string): void => {
          ctx.io.stderr(line);
        },
      },
    };

    try {
      if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
        return { exitCode: 0, bytesOut: emitStdout(scopedCtx.io, renderFamilySearchRootHelp()) };
      }

      const versionInvocation = parseVersionInvocation(args);
      if (versionInvocation.matched) {
        if (!versionInvocation.ok) {
          throw new CliValidationError(
            `Unknown option '${versionInvocation.invalidArg}' for --version. Run 'kinloom familysearch --version [--json]' or 'kinloom familysearch --help'.`
          );
        }
        const version = getCliPackageVersion();
        const output = versionInvocation.asJson ? JSON.stringify({ version }) : version;
        return { exitCode: 0, bytesOut: emitStdout(scopedCtx.io, output) };
      }

      const [rawSubcmd = '', ...rest] = args;
      const subcmd = rawSubcmd.trim().toLowerCase();

      switch (subcmd) {
        case 'login':
          return await runLoginSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'status':
          return await runStatusSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'logout':
          return await runLogoutSubcommand(rest, scopedCtx);
        case 'disconnect':
          return await runDisconnectSubcommand(rest, scopedCtx);
        case '_bridge':
          return await runBridgeSubcommand(rest, scopedCtx, overrides);
        case 'dossier':
          return await runDossierSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'person':
          return await runPersonSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'sources':
          return await runSourcesSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'ancestry':
          return await runAncestrySubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'memories':
          return await runMemoriesSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'download':
          return await runDownloadSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'film':
          return await runFilmSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'search':
          return await runSearchSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'record':
          return await runRecordSubcommand(rest, scopedCtx, overrides, trackSecret);
        case 'catalog':
          return await runCatalogSubcommand(rest, scopedCtx, overrides, trackSecret);
        default:
          throw new CliValidationError(
            `No such command '${rawSubcmd}'. Run 'kinloom familysearch --script-help'.`
          );
      }
    } catch (err: unknown) {
      if (
        !(err instanceof RecordRuntimeError) &&
        typeof err === 'object' &&
        err !== null &&
        stdoutErrors.has(err) &&
        isBrokenPipeError(err)
      ) {
        return { exitCode: 0, bytesOut: 0 };
      }
      const secretList = [...trackedSecrets];
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = redactFamilySearchSecrets(rawMessage, secretList);

      if (err instanceof FamilySearchError) {
        const exitCode = normalizeNonZeroExitCode(err.exitCode, 1);
        const safeHint = err.hint ? redactFamilySearchSecrets(err.hint, secretList) : undefined;
        const errorPayload = {
          ok: false as const,
          error_code: err.errorCode,
          requires_interactive_human: err.requiresInteractiveHuman,
          message: safeMessage,
          ...(safeHint ? { hint: safeHint } : {}),
          ...(err.actionRequired ? { action_required: err.actionRequired } : {}),
          ...(err.status !== undefined ? { status: err.status } : {}),
        };
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, errorPayload);
          return { exitCode, bytesOut };
        }
        if (err.errorCode === 'INTERACTIVE_HUMAN_AUTH_REQUIRED') {
          ctx.io.stderr(JSON.stringify(errorPayload));
          return { exitCode, bytesOut: 0 };
        }
        ctx.io.stderr(
          safeHint
            ? `Error [${err.errorCode}]: ${safeMessage}\nHint: ${safeHint}`
            : `Error [${err.errorCode}]: ${safeMessage}`
        );
        return { exitCode, bytesOut: 0 };
      }

      if (err instanceof CliValidationError) {
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, {
            ok: false,
            error_code: 'INVALID_ARGUMENT',
            requires_interactive_human: false,
            message: safeMessage,
          });
          return { exitCode: 2, bytesOut };
        }
        ctx.io.stderr(`Error: ${safeMessage}`);
        return { exitCode: 2, bytesOut: 0 };
      }

      if (err instanceof RecordRuntimeError) {
        const exitCode = normalizeNonZeroExitCode(err.exitCode, 1);
        if (wantsJson) {
          const bytesOut = emitJsonStdout(ctx.io, {
            ok: false,
            error_code: 'TRANSPORT_ERROR',
            requires_interactive_human: false,
            message: safeMessage,
          });
          return { exitCode, bytesOut };
        }
        ctx.io.stderr(`Error: ${safeMessage}`);
        return { exitCode, bytesOut: 0 };
      }

      if (wantsJson) {
        const bytesOut = emitJsonStdout(ctx.io, {
          ok: false,
          error_code: 'TRANSPORT_ERROR',
          requires_interactive_human: false,
          message: safeMessage,
        });
        return { exitCode: 1, bytesOut };
      }
      ctx.io.stderr(`Error: ${safeMessage}`);
      return { exitCode: 1, bytesOut: 0 };
    }
  };
}

export const runFamilySearchCommand: RecordHandler = createFamilySearchCommand();
