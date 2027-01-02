import type React from 'react';
import { createContext, createElement, useCallback, useContext, useMemo, useState } from 'react';
import { createBrowserWebMcpAdapter, type WebMcpHostAdapter } from '../../browser/webMcpAdapter.js';
import {
  bindBridgedPluginProvider,
  createPluginBridgeKey,
  usePluginBridgeValue,
} from '../../context/pluginBridge.js';

export interface WebMcpContextValue {
  readonly adapter: WebMcpHostAdapter;
  readonly supported: boolean;
  readonly paused: boolean;
  readonly activeTools: readonly string[];
  readonly lastInvokedTool: string | null;
  readonly setPaused: (paused: boolean) => void;
  readonly setActiveTools: (tools: readonly string[]) => void;
  readonly recordInvocation: (toolName: string) => void;
}

const WebMcpContext = createContext<WebMcpContextValue | null>(null);
const WEBMCP_BRIDGE_KEY = createPluginBridgeKey<WebMcpContextValue | null>('WebMcpContext', null);

export interface WebMcpProviderOptions {
  readonly adapter?: WebMcpHostAdapter | undefined;
}

interface WebMcpProviderInnerProps {
  readonly adapter: WebMcpHostAdapter;
  readonly children?: React.ReactNode;
}

const WebMcpProviderInner: React.FC<WebMcpProviderInnerProps> = ({ adapter, children }) => {
  const [paused, setPausedState] = useState(false);
  const [activeTools, setActiveToolsState] = useState<readonly string[]>([]);
  const [lastInvokedTool, setLastInvokedTool] = useState<string | null>(null);
  const supported = adapter.isSupported();

  const setPaused = useCallback((next: boolean) => {
    setPausedState(next);
  }, []);

  const setActiveTools = useCallback((next: readonly string[]) => {
    setActiveToolsState((prev) =>
      prev.length === next.length && prev.every((item, index) => item === next[index]) ? prev : next
    );
  }, []);

  const recordInvocation = useCallback((toolName: string) => {
    setLastInvokedTool(toolName);
  }, []);

  const value = useMemo<WebMcpContextValue>(
    () => ({
      adapter,
      supported,
      paused,
      activeTools,
      lastInvokedTool,
      setPaused,
      setActiveTools,
      recordInvocation,
    }),
    [adapter, supported, paused, activeTools, lastInvokedTool, setPaused, setActiveTools, recordInvocation]
  );

  return <WebMcpContext.Provider value={value}>{children}</WebMcpContext.Provider>;
};

export function bindWebMcpProvider(
  options: WebMcpProviderOptions = {}
): React.ComponentType<{ children: React.ReactNode }> {
  const resolvedAdapter = options.adapter ?? createBrowserWebMcpAdapter();
  return bindBridgedPluginProvider({
    renderProvider: (children) => createElement(WebMcpProviderInner, { adapter: resolvedAdapter }, children),
    context: WebMcpContext,
    bridgeKey: WEBMCP_BRIDGE_KEY,
  });
}

export function useWebMcpState(): WebMcpContextValue | null {
  const direct = useContext(WebMcpContext);
  const bridged = usePluginBridgeValue(WEBMCP_BRIDGE_KEY);
  return direct ?? bridged;
}
