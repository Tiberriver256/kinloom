import type { Pronunciation } from './pronunciationSchema.js';

export function mergePronunciationLexicons(
  base?: Readonly<Record<string, Pronunciation>> | null,
  override?: Readonly<Record<string, Pronunciation>> | null
): Record<string, Pronunciation> {
  const out: Record<string, Pronunciation> = {};
  const keyByLower = new Map<string, string>();
  const apply = (source?: Readonly<Record<string, Pronunciation>> | null): void => {
    if (!source) {
      return;
    }
    for (const [key, entry] of Object.entries(source)) {
      const lower = key.toLowerCase();
      const prevKey = keyByLower.get(lower);
      if (prevKey && prevKey !== key) {
        delete out[prevKey];
      }
      keyByLower.set(lower, key);
      out[key] = entry;
    }
  };
  apply(base);
  apply(override);
  return out;
}
