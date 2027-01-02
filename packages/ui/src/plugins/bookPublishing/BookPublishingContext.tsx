import type React from 'react';
import { createContext, createElement, useContext, useMemo } from 'react';
import type { BookPublishingClient } from '../../adapters/bookPublishingClient.js';
import {
  bindBridgedPluginProvider,
  createPluginBridgeKey,
  usePluginBridgeValue,
} from '../../context/pluginBridge.js';

export interface BookPublishingContextValue {
  readonly client: BookPublishingClient;
}

const BookPublishingContext = createContext<BookPublishingContextValue | null>(null);
const BOOK_PUBLISHING_BRIDGE_KEY = createPluginBridgeKey<BookPublishingContextValue | null>(
  'BookPublishingContext',
  null
);

export interface BookPublishingProviderProps {
  readonly client: BookPublishingClient;
  readonly children?: React.ReactNode;
}

export const BookPublishingProvider: React.FC<BookPublishingProviderProps> = ({ client, children }) => {
  const value = useMemo<BookPublishingContextValue>(() => ({ client }), [client]);
  return <BookPublishingContext.Provider value={value}>{children}</BookPublishingContext.Provider>;
};

export function bindBookPublishingProvider(
  config: Omit<BookPublishingProviderProps, 'children'>
): React.ComponentType<{ children: React.ReactNode }> {
  return bindBridgedPluginProvider({
    renderProvider: (children) => createElement(BookPublishingProvider, config, children),
    context: BookPublishingContext,
    bridgeKey: BOOK_PUBLISHING_BRIDGE_KEY,
  });
}

export function useBookPublishingContext(): BookPublishingContextValue {
  const direct = useContext(BookPublishingContext);
  const bridged = usePluginBridgeValue(BOOK_PUBLISHING_BRIDGE_KEY);
  const ctx = direct ?? bridged;
  if (!ctx) {
    throw new Error('useBookPublishingContext must be used inside BookPublishingProvider.');
  }
  return ctx;
}
