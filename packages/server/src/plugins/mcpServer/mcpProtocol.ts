export const MCP_PROTOCOL_LATEST = '2026-07-28';
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = new Set<string>([
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
]);

export const MCP_MAX_RESPONSE_BYTES = 64 * 1024;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null | undefined;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export function jsonRpcSuccess(
  id: string | number | null | undefined,
  result: unknown,
  protocolVersion: string
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: id ?? null,
      result,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'MCP-Protocol-Version': protocolVersion,
      },
    }
  );
}

export function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  httpStatus = 200,
  protocolVersion: string = MCP_PROTOCOL_LATEST,
  extraHeaders?: Readonly<Record<string, string>>
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'MCP-Protocol-Version': protocolVersion,
    ...(extraHeaders ?? {}),
  };
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message },
    }),
    { status: httpStatus, headers }
  );
}

/**
 * Validates the `Origin` header on `/mcp` to block DNS rebinding attacks.
 * Non-browser CLI/desktop MCP clients omit `Origin` and are permitted.
 */
export function isAllowedMcpOrigin(
  originHeader: string | null,
  requestOrigin: string,
  allowedOriginsCsv: string
): boolean {
  if (!originHeader || !originHeader.trim()) {
    return true;
  }
  const normalized = originHeader.trim().replace(/\/+$/, '');
  const selfOrigin = requestOrigin.replace(/\/+$/, '');
  if (normalized === selfOrigin) {
    return true;
  }
  const extra = allowedOriginsCsv
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return extra.includes(normalized);
}

/**
 * Validates incoming `MCP-Protocol-Version` header (defaults to latest if omitted).
 */
export function negotiateMcpProtocolVersion(headerValue: string | null): string | null {
  if (!headerValue || !headerValue.trim()) {
    return MCP_PROTOCOL_LATEST;
  }
  const trimmed = headerValue.trim();
  return MCP_SUPPORTED_PROTOCOL_VERSIONS.has(trimmed) ? trimmed : null;
}

/**
 * Enforces header/body consistency for `Mcp-Method` and `Mcp-Name` so WAF/rate-limit rules cannot
 * be bypassed by header spoofing.
 */
export function validateMcpRoutingHeaders(request: Request, body: JsonRpcRequest): string | null {
  const headerMethod = request.headers.get('Mcp-Method')?.trim();
  if (headerMethod && headerMethod !== body.method) {
    return `Mcp-Method header '${headerMethod}' does not match JSON-RPC method '${body.method}'.`;
  }
  const headerName = request.headers.get('Mcp-Name')?.trim();
  if (headerName) {
    const bodyName = typeof body.params?.['name'] === 'string' ? body.params['name'] : null;
    if (bodyName !== headerName) {
      return `Mcp-Name header '${headerName}' does not match JSON-RPC params.name.`;
    }
  }
  return null;
}

/**
 * Wraps untrusted archival text fields (biographies, OCR transcripts, notes) with explicit
 * metadata so clients distinguish archival data from system instructions.
 */
export function frameUntrustedArchivalText(
  text: string,
  maxBytes = 12 * 1024
): {
  readonly content_trust: 'untrusted_archival_data';
  readonly text: string;
  readonly truncated: boolean;
} {
  const encoder = new TextEncoder();
  if (encoder.encode(text).byteLength <= maxBytes) {
    return { content_trust: 'untrusted_archival_data', text, truncated: false };
  }
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && encoder.encode(text.slice(0, end)).byteLength > maxBytes) {
    end -= Math.max(1, Math.floor((encoder.encode(text.slice(0, end)).byteLength - maxBytes) / 2));
  }
  return {
    content_trust: 'untrusted_archival_data',
    text: `${text.slice(0, Math.max(0, end)).trimEnd()}…`,
    truncated: true,
  };
}

/**
 * Caps a serialized tool payload to 64 KB UTF-8 so a single tool call cannot blow an agent's context window.
 */
export function capMcpToolPayload(payload: unknown): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const raw = JSON.stringify(payload);
  const encoder = new TextEncoder();
  if (encoder.encode(raw).byteLength <= MCP_MAX_RESPONSE_BYTES) {
    return { text: raw, truncated: false };
  }
  const preview = frameUntrustedArchivalText(raw, MCP_MAX_RESPONSE_BYTES - 512).text;
  return {
    text: JSON.stringify({
      truncated: true,
      max_bytes: MCP_MAX_RESPONSE_BYTES,
      message: 'Response exceeded 64 KB cap; narrow your query or lower limit.',
      preview,
    }),
    truncated: true,
  };
}

/**
 * Lightweight per-isolate sliding-window rate limiter keyed by actor + method.
 */
export class McpSlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();

  check(
    key: string,
    nowMs: number,
    maxPerMinute: number
  ): { readonly allowed: boolean; readonly retryAfterSeconds: number } {
    const windowMs = 60_000;
    const cutoff = nowMs - windowMs;
    const existing = (this.buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (existing.length >= maxPerMinute) {
      const oldest = existing[0] ?? nowMs;
      this.buckets.set(key, existing);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000)),
      };
    }
    existing.push(nowMs);
    this.buckets.set(key, existing);
    // Prune stale keys periodically to bound memory
    if (this.buckets.size > 512) {
      for (const [bucketKey, times] of this.buckets.entries()) {
        if (times.length === 0 || (times[times.length - 1] ?? 0) <= cutoff) {
          this.buckets.delete(bucketKey);
        }
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
