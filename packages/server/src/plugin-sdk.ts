/**
 * Narrow, stable public Plugin SDK surface for `@kinloom/server`.
 *
 * Extracted `@kinloom/plugin-*` server packages should import HTTP primitives,
 * living-person privacy guards, crypto/CSP helpers, lifecycle types, and SQL
 * migration validators from `@kinloom/server/plugin-sdk`.
 *
 * Plugin version rule: extracted plugins must define their own `PLUGIN_VERSION`
 * constant instead of importing `KINLOOM_SERVER_VERSION`.
 */

export { deriveActorKey } from './actorKey.js';
export {
  base64UrlDecodeString,
  base64UrlEncodeBytes,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  matchesIfNoneMatch,
  randomBase64Url,
  randomBytes,
  sha256Bytes,
  sha256Hex,
  toHex,
} from './crypto.js';
export { KinloomHttpError } from './errors.js';
export { decodeSegment, jsonResponse, readJsonBody } from './http/httpPrimitives.js';
export {
  type AgentTokenRejectedReason,
  type CsrfRejectedReason,
  type DigestPrivacyWithheldReason,
  type DigestSendTriggeredReason,
  type DigestUnsubscribeInvalidTokenReason,
  type DigestWebhookInvalidSignatureReason,
  hasSecurityEventEmitter,
  type InviteInvalidReason,
  type KinloomServerPlugin,
  type KinloomServerPorts,
  type MagicLinkInvalidReason,
  type MediaUploadRejectedReason,
  type OAuthFailureReason,
  type PluginOgResolveContext,
  type PluginSitemapRoutesContext,
  type PluginSitemapRoutesResult,
  type ResolvedPluginOgContent,
  SERVER_SECURITY_EVENT_TYPES,
  type ServerDocumentContributions,
  type ServerPrivacyDisclosure,
  type ServerRequestErrorEvent,
  type ServerRequestResponseEvent,
  type ServerRequestStartEvent,
  type ServerSecurityEvent,
  type ServerSecurityEventBase,
  type ServerSecurityEventPayload,
  type ServerSecurityEventType,
  type ServerTelemetryCacheStatus,
  type ServerTimingSpanName,
  sanitizeMediaContentType,
  type WriteForbiddenReason,
} from './http/pluginLifecycle.js';
export {
  assertValidPluginNamespace,
  computeMigrationChecksum,
  pluginIndexPrefix,
  pluginTablePrefix,
  validatePluginMigrations,
} from './http/pluginMigrations.js';
export {
  redactObservabilityText,
  sanitizeObservabilityErrorCode,
} from './http/redaction.js';
export {
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from './http/securityHeaders.js';
export { BundleReadService } from './services/bundleReadService.js';
export {
  compileLivingNamePatternFromStore,
  type LivingNamePatternStore,
} from './services/livingPrivacy.js';
export {
  isMediaBlobLinkedToLiving,
  isSafeRelativeMediaKey,
  type MediaUploadRejectionInfo,
  matchesMagicBytesForMime,
} from './services/mediaService.js';
export type {
  DailyVisitPoint,
  ObservabilityCacheOutcome,
  ObservabilityCacheTotals,
  PageVisitEntityKind,
  PageVisitIncrementInput,
  PageVisitStatsStore,
  PageVisitTopRow,
} from './services/pageVisitStatsPort.js';
export { extensionForImageMime, PluginMediaService } from './services/pluginMediaService.js';
