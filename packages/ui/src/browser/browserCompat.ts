/**
 * Zero-dependency, side-effect-safe ES2020 browser runtime compatibility shim
 * for older Safari versions (iOS 14 / 15 / 16.0-16.3, Safari < 16.4).
 *
 * Strictly ES2020-safe itself: no regex lookbehinds, no Object.hasOwn, no .at,
 * no .toSorted/.toReversed/.findLast/.findLastIndex, no .replaceAll, no structuredClone.
 */

export interface LegacyMediaQueryListLike {
  addEventListener?: unknown;
  removeEventListener?: unknown;
  addListener?: (listener: (event: unknown) => void) => void;
  removeListener?: (listener: (event: unknown) => void) => void;
}

export interface BrowserCompatTargets {
  readonly arrayProto?: object;
  readonly stringProto?: object;
  readonly objectCtor?: object;
  readonly globalObj?: object;
  readonly mediaQueryListProto?: object | null;
}

const ownProp = Object.prototype.hasOwnProperty;

function defineCompatMethod(target: object, name: string, value: unknown): void {
  const existing = (target as Record<string, unknown>)[name];
  if (typeof existing === 'function') {
    return;
  }
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

function toLength(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.min(Math.floor(num), 9007199254740991);
}

function toIntegerOrZero(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num === 0) {
    return 0;
  }
  return Math.trunc(num);
}

function arrayToSorted<T>(this: ArrayLike<T>, compareFn?: (a: T, b: T) => number): T[] {
  if (compareFn !== undefined && typeof compareFn !== 'function') {
    throw new TypeError('Array.prototype.toSorted compareFn must be a function or undefined');
  }
  const len = toLength(this.length);
  const copy = new Array<T>(len);
  for (let i = 0; i < len; i += 1) {
    copy[i] = this[i] as T;
  }
  return copy.sort(compareFn);
}

function arrayToReversed<T>(this: ArrayLike<T>): T[] {
  const len = toLength(this.length);
  const copy = new Array<T>(len);
  for (let i = 0; i < len; i += 1) {
    copy[i] = this[len - 1 - i] as T;
  }
  return copy;
}

function arrayAt<T>(this: ArrayLike<T>, index: number): T | undefined {
  const len = toLength(this.length);
  const rel = toIntegerOrZero(index);
  const k = rel >= 0 ? rel : len + rel;
  if (k < 0 || k >= len) {
    return undefined;
  }
  return this[k];
}

function arrayFindLast<T>(
  this: ArrayLike<T>,
  predicate: (value: T, index: number, array: ArrayLike<T>) => unknown,
  thisArg?: unknown
): T | undefined {
  if (typeof predicate !== 'function') {
    throw new TypeError('Array.prototype.findLast predicate must be a function');
  }
  const len = toLength(this.length);
  for (let i = len - 1; i >= 0; i -= 1) {
    const val = this[i] as T;
    if (predicate.call(thisArg, val, i, this)) {
      return val;
    }
  }
  return undefined;
}

function arrayFindLastIndex<T>(
  this: ArrayLike<T>,
  predicate: (value: T, index: number, array: ArrayLike<T>) => unknown,
  thisArg?: unknown
): number {
  if (typeof predicate !== 'function') {
    throw new TypeError('Array.prototype.findLastIndex predicate must be a function');
  }
  const len = toLength(this.length);
  for (let i = len - 1; i >= 0; i -= 1) {
    const val = this[i] as T;
    if (predicate.call(thisArg, val, i, this)) {
      return i;
    }
  }
  return -1;
}

function stringAt(this: unknown, index: number): string | undefined {
  const str = String(this);
  const len = str.length;
  const rel = toIntegerOrZero(index);
  const k = rel >= 0 ? rel : len + rel;
  if (k < 0 || k >= len) {
    return undefined;
  }
  return str.charAt(k);
}

