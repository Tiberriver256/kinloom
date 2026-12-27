import { describe, expect, it, vi } from 'vitest';
import { mapWithConcurrency } from './concurrency.js';

describe('mapWithConcurrency', () => {
  it('handles empty and single-item inputs via fast paths', async () => {
    const emptyWorker = vi.fn(async (n: number) => n * 2);
    expect(await mapWithConcurrency([], 4, emptyWorker)).toEqual([]);
    expect(emptyWorker).not.toHaveBeenCalled();

    expect(await mapWithConcurrency([7], 4, async (n, idx) => `${idx}:${n * 2}`)).toEqual(['0:14']);
  });

  it('bounds in-flight workers and preserves input order under out-of-order completion', async () => {
    const deferreds: Array<{ readonly index: number; readonly resolve: (v: string) => void }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const mappedPromise = mapWithConcurrency(['a', 'b', 'c', 'd', 'e', 'f'], 3, (item, idx) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<string>((resolve) => {
        deferreds.push({
          index: idx,
          resolve: (val) => {
            inFlight -= 1;
            resolve(val);
          },
        });
      }).then((v) => `${idx}:${item}:${v}`);
    });

    await Promise.resolve();
    expect(deferreds).toHaveLength(3);
    expect(maxInFlight).toBe(3);

    while (deferreds.length > 0) {
      const next = deferreds.pop();
      next?.resolve(`ok-${next.index}`);
      await Promise.resolve();
    }

    const mapped = await mappedPromise;
    expect(mapped).toEqual(['0:a:ok-0', '1:b:ok-1', '2:c:ok-2', '3:d:ok-3', '4:e:ok-4', '5:f:ok-5']);
    expect(maxInFlight).toBe(3);
  });

  it('normalizes NaN, non-finite, non-positive, and fractional limits safely', async () => {
    for (const invalidLimit of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -3]) {
      let inFlight = 0;
      let maxInFlight = 0;
      const result = await mapWithConcurrency([10, 20, 30], invalidLimit, async (n, idx) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return `${idx}:${n}`;
      });
      expect(result).toEqual(['0:10', '1:20', '2:30']);
      expect(maxInFlight).toBe(1);
    }

    // Fractional limit floors to 2
    const deferreds: Array<() => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const fractionalPromise = mapWithConcurrency([1, 2, 3, 4], 2.9, (n) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<number>((resolve) => {
        deferreds.push(() => {
          inFlight -= 1;
          resolve(n * 10);
        });
      });
    });

    await Promise.resolve();
    expect(deferreds).toHaveLength(2);
    expect(maxInFlight).toBe(2);

    while (deferreds.length > 0) {
      deferreds.pop()?.();
      await Promise.resolve();
    }
    expect(await fractionalPromise).toEqual([10, 20, 30, 40]);
    expect(maxInFlight).toBe(2);
  });

  it('stops claiming new items and propagates the first worker rejection', async () => {
    const claimed: number[] = [];
    const errorDeferreds: Array<{
      readonly resolve: () => void;
      readonly reject: (err: Error) => void;
    }> = [];
    const failingPromise = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, (item) => {
      claimed.push(item);
      return new Promise<number>((resolve, reject) => {
        errorDeferreds.push({
          resolve: () => resolve(item),
          reject,
        });
      });
    });

    await Promise.resolve();
    expect(claimed).toEqual([0, 1]);
    errorDeferreds[0]?.reject(new Error('worker boom'));
    errorDeferreds[1]?.resolve();

    await expect(failingPromise).rejects.toThrow('worker boom');
    expect(claimed).toEqual([0, 1]);
  });
});
