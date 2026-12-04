import { z } from 'zod';
import type { ArchiveBundle } from './entities.js';

/**
 * Privacy guarantee declared by every AI tool contribution.
 * - `'deceased_only'`: strictly filters out any living person (`is_living` or `'Living'`).
 *   Required for all v1 WebMCP browser tools.
 * - `'respects_archive_mode'`: enforces the server archive's `public` vs `private` redaction policy.
 */
export type KinloomAgentPrivacyGuarantee = 'deceased_only' | 'respects_archive_mode';

/**
 * Least-privilege MCP server scopes.
 * Structural Poka-Yoke: `'archive:admin'` is intentionally absent from this union and can never be exposed via MCP.
 */
export type KinloomMcpScope = 'archive:read' | 'archive:propose' | 'archive:write';

export const KINLOOM_MCP_SCOPES: readonly KinloomMcpScope[] = [
  'archive:read',
  'archive:propose',
  'archive:write',
];

export const KinloomMcpScopeSchema = z.enum(['archive:read', 'archive:propose', 'archive:write']);

export const KinloomAgentPrivacyGuaranteeSchema = z.enum(['deceased_only', 'respects_archive_mode']);

const TOOL_SLUG_PATTERN = /^[a-z][a-z0-9_]{1,47}$/;
const PLUGIN_PREFIX_CLEAN_PATTERN = /[^a-z0-9]+/g;

/**
 * Validates a short verb slug declared by a plugin for WebMCP or Server MCP.
 */
export function isValidAgentToolSlug(name: string): boolean {
  return TOOL_SLUG_PATTERN.test(name.trim());
}

/**
 * Normalizes a plugin ID into a safe lowercase snake_case prefix and namespaces a tool slug
 * as `<prefix>_<name>` so sibling plugins cannot collide with core `kinloom_*` tools or each other.
 */
export function namespaceAgentToolName(pluginId: string, toolName: string): string {
  const trimmedName = toolName.trim();
  if (!isValidAgentToolSlug(trimmedName)) {
    throw new RangeError(
      `Agent tool name '${toolName}' from plugin '${pluginId}' must match ${TOOL_SLUG_PATTERN.source}.`
    );
  }
  const normalizedPrefix = pluginId
    .trim()
    .toLowerCase()
    .replace(/^kinloom[-_]/, '')
    .replace(PLUGIN_PREFIX_CLEAN_PATTERN, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalizedPrefix) {
    throw new RangeError(`Plugin ID '${pluginId}' cannot produce an empty tool namespace prefix.`);
  }
  return `${normalizedPrefix}_${trimmedName}`;
}

/**
 * Execution context passed to sibling UI plugin WebMCP tools.
 */
export interface KinloomWebMcpExecutionContext {
  readonly bundle: ArchiveBundle | null;
  readonly pathname: string;
  readonly signal?: AbortSignal;
}

/**
 * Declarative browser-side WebMCP tool contribution exposed by a sibling `@kinloom/ui` plugin.
 * Runtime-agnostic: carries zero DOM or WebMCP SDK dependencies.
 */
export interface KinloomWebMcpToolContribution<TInput = unknown, TOutput = unknown> {
  /** Short verb slug; host automatically namespaces as `<pluginPrefix>_<name>`. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<TInput>;
  /** Optional route prefix matcher (e.g. `'/recipes'`); omitted = available globally. */
  readonly routePrefix?: string;
  /** Mandatory privacy declaration; v1 WebMCP host rejects anything except `'deceased_only'`. */
  readonly privacy: KinloomAgentPrivacyGuarantee;
  readonly readOnly: boolean;
  readonly untrustedContent?: boolean;
  readonly execute: (input: TInput, ctx: KinloomWebMcpExecutionContext) => Promise<TOutput>;
}

/**
 * Execution context passed to sibling server plugin MCP tools.
 */
export interface KinloomMcpServerToolContext {
  readonly mode: 'private' | 'public';
  readonly origin: string;
  readonly scope: KinloomMcpScope;
  readonly bundle: ArchiveBundle;
  readonly signal?: AbortSignal;
}

/**
 * Declarative backend MCP tool contribution exposed by a sibling `KinloomServerPlugin`.
 * Runtime-agnostic: carries zero MCP transport or HTTP framework dependencies.
 */
export interface KinloomMcpToolContribution<TInput = unknown, TOutput = unknown> {
  /** Short verb slug; host automatically namespaces as `<pluginPrefix>_<name>`. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly requiredScope: KinloomMcpScope;
  readonly privacy: KinloomAgentPrivacyGuarantee;
  readonly readOnly: boolean;
  readonly requiresStewardReview?: boolean;
  readonly untrustedContent?: boolean;
  readonly execute: (input: TInput, ctx: KinloomMcpServerToolContext) => Promise<TOutput>;
}

export interface KinloomMcpResourceContribution {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
  readonly requiredScope: KinloomMcpScope;
  readonly privacy: KinloomAgentPrivacyGuarantee;
  readonly read: (ctx: KinloomMcpServerToolContext) => Promise<string>;
}

export interface KinloomMcpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
}

export interface KinloomMcpPromptContribution {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly KinloomMcpPromptArgument[];
  readonly requiredScope: KinloomMcpScope;
  readonly render: (args: Readonly<Record<string, string>>) => string;
}

/**
 * Shared Zod input schemas for Kinloom's canonical archival agent tools (used by both WebMCP and Server MCP).
 */
export const McpEmptyInputSchema = z.object({}).strict();

export const McpSearchPeopleInputSchema = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(50).optional(),
  branch: z.string().trim().max(80).optional(),
  birth_year_min: z.number().int().min(1000).max(2100).optional(),
  birth_year_max: z.number().int().min(1000).max(2100).optional(),
  cursor: z.string().trim().max(120).optional(),
});

export const McpGetPersonInputSchema = z.object({
  id_or_slug: z.string().trim().min(1).max(160),
});

export const McpKinshipPathInputSchema = z.object({
  from_person: z.string().trim().min(1).max(160),
  to_person: z.string().trim().min(1).max(160),
});

export const McpSearchPlacesInputSchema = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().trim().max(120).optional(),
});

export const McpSearchEventsInputSchema = z.object({
  query: z.string().trim().max(120).optional(),
  event_type: z.string().trim().max(60).optional(),
  person_id: z.string().trim().max(160).optional(),
  place_id: z.string().trim().max(160).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().trim().max(120).optional(),
});

export const McpGetEventInputSchema = z.object({
  id: z.string().trim().min(1).max(160),
});

export const McpSearchSourcesInputSchema = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().trim().max(120).optional(),
});

export const McpGetNarrativeInputSchema = z.object({
  id_or_slug: z.string().trim().min(1).max(160),
});

export const McpListRevisionsInputSchema = z.object({
  entity_id: z.string().trim().max(160).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export const McpEvidenceGapsInputSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});
