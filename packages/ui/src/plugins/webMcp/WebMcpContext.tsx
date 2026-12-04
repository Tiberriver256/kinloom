import type React from 'react';
import { createContext, createElement, useCallback, useContext, useMemo, useState } from 'react';
import { createBrowserWebMcpAdapter, type WebMcpHostAdapter } from '../../browser/webMcpAdapter.js';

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

export interface WebMcpProviderOptions {
  readonly adapter?: WebMcpHostAdapter | undefined;
}

interface WebMcpProviderInnerProps {
  readonly adapter: WebMcpHostAdapter;
  readonly children?: React.ReactNode;
}

const WebMcpProviderInner: React.FC<WebMcpProviderInnerProps> = ({ adapter, children }) => {
  const [paused, setPaused] = useState(false);
  const [activeTools, setActiveTools] = useState<readonly string[]>([]);
  const [lastInvokedTool, setLastInvokedTool] = useState<string | null>(null);
  const supported = adapter.isSupported();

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
    [adapter, supported, paused, activeTools, lastInvokedTool, recordInvocation]
  );

  return <WebMcpContext.Provider value={value}>{children}</WebMcpContext.Provider>;
};

export function bindWebMcpProvider(
  options: WebMcpProviderOptions = {}
): React.ComponentType<{ children: React.ReactNode }> {
  const resolvedAdapter = options.adapter ?? createBrowserWebMcpAdapter();
  return (props: { children: React.ReactNode }) =>
    createElement(WebMcpProviderInner, { adapter: resolvedAdapter }, props.children);
}

export function useWebMcpState(): WebMcpContextValue | null {
  return useContext(WebMcpContext);
}
