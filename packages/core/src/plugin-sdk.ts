/**
 * Narrow, stable public Plugin SDK surface for `@kinloom/core`.
 *
 * Extracted `@kinloom/plugin-*` packages should import plugin contracts, storage/settings
 * helpers, MCP/WebMCP extensibility contracts, and living-person privacy guards from
 * `@kinloom/core/plugin-sdk` rather than reaching into internal paths.
 */

// Safe same-origin path guard
export { isSafeSameOriginRelativePath } from './bookPublishing/contracts.js';

// Server plugin contracts, ports, and neutral runtime bindings
export type {
  AppliedPluginMigrationRecord,
  ArchiveRepository,
  BrowserRenderBinding,
  BundleCache,
  CallerPrincipal,
  Clock,
  EmailSender,
  EntityReadStore,
  KinloomServerPlugin,
  KinloomServerPluginContext,
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginRoute,
  KinloomServerPluginScheduledContext,
  KinloomServerPluginSettingsUpdatedEvent,
  KinloomServerPluginStatusContext,
  KinloomServerPluginUserDeletedEvent,
  KinloomServerPluginVersionUpdatedEvent,
  KinloomServerPorts,
  MediaStore,
  PluginDatabaseFactory,
  PluginDatabasePort,
  PluginRouteMinRole,
  PluginSettingsStore,
  PluginSqlMigration,
  PluginSqlRunResult,
  PluginSqlStatement,
  PluginSqlValue,
  StoredPluginSecretMetadata,
  StoredPluginSettingsRecord,
  TransactionalEmailMessage,
} from './contracts.js';
export { storedRecordToEntityPayload } from './contracts.js';

// MCP & WebMCP tool naming and contribution contracts
export {
  isValidAgentToolSlug,
  KINLOOM_MCP_SCOPES,
  type KinloomMcpScope,
  namespaceAgentToolName,
} from './mcpToolNames.js';

// Living-person privacy filter and name-scrubbing guards
export {
  applyPrivacyFilter,
  collectLivingNames,
  compileLivingNamePattern,
  isLivingOnlyNarrative,
  resolveEffectiveLiving,
  scrubLivingNames,
} from './privacy.js';
export type { PluginDocumentation } from './schemas/adminDocs.js';
export type { ChangelogEntry } from './schemas/changelogs.js';
export type { KinloomSiteConfig } from './schemas/config.js';
export type { PluginRuntimeStatus, PluginStatusProbeResult } from './schemas/diagnostics.js';
export type { ArchiveBundle, MediaItem, Narrative, Person, Place, RawPerson } from './schemas/entities.js';
export {
  type KinloomAgentPrivacyGuarantee,
  KinloomAgentPrivacyGuaranteeSchema,
  type KinloomMcpPromptArgument,
  type KinloomMcpPromptContribution,
  type KinloomMcpResourceContribution,
  KinloomMcpScopeSchema,
  type KinloomMcpServerToolContext,
  type KinloomMcpToolContribution,
  type KinloomWebMcpExecutionContext,
  type KinloomWebMcpToolContribution,
} from './schemas/mcpTools.js';

// Plugin settings schema & validation helpers
export {
  extractPluginSettingsDefaults,
  isSecretPluginSettingField,
  iteratePluginSettingFields,
  type PluginSecretFieldState,
  type PluginSecretMutation,
  type PluginSettingAllowedProtocol,
  type PluginSettingField,
  type PluginSettingFieldValidator,
  type PluginSettingScalarValue,
  type PluginSettingSelectOption,
  type PluginSettingsSchema,
  type PluginSettingsSecretWriteOp,
  type PluginSettingsSection,
  type PluginSettingsSnapshot,
  type PluginSettingsUpdateRequest,
  type SerializablePluginSettingField,
  type SerializablePluginSettings,
  type SerializablePluginSettingsSection,
  type ValidatePluginSettingsUpdateResult,
  validatePluginSettingFieldValue,
  validatePluginSettingsSchemaDefinition,
  validatePluginSettingsUpdate,
} from './schemas/pluginSettings.js';

// Pure IPv4/IPv6 SSRF IP policy helpers
export {
  expandIpv6,
  type Ipv4Octets,
  type Ipv6Groups,
  type Ipv6ReservedPolicyOptions,
  isPrivateOrReservedIpv4Octets,
  isPrivateOrReservedIpv6,
  parseIpv4Octets,
} from './ssrfIpPolicy.js';