function expandDollarSubstitution(replacement: string, match: string, pos: number, str: string): string {
  let out = '';
  let i = 0;
  while (i < replacement.length) {
    const ch = replacement.charAt(i);
    if (ch === '$' && i + 1 < replacement.length) {
      const next = replacement.charAt(i + 1);
      if (next === '$') {
        out += '$';
        i += 2;
        continue;
      }
      if (next === '&') {
        out += match;
        i += 2;
        continue;
      }
      if (next === '`') {
        out += str.slice(0, pos);
        i += 2;
        continue;
      }
      if (next === "'") {
        out += str.slice(pos + match.length);
        i += 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stringReplaceAll(
  this: unknown,
  searchValue: string | RegExp,
  replaceValue: string | ((substring: string, ...args: unknown[]) => string)
): string {
  if (this === null || this === undefined) {
    throw new TypeError('String.prototype.replaceAll called on null or undefined');
  }
  const str = String(this);
  if (searchValue instanceof RegExp) {
    if (!searchValue.global) {
      throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
    }
    if (typeof replaceValue === 'function') {
      return str.replace(searchValue, replaceValue);
    }
    return str.replace(searchValue, String(replaceValue));
  }

  const search = String(searchValue);
  const isFn = typeof replaceValue === 'function';
  const replacementStr = isFn ? '' : String(replaceValue);

  if (search.length === 0) {
    let out = '';
    for (let i = 0; i <= str.length; i += 1) {
      const piece = isFn
        ? String(replaceValue('', i, str))
        : expandDollarSubstitution(replacementStr, '', i, str);
      out += piece;
      if (i < str.length) {
        out += str.charAt(i);
      }
    }
    return out;
  }

  if (!isFn && replacementStr.indexOf('$') === -1) {
    return str.split(search).join(replacementStr);
  }

  let out = '';
  let fromIndex = 0;
  let matchIndex = str.indexOf(search, fromIndex);
  while (matchIndex !== -1) {
    out += str.slice(fromIndex, matchIndex);
    out += isFn
      ? String(replaceValue(search, matchIndex, str))
      : expandDollarSubstitution(replacementStr, search, matchIndex, str);
    fromIndex = matchIndex + search.length;
    matchIndex = str.indexOf(search, fromIndex);
  }
  return out + str.slice(fromIndex);
}

function objectHasOwn(obj: object, prop: PropertyKey): boolean {
  if (obj === null || obj === undefined) {
    throw new TypeError('Cannot convert undefined or null to object');
  }
  return ownProp.call(Object(obj), prop);
}

function cloneTypedArrayOrView(view: ArrayBufferView): ArrayBufferView {
  const slicedBuffer = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  if (view instanceof DataView) {
    return new DataView(slicedBuffer);
  }
  const ctor = view.constructor as new (buffer: ArrayBufferLike) => ArrayBufferView;
  return new ctor(slicedBuffer);
}

function cloneRecursive(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return seen.get(value);
  }

  if (value instanceof Date) {
    return new Date(value.getTime());
  }

  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }

  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }

  if (ArrayBuffer.isView(value)) {
    return cloneTypedArrayOrView(value);
  }

  if (Array.isArray(value)) {
    const arrCopy: unknown[] = new Array<unknown>(value.length);
    seen.set(value, arrCopy);
    for (let i = 0; i < value.length; i += 1) {
      if (ownProp.call(value, i)) {
        arrCopy[i] = cloneRecursive(value[i], seen);
      }
    }
    return arrCopy;
  }

  if (value instanceof Map) {
    const mapCopy = new Map<unknown, unknown>();
    seen.set(value, mapCopy);
    value.forEach((entryValue, entryKey) => {
      mapCopy.set(cloneRecursive(entryKey, seen), cloneRecursive(entryValue, seen));
    });
    return mapCopy;
  }

  if (value instanceof Set) {
    const setCopy = new Set<unknown>();
    seen.set(value, setCopy);
    value.forEach((entryValue) => {
      setCopy.add(cloneRecursive(entryValue, seen));
    });
    return setCopy;
  }

  if (value instanceof Error) {
    const errCopy = new Error(value.message);
    errCopy.name = value.name;
    if (value.stack !== undefined) {
      errCopy.stack = value.stack;
    }
    return errCopy;
  }

  const proto = Object.getPrototypeOf(value) as object | null;
  const objCopy: Record<string, unknown> =
    proto === null ? (Object.create(null) as Record<string, unknown>) : {};
  seen.set(value, objCopy);

  const sourceRecord = value as Record<string, unknown>;
  const keys = Object.keys(sourceRecord);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key !== undefined) {
      objCopy[key] = cloneRecursive(sourceRecord[key], seen);
    }
  }
  return objCopy;
}

