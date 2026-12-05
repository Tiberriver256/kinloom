import { describe, expect, it } from 'vitest';
import { lazyImport } from '../components/lazyImport.js';
import { PENDING_DYNAMIC_IMPORTS_KEY, trackedImport } from './trackedImport.js';

function getPendingSet(): Set<Promise<unknown>> | undefined {
  return (globalThis as Record<PropertyKey, unknown>)[PENDING_DYNAMIC_IMPORTS_KEY] as
    | Set<Promise<unknown>>
    | undefined;
}

describe('trackedImport & lazyImport', () => {
  it('tracks an in-flight promise until resolution and removes it cleanly', async () => {
    let resolveLoad: ((value: string) => void) | undefined;
    const promise = trackedImport(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
    );
    const pending = getPendingSet();
    expect(pending).toBeInstanceOf(Set);
    expect(pending?.has(promise)).toBe(true);

    resolveLoad?.('loaded-module');
    await expect(promise).resolves.toBe('loaded-module');
    expect(pending?.has(promise)).toBe(false);
  });

  it('removes rejected promises without causing unhandled rejections', async () => {
    let rejectLoad: ((reason: Error) => void) | undefined;
    const promise = trackedImport(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectLoad = reject;
        })
    );
    const pending = getPendingSet();
    expect(pending?.has(promise)).toBe(true);

    rejectLoad?.(new Error('simulated chunk failure'));
    await expect(promise).rejects.toThrow('simulated chunk failure');
    expect(pending?.has(promise)).toBe(false);
  });

  it('returns a React lazy exotic component from lazyImport', () => {
    const LazyStub = lazyImport(async () => ({ default: () => null }));
    expect(LazyStub).toBeDefined();
    expect(typeof LazyStub).toBe('object');
  });
});
