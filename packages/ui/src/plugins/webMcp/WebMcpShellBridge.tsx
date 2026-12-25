import type React from 'react';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../../context/ArchiveUiContext.js';
import {
  checkWebMcpRateLimit,
  type WebMcpRateLimitState,
  type WebMcpToolEnvelope,
} from '../../lib/webMcpModel.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { buildWebMcpTools, type WebMcpToolHandlerWrapper } from './toolBuilders.js';
import { useWebMcpState } from './WebMcpContext.js';

/**
 * Headless `appShell` bridge mounted inside `BrowserRouter` and strictly after `PrivateArchiveGate`.
 * Registers route-scoped WebMCP tools via `AbortController` and tears them down cleanly on route
 * change, pause, unmount, or session revocation.
 */
export const WebMcpShellBridge: React.FC = () => {
  const webMcp = useWebMcpState();
  const adapter = webMcp?.adapter;
  const supported = Boolean(webMcp?.supported);
  const paused = Boolean(webMcp?.paused);
  const setActiveTools = webMcp?.setActiveTools;
  const recordInvocation = webMcp?.recordInvocation;
  const { bundle, siteConfig, capabilities, readableSourceIds } = useArchiveData();
  const { setActiveYear, openSourceReader } = useArchiveUiActions();
  const { plugins } = useKinloomPlugins();
  const location = useLocation();
  const navigate = useNavigate();
  const rateLimitRef = useRef<WebMcpRateLimitState>({ timestamps: [] });

  useEffect(() => {
    if (!adapter || !supported || paused) {
      setActiveTools?.([]);
      return undefined;
    }
    if (!bundle || capabilities.canReadArchive === false) {
      setActiveTools?.([]);
      return undefined;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const registeredNames: string[] = [];

    const wrapHandler: WebMcpToolHandlerWrapper = <T,>(
      toolName: string,
      fn: (input: unknown, execSignal?: AbortSignal) => Promise<WebMcpToolEnvelope<T>>
    ) => {
      return async (
        input: unknown,
        execCtx?: { readonly signal?: AbortSignal }
      ): Promise<WebMcpToolEnvelope<T>> => {
        if (signal.aborted || execCtx?.signal?.aborted) {
          return { ok: false, error: 'SESSION_EXPIRED', message: 'Tool session is no longer active.' };
        }
        const limitCheck = checkWebMcpRateLimit(rateLimitRef.current, Date.now());
        rateLimitRef.current = limitCheck.nextState;
        if (!limitCheck.allowed) {
          return {
            ok: false,
            error: 'RATE_LIMITED',
            message: 'Too many tool calls; wait briefly before retrying.',
            retryAfterMs: limitCheck.retryAfterMs,
          };
        }
        recordInvocation?.(toolName);
        try {
          return await fn(input, execCtx?.signal);
        } catch {
          return {
            ok: false,
            error: 'EXECUTION_FAILED',
            message: 'Unable to complete the requested archive action.',
          };
        }
      };
    };

    const tools = buildWebMcpTools({
      bundle,
      siteTitle: siteConfig.site.title,
      pathname: location.pathname,
      readableSourceIds,
      plugins,
      navigate,
      setActiveYear,
      openSourceReader,
      wrapHandler,
    });

    const registrationBatch = Promise.resolve().then(() => {
      for (const def of tools) {
        if (signal.aborted) break;
        if (adapter.registerTool(def, signal)) {
          registeredNames.push(def.name);
        }
      }
      if (!signal.aborted) {
        setActiveTools?.(registeredNames);
      }
    });
    adapter.waitForToolsUntil(registrationBatch);

    return () => {
      controller.abort();
    };
  }, [
    adapter,
    supported,
    paused,
    setActiveTools,
    recordInvocation,
    bundle,
    siteConfig.site.title,
    capabilities.canReadArchive,
    readableSourceIds,
    location.pathname,
    navigate,
    setActiveYear,
    openSourceReader,
    plugins,
  ]);

  return null;
};