function structuredCloneShim<T>(value: T): T {
  return cloneRecursive(value, new WeakMap<object, unknown>()) as T;
}

function resolveMediaQueryListener(
  listener: unknown,
  wrapperCache: WeakMap<object, (event: unknown) => void>
): ((event: unknown) => void) | null {
  if (typeof listener === 'function') {
    return listener as (event: unknown) => void;
  }
  if (
    typeof listener === 'object' &&
    listener !== null &&
    typeof (listener as { handleEvent?: unknown }).handleEvent === 'function'
  ) {
    const existing = wrapperCache.get(listener);
    if (existing) {
      return existing;
    }
    const wrapped = (event: unknown): void => {
      (listener as { handleEvent: (ev: unknown) => void }).handleEvent(event);
    };
    wrapperCache.set(listener, wrapped);
    return wrapped;
  }
  return null;
}

function installMediaQueryListFallback(proto: object | null | undefined): void {
  if (!proto) {
    return;
  }
  const mqlProto = proto as LegacyMediaQueryListLike;
  if (typeof mqlProto.addEventListener === 'function' || typeof mqlProto.addListener !== 'function') {
    return;
  }
  const wrapperCache = new WeakMap<object, (event: unknown) => void>();

  defineCompatMethod(
    proto,
    'addEventListener',
    function addEventListenerCompat(this: LegacyMediaQueryListLike, type: string, listener: unknown): void {
      if (type !== 'change' || typeof this.addListener !== 'function') {
        return;
      }
      const resolved = resolveMediaQueryListener(listener, wrapperCache);
      if (resolved) {
        this.addListener(resolved);
      }
    }
  );

  defineCompatMethod(
    proto,
    'removeEventListener',
    function removeEventListenerCompat(
      this: LegacyMediaQueryListLike,
      type: string,
      listener: unknown
    ): void {
      if (type !== 'change' || typeof this.removeListener !== 'function') {
        return;
      }
      const resolved = resolveMediaQueryListener(listener, wrapperCache);
      if (resolved) {
        this.removeListener(resolved);
      }
    }
  );
}

function defaultMediaQueryListProto(): object | null {
  if (typeof MediaQueryList !== 'undefined' && MediaQueryList.prototype) {
    return MediaQueryList.prototype;
  }
  return null;
}

/**
 * Installs missing ES2021-ES2023 runtime helpers and Safari 13 MediaQueryList listener
 * fallbacks only when absent on the target runtime. Safe to call repeatedly.
 */
export function installBrowserCompat(targets?: BrowserCompatTargets): void {
  const arrayProto = targets?.arrayProto ?? Array.prototype;
  const stringProto = targets?.stringProto ?? String.prototype;
  const objectCtor = targets?.objectCtor ?? Object;
  const globalObj = targets?.globalObj ?? globalThis;
  const mediaQueryListProto =
    targets && ownProp.call(targets, 'mediaQueryListProto')
      ? targets.mediaQueryListProto
      : defaultMediaQueryListProto();

  defineCompatMethod(arrayProto, 'toSorted', arrayToSorted);
  defineCompatMethod(arrayProto, 'toReversed', arrayToReversed);
  defineCompatMethod(arrayProto, 'at', arrayAt);
  defineCompatMethod(arrayProto, 'findLast', arrayFindLast);
  defineCompatMethod(arrayProto, 'findLastIndex', arrayFindLastIndex);

  defineCompatMethod(stringProto, 'at', stringAt);
  defineCompatMethod(stringProto, 'replaceAll', stringReplaceAll);

  defineCompatMethod(objectCtor, 'hasOwn', objectHasOwn);
  defineCompatMethod(globalObj, 'structuredClone', structuredCloneShim);

  installMediaQueryListFallback(mediaQueryListProto);
}

installBrowserCompat();
