import type React from 'react';
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';

export interface PluginBridgeKey<T> {
  readonly id: symbol;
  readonly fallbackValue: T;
}

export function createPluginBridgeKey<T>(description: string, fallbackValue: T): PluginBridgeKey<T> {
  return { id: Symbol(description), fallbackValue };
}

interface StoredBridgeEntry {
  readonly owner: symbol;
  readonly value: unknown;
}

export interface PluginBridgeStore {
  get<T>(key: PluginBridgeKey<T>): T;
  has(key: PluginBridgeKey<unknown>): boolean;
  seed<T>(key: PluginBridgeKey<T>, owner: symbol, value: T): void;
  publish<T>(key: PluginBridgeKey<T>, owner: symbol, value: T): void;
  clear(key: PluginBridgeKey<unknown>, owner: symbol): void;
  subscribe(key: PluginBridgeKey<unknown>, listener: () => void): () => void;
}

export function createPluginBridgeStore(): PluginBridgeStore {
  const entries = new Map<symbol, StoredBridgeEntry>();
  const listenersByKey = new Map<symbol, Set<() => void>>();

  const notify = (keyId: symbol): void => {
    const listeners = listenersByKey.get(keyId);
    if (!listeners) {
      return;
    }
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    get<T>(key: PluginBridgeKey<T>): T {
      const entry = entries.get(key.id);
      return entry !== undefined ? (entry.value as T) : key.fallbackValue;
    },
    has(key: PluginBridgeKey<unknown>): boolean {
      return entries.has(key.id);
    },
    seed<T>(key: PluginBridgeKey<T>, owner: symbol, value: T): void {
      if (!entries.has(key.id)) {
        entries.set(key.id, { owner, value });
      }
    },
    publish<T>(key: PluginBridgeKey<T>, owner: symbol, value: T): void {
      const prev = entries.get(key.id);
      if (prev !== undefined && prev.owner === owner && Object.is(prev.value, value)) {
        return;
      }
      entries.set(key.id, { owner, value });
      notify(key.id);
    },
    clear(key: PluginBridgeKey<unknown>, owner: symbol): void {
      const prev = entries.get(key.id);
      if (prev === undefined || prev.owner !== owner) {
        return;
      }
      entries.delete(key.id);
      notify(key.id);
    },
    subscribe(key: PluginBridgeKey<unknown>, listener: () => void): () => void {
      let listeners = listenersByKey.get(key.id);
      if (!listeners) {
        listeners = new Set();
        listenersByKey.set(key.id, listeners);
      }
      listeners.add(listener);
      return () => {
        const current = listenersByKey.get(key.id);
        if (!current) {
          return;
        }
        current.delete(listener);
        if (current.size === 0) {
          listenersByKey.delete(key.id);
        }
      };
    },
  };
}

export const PluginBridgeContext = createContext<PluginBridgeStore | null>(null);

const NOOP_UNSUBSCRIBE = (): void => {};

export function usePluginBridgeValue<T>(key: PluginBridgeKey<T>, enabled = true): T {
  const store = useContext(PluginBridgeContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      enabled && store ? store.subscribe(key, onStoreChange) : NOOP_UNSUBSCRIBE,
    [enabled, store, key]
  );
  const getSnapshot = useCallback(
    (): T => (enabled && store ? store.get(key) : key.fallbackValue),
    [enabled, store, key]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePublishPluginBridge<T>(key: PluginBridgeKey<T>, value: T): void {
  const store = useContext(PluginBridgeContext);
  const [owner] = useState<symbol>(() => Symbol('plugin-bridge-owner'));

  if (store && !store.has(key)) {
    store.seed(key, owner, value);
  }

  useLayoutEffect(() => {
    if (store) {
      store.publish(key, owner, value);
    }
  }, [store, key, owner, value]);

  useLayoutEffect(() => {
    if (!store) {
      return undefined;
    }
    return () => {
      store.clear(key, owner);
    };
  }, [store, key, owner]);
}

interface BridgeContextPublisherProps<TValue> {
  readonly context: React.Context<TValue>;
  readonly bridgeKey: PluginBridgeKey<TValue>;
}

function BridgeContextPublisher<TValue>({ context, bridgeKey }: BridgeContextPublisherProps<TValue>): null {
  const value = useContext(context);
  usePublishPluginBridge(bridgeKey, value);
  return null;
}

export type SiblingPluginHostRenderer = () => React.ReactElement;

const siblingHostRendererByProvider = new WeakMap<
  React.ComponentType<{ children: React.ReactNode }>,
  SiblingPluginHostRenderer
>();

export function registerSiblingPluginHost(
  provider: React.ComponentType<{ children: React.ReactNode }>,
  renderHost: SiblingPluginHostRenderer
): void {
  siblingHostRendererByProvider.set(provider, renderHost);
}

export function getSiblingPluginHostRenderer(
  provider: React.ComponentType<{ children: React.ReactNode }> | undefined
): SiblingPluginHostRenderer | undefined {
  return provider ? siblingHostRendererByProvider.get(provider) : undefined;
}

export const SiblingPluginHostSlot: React.FC<{ readonly renderHost: SiblingPluginHostRenderer }> = ({
  renderHost,
}) => renderHost();

export function bindBridgedPluginProvider<TValue>(params: {
  readonly renderProvider: (children: React.ReactNode) => React.ReactElement;
  readonly context: React.Context<TValue>;
  readonly bridgeKey: PluginBridgeKey<TValue>;
}): React.ComponentType<{ children: React.ReactNode }> {
  const { renderProvider, context, bridgeKey } = params;
  const boundProvider = (props: { children: React.ReactNode }): React.ReactElement =>
    renderProvider(props.children);
  registerSiblingPluginHost(boundProvider, () =>
    renderProvider(
      createElement<BridgeContextPublisherProps<TValue>>(BridgeContextPublisher, { context, bridgeKey })
    )
  );
  return boundProvider;
}
