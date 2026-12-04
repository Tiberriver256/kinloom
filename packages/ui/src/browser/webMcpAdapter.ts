/**
 * Thin browser adapter isolating all access to `document.modelContext` (and early Chrome 146
 * `navigator.modelContext` fallback) plus `window.isSecureContext`.
 *
 * This is the ONLY file in `@kinloom/ui` permitted to touch WebMCP browser globals.
 */

export interface WebMcpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly consequentialHint?: boolean;
  readonly untrustedContentHint?: boolean;
}

export interface WebMcpRegisteredToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations?: WebMcpToolAnnotations;
  readonly execute: (input: unknown, context?: { readonly signal?: AbortSignal }) => Promise<unknown>;
}

interface RawModelContext {
  registerTool(tool: WebMcpRegisteredToolDefinition, options?: { readonly signal?: AbortSignal }): void;
  waitForToolsUntil?(promise: Promise<unknown>): void;
}

export interface WebMcpHostAdapter {
  isSecureContext(): boolean;
  isSupported(): boolean;
  registerTool(tool: WebMcpRegisteredToolDefinition, signal: AbortSignal): boolean;
  waitForToolsUntil(promise: Promise<unknown>): void;
}

function isModelContextLike(value: unknown): value is RawModelContext {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('registerTool' in value)) {
    return false;
  }
  const candidate = Reflect.get(value, 'registerTool');
  return typeof candidate === 'function';
}

function resolveRawModelContext(): RawModelContext | null {
  if (typeof document !== 'undefined') {
    const docContext: unknown = Reflect.get(document, 'modelContext');
    if (isModelContextLike(docContext)) {
      return docContext;
    }
  }
  if (typeof navigator !== 'undefined') {
    const navContext: unknown = Reflect.get(navigator, 'modelContext');
    if (isModelContextLike(navContext)) {
      return navContext;
    }
  }
  return null;
}

export function createBrowserWebMcpAdapter(): WebMcpHostAdapter {
  return {
    isSecureContext(): boolean {
      return typeof window !== 'undefined' && Boolean(window.isSecureContext);
    },
    isSupported(): boolean {
      return this.isSecureContext() && resolveRawModelContext() !== null;
    },
    registerTool(tool: WebMcpRegisteredToolDefinition, signal: AbortSignal): boolean {
      if (!this.isSecureContext()) {
        return false;
      }
      const ctx = resolveRawModelContext();
      if (!ctx) {
        return false;
      }
      ctx.registerTool(tool, { signal });
      return true;
    },
    waitForToolsUntil(promise: Promise<unknown>): void {
      const ctx = resolveRawModelContext();
      if (ctx && typeof ctx.waitForToolsUntil === 'function') {
        ctx.waitForToolsUntil(promise);
      }
    },
  };
}
