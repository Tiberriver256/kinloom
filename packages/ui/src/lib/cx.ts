const MAX_CX_CACHE_ENTRIES_PER_MODULE = 256;
const cxSingleCache = new WeakMap<Readonly<Record<string, string>>, Map<string, string>>();

function resolveSingleInput(styles: Readonly<Record<string, string>>, input: string): string {
  let moduleCache = cxSingleCache.get(styles);
  if (moduleCache) {
    const cached = moduleCache.get(input);
    if (cached !== undefined) {
      return cached;
    }
  } else {
    moduleCache = new Map();
    cxSingleCache.set(styles, moduleCache);
  }

  let resolved: string;
  if (!input.includes(' ') && !input.includes('\t') && !input.includes('\n')) {
    const scoped = styles[input];
    resolved = scoped && scoped !== input ? `${scoped} ${input}` : input;
  } else {
    const out: string[] = [];
    for (const token of input.split(/\s+/)) {
      if (!token) {
        continue;
      }
      const scoped = styles[token];
      if (scoped && scoped !== token) {
        out.push(scoped);
      }
      out.push(token);
    }
    resolved = out.join(' ');
  }

  if (moduleCache.size >= MAX_CX_CACHE_ENTRIES_PER_MODULE) {
    const oldestKey = moduleCache.keys().next().value;
    if (oldestKey !== undefined) {
      moduleCache.delete(oldestKey);
    }
  }
  moduleCache.set(input, resolved);
  return resolved;
}

/**
 * Composes CSS Module scoped class names with their semantic class hooks so
 * styles remain module-scoped while DOM/E2E selectors and cross-component
 * `:global(...)` hooks stay stable.
 */
export function cx(
  styles: Readonly<Record<string, string>>,
  ...inputs: ReadonlyArray<string | false | null | undefined>
): string {
  if (inputs.length === 1) {
    const single = inputs[0];
    return single ? resolveSingleInput(styles, single) : '';
  }
  const out: string[] = [];
  for (const input of inputs) {
    if (!input) {
      continue;
    }
    const resolved = resolveSingleInput(styles, input);
    if (resolved) {
      out.push(resolved);
    }
  }
  return out.join(' ');
}

/**
 * Joins class strings produced by separate CSS Modules without merging or spreading
 * CSS Module objects together.
 */
export function joinClasses(...parts: ReadonlyArray<string | false | null | undefined>): string {
  const out: string[] = [];
  for (const part of parts) {
    if (part) {
      out.push(part);
    }
  }
  return out.join(' ');
}
