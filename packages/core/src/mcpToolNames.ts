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

const TOOL_SLUG_PATTERN = /^[a-z][a-z0-9_]{1,47}$/;
const PLUGIN_PREFIX_CLEAN_PATTERN = /[^a-z0-9]+/g;

/**
 * Validates a short verb slug declared by a plugin for WebMCP or Server MCP.
 */
export function isValidAgentToolSlug(name: string): boolean {
  return TOOL_SLUG_PATTERN.test(name.trim());
}

function trimUnderscores(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 95) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 95) {
    end -= 1;
  }
  return value.slice(start, end);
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
  const normalizedPrefix = trimUnderscores(
    pluginId
      .trim()
      .toLowerCase()
      .replace(/^kinloom[-_]/, '')
      .replace(PLUGIN_PREFIX_CLEAN_PATTERN, '_')
  );
  if (!normalizedPrefix) {
    throw new RangeError(`Plugin ID '${pluginId}' cannot produce an empty tool namespace prefix.`);
  }
  return `${normalizedPrefix}_${trimmedName}`;
}
