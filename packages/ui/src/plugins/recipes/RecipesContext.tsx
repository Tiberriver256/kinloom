import type React from 'react';
import { createContext, createElement, useContext, useMemo } from 'react';
import type { RecipesClient } from '../../adapters/recipesClient.js';
import {
  bindBridgedPluginProvider,
  createPluginBridgeKey,
  usePluginBridgeValue,
} from '../../context/pluginBridge.js';
import { DEFAULT_RECIPES_ROUTE_BASE } from '../../lib/recipes/catalogFilter.js';

export interface RecipesPluginRuntimeValue {
  readonly client: RecipesClient;
  readonly basePath: string;
  readonly showIndexWidget: boolean;
  readonly pageTitle: string;
  readonly pageDescription: string;
}

const RecipesPluginContext = createContext<RecipesPluginRuntimeValue | null>(null);
const RECIPES_BRIDGE_KEY = createPluginBridgeKey<RecipesPluginRuntimeValue | null>(
  'RecipesPluginContext',
  null
);

export interface RecipesPluginProviderProps {
  readonly client: RecipesClient;
  readonly basePath: string;
  readonly showIndexWidget: boolean;
  readonly pageTitle: string;
  readonly pageDescription: string;
  readonly children?: React.ReactNode;
}

export const RecipesPluginProvider: React.FC<RecipesPluginProviderProps> = ({
  client,
  basePath,
  showIndexWidget,
  pageTitle,
  pageDescription,
  children,
}) => {
  const value = useMemo<RecipesPluginRuntimeValue>(
    () => ({
      client,
      basePath,
      showIndexWidget,
      pageTitle,
      pageDescription,
    }),
    [client, basePath, showIndexWidget, pageTitle, pageDescription]
  );
  return <RecipesPluginContext.Provider value={value}>{children}</RecipesPluginContext.Provider>;
};

export interface BindRecipesProviderOptions {
  readonly client: RecipesClient;
  readonly basePath?: string | undefined;
  readonly showIndexWidget?: boolean | undefined;
  readonly pageTitle?: string | undefined;
  readonly pageDescription?: string | undefined;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function bindRecipesProvider(
  options: BindRecipesProviderOptions
): React.ComponentType<{ children: React.ReactNode }> {
  const normalizedBasePath = options.basePath ? trimTrailingSlashes(options.basePath.trim()) : '';
  const config: Omit<RecipesPluginProviderProps, 'children'> = {
    client: options.client,
    basePath: normalizedBasePath || DEFAULT_RECIPES_ROUTE_BASE,
    showIndexWidget: options.showIndexWidget ?? true,
    pageTitle: options.pageTitle?.trim() || 'Family Recipe Box',
    pageDescription:
      options.pageDescription?.trim() ||
      'Heirloom recipe cards, kitchen notes, and family culinary traditions preserved alongside the archive.',
  };

  return bindBridgedPluginProvider({
    renderProvider: (children) => createElement(RecipesPluginProvider, config, children),
    context: RecipesPluginContext,
    bridgeKey: RECIPES_BRIDGE_KEY,
  });
}

export function useRecipesPlugin(): RecipesPluginRuntimeValue {
  const direct = useContext(RecipesPluginContext);
  const bridged = usePluginBridgeValue(RECIPES_BRIDGE_KEY);
  const ctx = direct ?? bridged;
  if (!ctx) {
    throw new Error('useRecipesPlugin must be used inside a KinloomApp with createRecipesUiPlugin enabled.');
  }
  return ctx;
}
