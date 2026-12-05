import { type ComponentType, type LazyExoticComponent, lazy } from 'react';
import { trackedImport } from '../lib/trackedImport.js';

/**
 * Drop-in replacement for React.lazy that tracks in-flight dynamic imports
 * while preserving static-string Vite/Rolldown chunk splitting.
 */
export function lazyImport<Props>(
  loader: () => Promise<{ readonly default: ComponentType<Props> }>
): LazyExoticComponent<ComponentType<Props>> {
  return lazy(() => trackedImport(loader));
}
