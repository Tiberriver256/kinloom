import { describe, expect, it } from 'vitest';
import { mapWithConcurrency } from './concurrency.js';

describe('mapWithConcurrency', () => {
  it('handles empty and single-item inputs without spawning a pool', async () => {
    expect(await mapWithConcurrency([], 6, async (x: number) => x * 2)).toEqual([]);
    expect(await mapWithConcurrency([21], 6, async (x, idx) => `${idx}:${x * 2}`)).toEqual(['0:42']);
  });

  it('preserves input order under out-of-order completion and stops claiming on rejection', async () => {
    const ordered = await mapWithConcurrency([1, 2, 3, 4], 2, async (item) => {
      if (item % 2 === 1) {
        await Promise.resolve();
      }
      return item * 10;
    });
    expect(ordered).toEqual([10, 20, 30, 40]);

    const started: number[] = [];
    const gates: Array<() => void> = [];
    const pending = mapWithConcurrency([0, 1, 2, 3, 4], 2, async (item) => {
      started.push(item);
      await new Promise<void>((resolve) => {
        gates.push(resolve);
      });
      if (item === 0) {
        throw new Error('boom');
      }
      return item;
    });

    while (gates.length < 2) {
      await Promise.resolve();
    }
    gates[0]?.();
    await Promise.resolve();
    gates[1]?.();

    await expect(pending).rejects.toThrow('boom');
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(started).toEqual([0, 1]);
  });
});
