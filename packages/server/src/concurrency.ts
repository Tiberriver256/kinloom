/**
 * Maps `items` through an async `worker` using a per-invocation bounded worker pool,
 * preserving input order and stopping new item claims if any worker rejects.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  if (items.length === 1) {
    return [await worker(items[0] as T, 0)];
  }
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const out = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const runners = Array.from({ length: workerCount }, async () => {
    while (!failed && nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      try {
        out[current] = await worker(items[current] as T, current);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  await Promise.all(runners);
  return out;
}
