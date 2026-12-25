import { describe, expect, it, vi } from 'vitest';
import { installBrowserCompat } from './browserCompat.js';

interface InstalledArrayProto {
  toSorted: <T>(this: ArrayLike<T>, compareFn?: (a: T, b: T) => number) => T[];
  toReversed: <T>(this: ArrayLike<T>) => T[];
  at: <T>(this: ArrayLike<T>, index: number) => T | undefined;
  findLast: <T>(
    this: ArrayLike<T>,
    predicate: (value: T, index: number, array: ArrayLike<T>) => unknown,
    thisArg?: unknown
  ) => T | undefined;
  findLastIndex: <T>(
    this: ArrayLike<T>,
    predicate: (value: T, index: number, array: ArrayLike<T>) => unknown,
    thisArg?: unknown
  ) => number;
}

interface InstalledStringProto {
  at: (this: unknown, index: number) => string | undefined;
  replaceAll: (
    this: unknown,
    searchValue: string | RegExp,
    replaceValue: string | ((substring: string, ...args: unknown[]) => string)
  ) => string;
}

interface InstalledObjectCtor {
  hasOwn: (obj: object, prop: PropertyKey) => boolean;
}

interface InstalledGlobalObj {
  structuredClone: <T>(value: T) => T;
}

interface LegacyMqlTarget {
  addListener: (fn: (event: unknown) => void) => void;
  removeListener: (fn: (event: unknown) => void) => void;
  addEventListener?: (type: string, listener: unknown) => void;
  removeEventListener?: (type: string, listener: unknown) => void;
}

function installIntoIsolatedTargets() {
  const arrayProto = {} as InstalledArrayProto;
  const stringProto = {} as InstalledStringProto;
  const objectCtor = {} as InstalledObjectCtor;
  const globalObj = {} as InstalledGlobalObj;
  const addListener = vi.fn();
  const removeListener = vi.fn();
  const mediaQueryListProto: LegacyMqlTarget = { addListener, removeListener };

  installBrowserCompat({
    arrayProto,
    stringProto,
    objectCtor,
    globalObj,
    mediaQueryListProto,
  });

  return {
    arrayProto,
    stringProto,
    objectCtor,
    globalObj,
    mediaQueryListProto,
    addListener,
    removeListener,
  };
}

describe('browserCompat ES2020 Safari compatibility shim', () => {
  it('polyfills Array.prototype toSorted, toReversed, at, findLast, and findLastIndex without mutating originals', () => {
    const { arrayProto } = installIntoIsolatedTargets();

    const nums = [3, 1, 2];
    expect(arrayProto.toSorted.call(nums)).toEqual([1, 2, 3]);
    expect(
      arrayProto.toSorted.call<number[], [(a: number, b: number) => number], number[]>(nums, (a, b) => b - a)
    ).toEqual([3, 2, 1]);
    expect(nums).toEqual([3, 1, 2]);
    expect(() =>
      arrayProto.toSorted.call(nums, 'not-a-fn' as unknown as (a: unknown, b: unknown) => number)
    ).toThrow(TypeError);

    expect(arrayProto.toReversed.call(nums)).toEqual([2, 1, 3]);
    expect(nums).toEqual([3, 1, 2]);

    expect(arrayProto.at.call(nums, 0)).toBe(3);
    expect(arrayProto.at.call(nums, -1)).toBe(2);
    expect(arrayProto.at.call(nums, -3)).toBe(3);
    expect(arrayProto.at.call(nums, 3)).toBeUndefined();
    expect(arrayProto.at.call(nums, -4)).toBeUndefined();
    expect(arrayProto.at.call(nums, Number.NaN)).toBe(3);
    expect(arrayProto.at.call({ length: -2 } as ArrayLike<number>, 0)).toBeUndefined();

    type TaggedItem = { id: number; tag: string };
    const items: TaggedItem[] = [
      { id: 1, tag: 'a' },
      { id: 2, tag: 'b' },
      { id: 3, tag: 'a' },
    ];
    expect(
      arrayProto.findLast.call<TaggedItem[], [(x: TaggedItem) => boolean], TaggedItem | undefined>(
        items,
        (x) => x.tag === 'a'
      )
    ).toEqual({ id: 3, tag: 'a' });
    expect(
      arrayProto.findLast.call<TaggedItem[], [(x: TaggedItem) => boolean], TaggedItem | undefined>(
        items,
        (x) => x.tag === 'z'
      )
    ).toBeUndefined();
    expect(
      arrayProto.findLastIndex.call<TaggedItem[], [(x: TaggedItem) => boolean], number>(
        items,
        (x) => x.tag === 'a'
      )
    ).toBe(2);
    expect(
      arrayProto.findLastIndex.call<TaggedItem[], [(x: TaggedItem) => boolean], number>(
        items,
        (x) => x.tag === 'z'
      )
    ).toBe(-1);

    const ctx = { wanted: 'b' };
    expect(
      arrayProto.findLast.call<
        TaggedItem[],
        [(this: { wanted: string }, x: TaggedItem) => boolean, { wanted: string }],
        TaggedItem | undefined
      >(
        items,
        function (this: { wanted: string }, x) {
          return x.tag === this.wanted;
        },
        ctx
      )
    ).toEqual({ id: 2, tag: 'b' });
    expect(() => arrayProto.findLast.call(items, null as unknown as () => boolean)).toThrow(TypeError);
    expect(() => arrayProto.findLastIndex.call(items, null as unknown as () => boolean)).toThrow(TypeError);
  });

  it('polyfills String.prototype at and replaceAll including RegExp, empty search, dollar substitutions, and replacer functions', () => {
    const { stringProto } = installIntoIsolatedTargets();

    expect(stringProto.at.call('kinloom', 0)).toBe('k');
    expect(stringProto.at.call('kinloom', -1)).toBe('m');
    expect(stringProto.at.call('kinloom', 99)).toBeUndefined();
    expect(stringProto.at.call('kinloom', -99)).toBeUndefined();

    expect(stringProto.replaceAll.call('a-b-c', '-', '_')).toBe('a_b_c');
    expect(stringProto.replaceAll.call('foo bar foo', 'foo', '$$$&')).toBe('$foo bar $foo');
    expect(stringProto.replaceAll.call('abXcd', 'X', "[$`|$']")).toBe('ab[ab|cd]cd');
    expect(stringProto.replaceAll.call('abc', 'b', '$x')).toBe('a$xc');
    expect(stringProto.replaceAll.call('ab', '', '-')).toBe('-a-b-');
    expect(stringProto.replaceAll.call('ab', '', (_m, idx) => String(idx))).toBe('0a1b2');
    expect(stringProto.replaceAll.call('cat and cat', 'cat', (m, offset) => `${m}@${String(offset)}`)).toBe(
      'cat@0 and cat@8'
    );
    expect(stringProto.replaceAll.call('1a2b', /\d/g, '#')).toBe('#a#b');
    expect(stringProto.replaceAll.call('1a2b', /\d/g, (m) => `[${m}]`)).toBe('[1]a[2]b');
    expect(() => stringProto.replaceAll.call('abc', /a/, 'b')).toThrow(TypeError);
    expect(() => stringProto.replaceAll.call(null, 'a', 'b')).toThrow(TypeError);
  });

  it('polyfills Object.hasOwn including null-prototype objects and inherited properties', () => {
    const { objectCtor } = installIntoIsolatedTargets();

    const nullProto = Object.create(null) as { year?: number };
    nullProto.year = 1880;
    expect(objectCtor.hasOwn(nullProto, 'year')).toBe(true);
    expect(objectCtor.hasOwn(nullProto, 'missing')).toBe(false);

    const parent = { inherited: true };
    const child = Object.create(parent) as { own?: boolean; inherited?: boolean };
    child.own = true;
    expect(objectCtor.hasOwn(child, 'own')).toBe(true);
    expect(objectCtor.hasOwn(child, 'inherited')).toBe(false);
    expect(() => objectCtor.hasOwn(null as unknown as object, 'a')).toThrow(TypeError);
  });

  it('polyfills globalThis.structuredClone for primitives, objects, arrays, Date, RegExp, Map, Set, binary views, Error, null-proto, and cycles', () => {
    const { globalObj } = installIntoIsolatedTargets();
    const clone = globalObj.structuredClone;

    expect(clone(42)).toBe(42);
    expect(clone('hello')).toBe('hello');
    expect(clone(null)).toBeNull();
    expect(clone(undefined)).toBeUndefined();

    const nullProto = Object.create(null) as { k?: string };
    nullProto.k = 'v';
    interface CloneSample {
      name: string;
      nested: { arr: [number, { two: number }] };
      date: Date;
      re: RegExp;
      map: Map<{ key: number }, string[]>;
      set: Set<{ item: string }>;
      buf: ArrayBuffer;
      typed: Uint16Array;
      view: DataView;
      err: Error;
      nullProto: { k?: string };
      self?: CloneSample;
    }
    const original: CloneSample = {
      name: 'Sidney Jones',
      nested: { arr: [1, { two: 2 }] },
      date: new Date('1901-05-04T00:00:00.000Z'),
      re: /abc/gi,
      map: new Map([[{ key: 1 }, ['val']]]),
      set: new Set([{ item: 'x' }]),
      buf: new Uint8Array([7, 8, 9]).buffer,
      typed: new Uint16Array([10, 20]),
      view: new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2),
      err: new Error('boom'),
      nullProto,
    };
    original.self = original;

    const cloned = clone(original);
    expect(cloned).not.toBe(original);
    expect(cloned.self).toBe(cloned);
    expect(cloned.nested).not.toBe(original.nested);
    expect(cloned.date.toISOString()).toBe('1901-05-04T00:00:00.000Z');
    expect(cloned.date).not.toBe(original.date);
    expect(cloned.re.source).toBe('abc');
    expect(cloned.re.flags).toBe('gi');
    expect(cloned.re).not.toBe(original.re);

    expect(cloned.map).toBeInstanceOf(Map);
    expect(cloned.map.size).toBe(1);
    expect(cloned.map).not.toBe(original.map);

    expect(cloned.set).toBeInstanceOf(Set);
    expect(cloned.set.size).toBe(1);
    expect(cloned.set).not.toBe(original.set);

    expect(new Uint8Array(cloned.buf)).toEqual(new Uint8Array([7, 8, 9]));
    expect(cloned.buf).not.toBe(original.buf);
    expect(cloned.typed).toEqual(new Uint16Array([10, 20]));
    expect(cloned.typed).not.toBe(original.typed);
    expect(cloned.view.getUint8(0)).toBe(2);
    expect(cloned.view.getUint8(1)).toBe(3);
    expect(cloned.err.message).toBe('boom');
    expect(Object.getPrototypeOf(cloned.nullProto)).toBeNull();
    expect(cloned.nullProto.k).toBe('v');

    // Sparse arrays keep holes without throwing
    const sparse = new Array<number>(3);
    sparse[1] = 99;
    const clonedSparse = clone(sparse);
    expect(clonedSparse.length).toBe(3);
    expect(clonedSparse[1]).toBe(99);
    expect(0 in clonedSparse).toBe(false);
  });

  it('bridges Safari 13 MediaQueryList.prototype addEventListener/removeEventListener onto addListener/removeListener', () => {
    const { mediaQueryListProto, addListener, removeListener } = installIntoIsolatedTargets();
    const fn = vi.fn();

    mediaQueryListProto.addEventListener?.('change', fn);
    mediaQueryListProto.removeEventListener?.('change', fn);
    expect(addListener).toHaveBeenCalledWith(fn);
    expect(removeListener).toHaveBeenCalledWith(fn);

    const listenerObj = { handleEvent: vi.fn() };
    mediaQueryListProto.addEventListener?.('change', listenerObj);
    const wrapped = addListener.mock.calls[1]?.[0] as (ev: unknown) => void;
    wrapped({ matches: true });
    expect(listenerObj.handleEvent).toHaveBeenCalledWith({ matches: true });
    mediaQueryListProto.removeEventListener?.('change', listenerObj);
    expect(removeListener).toHaveBeenCalledWith(wrapped);

    // Non-change events and non-callable listeners are ignored safely
    mediaQueryListProto.addEventListener?.('resize', fn);
    mediaQueryListProto.addEventListener?.('change', null);
    mediaQueryListProto.removeEventListener?.('resize', fn);
    mediaQueryListProto.removeEventListener?.('change', null);
    expect(addListener).toHaveBeenCalledTimes(2);
    expect(removeListener).toHaveBeenCalledTimes(2);
  });

  it('does not overwrite existing native implementations and is safe to call repeatedly on defaults', () => {
    const nativeToSorted = vi.fn(() => ['native']);
    const nativeHasOwn = vi.fn(() => true);
    const nativeClone = vi.fn((x: unknown) => x);
    const nativeAddEventListener = vi.fn();

    const arrayProto = { toSorted: nativeToSorted };
    const objectCtor = { hasOwn: nativeHasOwn };
    const globalObj = { structuredClone: nativeClone };
    const mediaQueryListProto = { addEventListener: nativeAddEventListener, addListener: vi.fn() };

    installBrowserCompat({ arrayProto, objectCtor, globalObj, mediaQueryListProto });
    expect(arrayProto.toSorted).toBe(nativeToSorted);
    expect(objectCtor.hasOwn).toBe(nativeHasOwn);
    expect(globalObj.structuredClone).toBe(nativeClone);
    expect(mediaQueryListProto.addEventListener).toBe(nativeAddEventListener);

    // Default global installation is idempotent
    installBrowserCompat();
    installBrowserCompat({ mediaQueryListProto: null });
    expect([2, 1].toSorted()).toEqual([1, 2]);
  });
});
