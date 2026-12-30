import { CORE_SCHEMA, dump as dumpYamlRaw } from 'js-yaml';
import { fastLocaleCompare } from './fastCompare.js';

export { parseYamlFast } from './yamlReader.js';

interface PreferredOrderMeta {
  readonly order: readonly string[];
  readonly rankMap: ReadonlyMap<string, number>;
  readonly formattedKeys: readonly string[];
  readonly d0Scalar: readonly string[];
  readonly d0Header: readonly string[];
  readonly d1FirstScalar: readonly string[];
  readonly d1FirstHeader: readonly string[];
  readonly d1ContScalar: readonly string[];
  readonly d1ContHeader: readonly string[];
}

interface OrderedMappingShape {
  readonly rawKeys: readonly string[];
  readonly sortedKeys: readonly string[];
  readonly scalarPrefixes: readonly string[];
  readonly headerPrefixes: readonly string[];
  readonly inOrder: boolean;
}

interface SmallUnorderedShape {
  readonly depth: number;
  readonly firstLinePrefix: string | null;
  readonly keyCount: 2 | 3;
  readonly raw0: string;
  readonly raw1: string;
  readonly raw2: string;
  readonly sorted0: string;
  readonly sorted1: string;
  readonly sorted2: string;
  readonly sp0: string;
  readonly hp0: string;
  readonly sp1: string;
  readonly hp1: string;
  readonly sp2: string;
  readonly hp2: string;
}

interface YamlWriter {
  out: string;
  readonly checkOwn: boolean;
  uShape0: SmallUnorderedShape | undefined;
  uShape1: SmallUnorderedShape | undefined;
  uShape2: SmallUnorderedShape | undefined;
  uShape3: SmallUnorderedShape | undefined;
  uNextSlot: number;
}

const EMPTY_PROTO_CHECK_OBJ: Record<string, unknown> = {};
const rankMapCache = new WeakMap<readonly string[], ReadonlyMap<string, number>>();
const preferredOrderMetaCache = new WeakMap<readonly string[], PreferredOrderMeta>();
const INDENTS: string[] = Array.from({ length: 32 }, (_, i) => '  '.repeat(i));
const ITEM_PREFIXES: string[] = Array.from({ length: 32 }, (_, i) => `${'  '.repeat(i)}- `);

function getIndent(depth: number): string {
  return INDENTS[depth] ?? '  '.repeat(depth);
}

function getItemPrefix(depth: number): string {
  return ITEM_PREFIXES[depth] ?? `${'  '.repeat(depth)}- `;
}

function hasEnumerableObjectPrototypeKeys(): boolean {
  for (const _ in EMPTY_PROTO_CHECK_OBJ) {
    return true;
  }
  return false;
}

export function getRankMap(order?: readonly string[]): ReadonlyMap<string, number> | undefined {
  if (!order || order.length === 0) {
    return undefined;
  }
  let cached = rankMapCache.get(order);
  if (!cached) {
    const map = new Map<string, number>();
    order.forEach((key, i) => {
      map.set(key, i);
    });
    cached = map;
    rankMapCache.set(order, cached);
  }
  return cached;
}

function getPreferredOrderMeta(order?: readonly string[]): PreferredOrderMeta | undefined {
  if (!order || order.length === 0) {
    return undefined;
  }
  let cached = preferredOrderMetaCache.get(order);
  if (!cached) {
    const rankMap = getRankMap(order);
    if (!rankMap) {
      return undefined;
    }
    let dedupedOrder: readonly string[];
    let effectiveRankMap = rankMap;
    if (rankMap.size === order.length) {
      dedupedOrder = order;
    } else {
      const unique: string[] = [];
      const dedupedRankMap = new Map<string, number>();
      for (let i = 0; i < order.length; i += 1) {
        const key = order[i];
        if (key !== undefined && rankMap.get(key) === i) {
          dedupedRankMap.set(key, unique.length);
          unique.push(key);
        }
      }
      dedupedOrder = unique;
      effectiveRankMap = dedupedRankMap;
    }
    const formattedKeys: string[] = new Array(dedupedOrder.length);
    const d0Scalar: string[] = new Array(dedupedOrder.length);
    const d0Header: string[] = new Array(dedupedOrder.length);
    const d1FirstScalar: string[] = new Array(dedupedOrder.length);
    const d1FirstHeader: string[] = new Array(dedupedOrder.length);
    const d1ContScalar: string[] = new Array(dedupedOrder.length);
    const d1ContHeader: string[] = new Array(dedupedOrder.length);
    for (let i = 0; i < dedupedOrder.length; i += 1) {
      const rawKey = dedupedOrder[i] ?? '';
      const fk = formatYamlKey(rawKey);
      formattedKeys[i] = fk;
      d0Scalar[i] = `${fk}: `;
      d0Header[i] = `${fk}:\n`;
      d1FirstScalar[i] = `- ${fk}: `;
      d1FirstHeader[i] = `- ${fk}:\n`;
      d1ContScalar[i] = `  ${fk}: `;
      d1ContHeader[i] = `  ${fk}:\n`;
    }
    cached = {
      order: dedupedOrder,
      rankMap: effectiveRankMap,
      formattedKeys,
      d0Scalar,
      d0Header,
      d1FirstScalar,
      d1FirstHeader,
      d1ContScalar,
      d1ContHeader,
    };
    preferredOrderMetaCache.set(order, cached);
  }
  return cached;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const CORE_KEYWORDS = new Set([
  'null',
  'Null',
  'NULL',
  '~',
  'true',
  'True',
  'TRUE',
  'false',
  'False',
  'FALSE',
  '.nan',
  '.NaN',
  '.NAN',
  '.inf',
  '.Inf',
  '.INF',
  '+.inf',
  '+.Inf',
  '+.INF',
  '-.inf',
  '-.Inf',
  '-.INF',
]);

// Single UTF-16 code-unit character-class scan (no lookbehind; safe on Safari < 16.4).
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional YAML 1.2 C0/C1 control char detection
const UNSAFE_PLAIN_CHAR_RE = /[\u0000-\u001f\u007f-\u009f:#[\]{}"\\\ud800-\udfff]/;

/**
 * Exact char-code equivalent of YAML 1.2 Core Schema numeric tokens (plus underscore/hex/octal/binary forms)
 * on the full scalar, leaving prose strings like "1890 Cedar County Directory Listing" unquoted.
 */
function isNumericLike(val: string, len: number, first: number): boolean {
  if (first === 48 && len >= 3) {
    const c1 = val.charCodeAt(1);
    if (c1 === 120 || c1 === 88 || c1 === 111 || c1 === 79 || c1 === 98 || c1 === 66) {
      for (let i = 2; i < len; i += 1) {
        const c = val.charCodeAt(i);
        if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102) || c === 95)) {
          return false;
        }
      }
      return true;
    }
  }

  let i = first === 43 || first === 45 ? 1 : 0;
  if (i >= len) {
    return false;
  }
  const start = i;
  let hasDot = false;
  let beforeDotCount = 0;
  let afterDotCount = 0;
  let firstBeforeDotIsDigit = false;
  while (i < len) {
    const c = val.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      if (hasDot) {
        afterDotCount += 1;
      } else {
        if (i === start) {
          firstBeforeDotIsDigit = true;
        }
        beforeDotCount += 1;
      }
      i += 1;
    } else if (c === 95) {
      if (hasDot) {
        afterDotCount += 1;
      } else {
        beforeDotCount += 1;
      }
      i += 1;
    } else if (c === 46 && !hasDot) {
      hasDot = true;
      i += 1;
    } else {
      break;
    }
  }

  if (!(hasDot ? beforeDotCount > 0 || afterDotCount > 0 : firstBeforeDotIsDigit)) {
    return false;
  }
  if (i === len) {
    return true;
  }
  const ce = val.charCodeAt(i);
  if (ce !== 101 && ce !== 69) {
    return false;
  }
  i += 1;
  if (i < len) {
    const cs = val.charCodeAt(i);
    if (cs === 43 || cs === 45) {
      i += 1;
    }
  }
  if (i >= len) {
    return false;
  }
  while (i < len) {
    const c = val.charCodeAt(i);
    if (c < 48 || c > 57) {
      return false;
    }
    i += 1;
  }
  return true;
}

function isSafeUnquotedString(val: string, maxLen: number): boolean {
  const len = val.length;
  if (len === 0 || len > maxLen) {
    return false;
  }
  const first = val.charCodeAt(0);
  if (!((first >= 97 && first <= 122) || (first >= 65 && first <= 90) || (first >= 48 && first <= 57))) {
    if (
      first <= 32 ||
      first === 45 || // -
      first === 63 || // ?
      first === 58 || // :
      first === 33 || // !
      first === 38 || // &
      first === 42 || // *
      first === 37 || // %
      first === 64 || // @
      first === 96 || // `
      first === 124 || // |
      first === 62 || // >
      first === 39 || // '
      first === 34 || // "
      first === 91 || // [
      first === 93 || // ]
      first === 123 || // {
      first === 125 || // }
      first === 44 || // ,
      first === 35 || // #
      first === 92 || // \
      (first >= 127 && (first <= 159 || (first >= 0xd800 && first <= 0xdfff)))
    ) {
      return false;
    }
  }
  if (val.charCodeAt(len - 1) <= 32) {
    return false;
  }
  if (len <= 5) {
    if (len === 1) {
      if (first === 126) {
        return false;
      }
    } else if (len === 4) {
      if (
        (first === 110 && val === 'null') ||
        (first === 116 && val === 'true') ||
        (first === 78 && (val === 'Null' || val === 'NULL')) ||
        (first === 84 && (val === 'True' || val === 'TRUE')) ||
        (first === 46 &&
          (val === '.nan' ||
            val === '.NaN' ||
            val === '.NAN' ||
            val === '.inf' ||
            val === '.Inf' ||
            val === '.INF'))
      ) {
        return false;
      }
    } else if (len === 5) {
      if (
        (first === 102 && val === 'false') ||
        (first === 70 && (val === 'False' || val === 'FALSE')) ||
        (first === 43 && (val === '+.inf' || val === '+.Inf' || val === '+.INF'))
      ) {
        return false;
      }
    }
  }
  if (first >= 48 && first <= 57) {
    if (len >= 5) {
      const c4 = val.charCodeAt(4);
      if (
        c4 !== 126 &&
        c4 !== 47 &&
        c4 !== 32 &&
        !(c4 === 45 && val.charCodeAt(3) !== 101 && val.charCodeAt(3) !== 69)
      ) {
        if (isNumericLike(val, len, first)) {
          return false;
        }
      }
    } else if (isNumericLike(val, len, first)) {
      return false;
    }
  } else if ((first === 43 || first === 46) && isNumericLike(val, len, first)) {
    return false;
  }
  if (len > 32) {
    return !UNSAFE_PLAIN_CHAR_RE.test(val);
  }
  for (let i = 1; i < len; i += 1) {
    const c = val.charCodeAt(i);
    if ((c - 94) >>> 0 <= 28) {
      continue;
    }
    if ((c - 36) >>> 0 <= 54 && c !== 58) {
      continue;
    }
    if (c === 32 || c === 33 || c === 124 || c === 126) {
      continue;
    }
    if (c > 159 && (c < 0xd800 || c > 0xdfff)) {
      continue;
    }
    return false;
  }
  return true;
}

const SAFE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MAX_FORMATTED_KEY_CACHE = 2048;
const formattedKeyCache = new Map<string, string>();

function formatYamlKey(key: string): string {
  const cached = formattedKeyCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const formatted = SAFE_KEY_RE.test(key) && !CORE_KEYWORDS.has(key) ? key : JSON.stringify(key);
  if (formattedKeyCache.size >= MAX_FORMATTED_KEY_CACHE) {
    formattedKeyCache.clear();
  }
  formattedKeyCache.set(key, formatted);
  return formatted;
}

function formatYamlScalar(val: string | number | boolean | null, maxPlainLen: number): string | null {
  if (val === null) {
    return 'null';
  }
  if (typeof val === 'boolean') {
    return val ? 'true' : 'false';
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || Object.is(val, -0)) {
      return null;
    }
    return String(val);
  }
  if (isSafeUnquotedString(val, maxPlainLen)) {
    return val;
  }
  return JSON.stringify(val);
}

function sortKeysSmall(keys: string[]): void {
  const n = keys.length;
  if (n <= 16) {
    for (let i = 1; i < n; i += 1) {
      const cur = keys[i];
      if (cur === undefined) {
        continue;
      }
      let j = i - 1;
      while (j >= 0) {
        const prev = keys[j];
        if (prev === undefined || fastLocaleCompare(prev, cur) <= 0) {
          break;
        }
        keys[j + 1] = prev;
        j -= 1;
      }
      keys[j + 1] = cur;
    }
    return;
  }
  keys.sort(fastLocaleCompare);
}

function getSortedDefinedKeys(obj: Record<string, unknown>, orderMeta?: PreferredOrderMeta): string[] {
  const ownKeys = Object.keys(obj);
  const ownCount = ownKeys.length;
  if (ownCount === 0) {
    return [];
  }
  if (ownCount === 1) {
    const only = ownKeys[0];
    return only !== undefined && obj[only] !== undefined ? [only] : [];
  }

  if (orderMeta) {
    const { order, rankMap } = orderMeta;
    const keys: string[] = [];
    for (const k of order) {
      if (Object.hasOwn(obj, k) && obj[k] !== undefined) {
        keys.push(k);
      }
    }
    if (keys.length < ownCount) {
      let extraKeys: string[] | undefined;
      for (const k of ownKeys) {
        if (obj[k] !== undefined && !rankMap.has(k)) {
          if (extraKeys === undefined) {
            extraKeys = [k];
          } else {
            extraKeys.push(k);
          }
        }
      }
      if (extraKeys !== undefined) {
        if (extraKeys.length > 1) {
          sortKeysSmall(extraKeys);
        }
        for (const extra of extraKeys) {
          keys.push(extra);
        }
      }
    }
    return keys;
  }

  const keys: string[] = [];
  for (const k of ownKeys) {
    if (obj[k] !== undefined) {
      keys.push(k);
    }
  }
  if (keys.length > 1) {
    sortKeysSmall(keys);
  }
  return keys;
}

function emitFieldValue(
  prefixScalar: string,
  prefixHeader: string,
  v: unknown,
  depth: number,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  if (typeof v === 'string') {
    const scalar = isSafeUnquotedString(v, maxPlainLen) ? v : JSON.stringify(v);
    writer.out += `${prefixScalar}${scalar}\n`;
    return true;
  }
  if (typeof v === 'boolean') {
    writer.out += `${prefixScalar}${v ? 'true' : 'false'}\n`;
    return true;
  }
  if (v === null) {
    writer.out += `${prefixScalar}null\n`;
    return true;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || Object.is(v, -0)) {
      return false;
    }
    writer.out += `${prefixScalar}${v}\n`;
    return true;
  }
  if (Array.isArray(v)) {
    const arrLen = v.length;
    if (arrLen === 0) {
      writer.out += `${prefixScalar}[]\n`;
      return true;
    }
    writer.out += prefixHeader;
    if (arrLen === 1) {
      const only = v[0];
      if (typeof only === 'object' && only !== null && !Array.isArray(only)) {
        const proto = Object.getPrototypeOf(only);
        if (proto === Object.prototype || proto === null) {
          return emitUnorderedMapping(
            only as Record<string, unknown>,
            depth + 2,
            getItemPrefix(depth + 1),
            maxPlainLen,
            writer
          );
        }
        return false;
      }
    }
    return emitSequenceLines(v, depth + 1, undefined, maxPlainLen, writer);
  }
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) {
      return emitNestedMappingField(
        prefixScalar,
        prefixHeader,
        v as Record<string, unknown>,
        depth + 1,
        maxPlainLen,
        writer
      );
    }
  }
  return false;
}

function emitKeyField(
  prefix: string,
  key: string,
  v: unknown,
  depth: number,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  const fk = formatYamlKey(key);
  if (typeof v === 'string') {
    const scalar = isSafeUnquotedString(v, maxPlainLen) ? v : JSON.stringify(v);
    writer.out += `${prefix}${fk}: ${scalar}\n`;
    return true;
  }
  if (typeof v === 'boolean') {
    writer.out += `${prefix}${fk}: ${v ? 'true' : 'false'}\n`;
    return true;
  }
  if (v === null) {
    writer.out += `${prefix}${fk}: null\n`;
    return true;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || Object.is(v, -0)) {
      return false;
    }
    writer.out += `${prefix}${fk}: ${v}\n`;
    return true;
  }
  if (Array.isArray(v)) {
    if (v.length === 0) {
      writer.out += `${prefix}${fk}: []\n`;
      return true;
    }
    writer.out += `${prefix}${fk}:\n`;
    return emitSequenceLines(v, depth + 1, undefined, maxPlainLen, writer);
  }
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) {
      return emitNestedMappingField(
        `${prefix}${fk}: `,
        `${prefix}${fk}:\n`,
        v as Record<string, unknown>,
        depth + 1,
        maxPlainLen,
        writer
      );
    }
  }
  return false;
}

function findSmallUnorderedShape(
  writer: YamlWriter,
  depth: number,
  firstLinePrefix: string | null,
  keyCount: 2 | 3,
  raw0: string,
  raw1: string,
  raw2: string
): SmallUnorderedShape | undefined {
  const s0 = writer.uShape0;
  if (
    s0 !== undefined &&
    s0.keyCount === keyCount &&
    s0.depth === depth &&
    s0.firstLinePrefix === firstLinePrefix &&
    s0.raw0 === raw0 &&
    s0.raw1 === raw1 &&
    s0.raw2 === raw2
  ) {
    return s0;
  }
  const s1 = writer.uShape1;
  if (
    s1 !== undefined &&
    s1.keyCount === keyCount &&
    s1.depth === depth &&
    s1.firstLinePrefix === firstLinePrefix &&
    s1.raw0 === raw0 &&
    s1.raw1 === raw1 &&
    s1.raw2 === raw2
  ) {
    return s1;
  }
  const s2 = writer.uShape2;
  if (
    s2 !== undefined &&
    s2.keyCount === keyCount &&
    s2.depth === depth &&
    s2.firstLinePrefix === firstLinePrefix &&
    s2.raw0 === raw0 &&
    s2.raw1 === raw1 &&
    s2.raw2 === raw2
  ) {
    return s2;
  }
  const s3 = writer.uShape3;
  if (
    s3 !== undefined &&
    s3.keyCount === keyCount &&
    s3.depth === depth &&
    s3.firstLinePrefix === firstLinePrefix &&
    s3.raw0 === raw0 &&
    s3.raw1 === raw1 &&
    s3.raw2 === raw2
  ) {
    return s3;
  }
  return undefined;
}

function storeSmallUnorderedShape(writer: YamlWriter, shape: SmallUnorderedShape): void {
  const slot = writer.uNextSlot & 3;
  writer.uNextSlot = slot + 1;
  if (slot === 0) {
    writer.uShape0 = shape;
  } else if (slot === 1) {
    writer.uShape1 = shape;
  } else if (slot === 2) {
    writer.uShape2 = shape;
  } else {
    writer.uShape3 = shape;
  }
}

function emitUnorderedMapping(
  obj: Record<string, unknown>,
  depth: number,
  firstLinePrefix: string | null,
  maxPlainLen: number,
  writer: YamlWriter,
  nestedHeader?: { readonly scalarPrefix: string; readonly headerPrefix: string }
): boolean {
  let k0: string | undefined;
  let k1: string | undefined;
  let k2: string | undefined;
  let k3: string | undefined;
  let rest: string[] | undefined;
  const checkOwn = writer.checkOwn;

  for (const k in obj) {
    const v = obj[k];
    if (v === undefined || (checkOwn && !Object.hasOwn(obj, k))) {
      continue;
    }
    if (k0 === undefined) {
      k0 = k;
    } else if (k1 === undefined) {
      k1 = k;
    } else if (k2 === undefined) {
      k2 = k;
    } else if (k3 === undefined) {
      k3 = k;
    } else if (rest === undefined) {
      rest = [k0, k1, k2, k3, k];
    } else {
      rest.push(k);
    }
  }

  if (k0 === undefined) {
    if (nestedHeader !== undefined) {
      writer.out += `${nestedHeader.scalarPrefix}{}\n`;
    } else {
      writer.out += `${firstLinePrefix !== null ? firstLinePrefix : getIndent(depth)}{}\n`;
    }
    return true;
  }

  if (nestedHeader !== undefined) {
    writer.out += nestedHeader.headerPrefix;
  }

  const baseIndent = getIndent(depth);
  const firstPrefix = firstLinePrefix !== null ? firstLinePrefix : baseIndent;

  if (k1 === undefined) {
    return emitKeyField(firstPrefix, k0, obj[k0], depth, maxPlainLen, writer);
  }

  if (k2 === undefined) {
    let shape = findSmallUnorderedShape(writer, depth, firstLinePrefix, 2, k0, k1, '');
    if (shape === undefined) {
      let s0 = k0;
      let s1 = k1;
      if (fastLocaleCompare(s0, s1) > 0) {
        s0 = k1;
        s1 = k0;
      }
      const fk0 = formatYamlKey(s0);
      const fk1 = formatYamlKey(s1);
      shape = {
        depth,
        firstLinePrefix,
        keyCount: 2,
        raw0: k0,
        raw1: k1,
        raw2: '',
        sorted0: s0,
        sorted1: s1,
        sorted2: '',
        sp0: `${firstPrefix}${fk0}: `,
        hp0: `${firstPrefix}${fk0}:\n`,
        sp1: `${baseIndent}${fk1}: `,
        hp1: `${baseIndent}${fk1}:\n`,
        sp2: '',
        hp2: '',
      };
      storeSmallUnorderedShape(writer, shape);
    }
    if (!emitFieldValue(shape.sp0, shape.hp0, obj[shape.sorted0], depth, maxPlainLen, writer)) {
      return false;
    }
    return emitFieldValue(shape.sp1, shape.hp1, obj[shape.sorted1], depth, maxPlainLen, writer);
  }

  if (k3 === undefined) {
    let shape = findSmallUnorderedShape(writer, depth, firstLinePrefix, 3, k0, k1, k2);
    if (shape === undefined) {
      let s0 = k0;
      let s1 = k1;
      let s2 = k2;
      if (fastLocaleCompare(s0, s1) > 0) {
        const tmp = s0;
        s0 = s1;
        s1 = tmp;
      }
      if (fastLocaleCompare(s1, s2) > 0) {
        const tmp = s1;
        s1 = s2;
        s2 = tmp;
        if (fastLocaleCompare(s0, s1) > 0) {
          const tmp2 = s0;
          s0 = s1;
          s1 = tmp2;
        }
      }
      const fk0 = formatYamlKey(s0);
      const fk1 = formatYamlKey(s1);
      const fk2 = formatYamlKey(s2);
      shape = {
        depth,
        firstLinePrefix,
        keyCount: 3,
        raw0: k0,
        raw1: k1,
        raw2: k2,
        sorted0: s0,
        sorted1: s1,
        sorted2: s2,
        sp0: `${firstPrefix}${fk0}: `,
        hp0: `${firstPrefix}${fk0}:\n`,
        sp1: `${baseIndent}${fk1}: `,
        hp1: `${baseIndent}${fk1}:\n`,
        sp2: `${baseIndent}${fk2}: `,
        hp2: `${baseIndent}${fk2}:\n`,
      };
      storeSmallUnorderedShape(writer, shape);
    }
    if (!emitFieldValue(shape.sp0, shape.hp0, obj[shape.sorted0], depth, maxPlainLen, writer)) {
      return false;
    }
    if (!emitFieldValue(shape.sp1, shape.hp1, obj[shape.sorted1], depth, maxPlainLen, writer)) {
      return false;
    }
    return emitFieldValue(shape.sp2, shape.hp2, obj[shape.sorted2], depth, maxPlainLen, writer);
  }

  if (rest === undefined) {
    if (fastLocaleCompare(k0, k1) > 0) {
      const tmp = k0;
      k0 = k1;
      k1 = tmp;
    }
    if (fastLocaleCompare(k2, k3) > 0) {
      const tmp = k2;
      k2 = k3;
      k3 = tmp;
    }
    if (fastLocaleCompare(k0, k2) > 0) {
      const tmp = k0;
      k0 = k2;
      k2 = tmp;
    }
    if (fastLocaleCompare(k1, k3) > 0) {
      const tmp = k1;
      k1 = k3;
      k3 = tmp;
    }
    if (fastLocaleCompare(k1, k2) > 0) {
      const tmp = k1;
      k1 = k2;
      k2 = tmp;
    }
    if (!emitKeyField(firstPrefix, k0, obj[k0], depth, maxPlainLen, writer)) {
      return false;
    }
    if (!emitKeyField(baseIndent, k1, obj[k1], depth, maxPlainLen, writer)) {
      return false;
    }
    if (!emitKeyField(baseIndent, k2, obj[k2], depth, maxPlainLen, writer)) {
      return false;
    }
    return emitKeyField(baseIndent, k3, obj[k3], depth, maxPlainLen, writer);
  }

  sortKeysSmall(rest);
  for (let i = 0; i < rest.length; i += 1) {
    const k = rest[i];
    if (k === undefined) {
      continue;
    }
    if (!emitKeyField(i === 0 ? firstPrefix : baseIndent, k, obj[k], depth, maxPlainLen, writer)) {
      return false;
    }
  }
  return true;
}

function emitNestedMappingField(
  scalarPrefix: string,
  headerPrefix: string,
  obj: Record<string, unknown>,
  depth: number,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  return emitUnorderedMapping(obj, depth, null, maxPlainLen, writer, { scalarPrefix, headerPrefix });
}

/**
 * Attempts to emit an ordered sequence item using a cached shape.
 * Returns `1` on match + emit success, `0` on shape mismatch, `-1` on non-canonical value fallback.
 */
function tryEmitOrderedShape(
  obj: Record<string, unknown>,
  shape: OrderedMappingShape,
  depth: number,
  maxPlainLen: number,
  writer: YamlWriter
): 1 | 0 | -1 {
  const { rawKeys, sortedKeys, scalarPrefixes, headerPrefixes, inOrder } = shape;
  const len = rawKeys.length;

  if (inOrder) {
    let pos = 0;
    const savedOut = writer.out;
    let chunk = '';
    for (const k in obj) {
      if (pos >= len || rawKeys[pos] !== k) {
        writer.out = savedOut;
        return 0;
      }
      const v = obj[k];
      if (v === undefined) {
        writer.out = savedOut;
        return 0;
      }
      const sp = scalarPrefixes[pos] ?? '';
      if (typeof v === 'string') {
        const scalar = isSafeUnquotedString(v, maxPlainLen) ? v : JSON.stringify(v);
        chunk += `${sp}${scalar}\n`;
      } else if (typeof v === 'boolean') {
        chunk += `${sp}${v ? 'true' : 'false'}\n`;
      } else if (v === null) {
        chunk += `${sp}null\n`;
      } else if (typeof v === 'number') {
        if (!Number.isFinite(v) || Object.is(v, -0)) {
          return -1;
        }
        chunk += `${sp}${v}\n`;
      } else {
        if (chunk.length > 0) {
          writer.out += chunk;
          chunk = '';
        }
        if (!emitFieldValue(sp, headerPrefixes[pos] ?? '', v, depth, maxPlainLen, writer)) {
          return -1;
        }
      }
      pos += 1;
    }
    if (pos !== len) {
      writer.out = savedOut;
      return 0;
    }
    if (chunk.length > 0) {
      writer.out += chunk;
    }
    return 1;
  }

  let pos = 0;
  for (const k in obj) {
    if (pos >= len || rawKeys[pos] !== k || obj[k] === undefined) {
      return 0;
    }
    pos += 1;
  }
  if (pos !== len) {
    return 0;
  }
  let chunk = '';
  for (let i = 0; i < len; i += 1) {
    const k = sortedKeys[i];
    if (k === undefined) {
      continue;
    }
    const v = obj[k];
    const sp = scalarPrefixes[i] ?? '';
    if (typeof v === 'string') {
      const scalar = isSafeUnquotedString(v, maxPlainLen) ? v : JSON.stringify(v);
      chunk += `${sp}${scalar}\n`;
    } else if (typeof v === 'boolean') {
      chunk += `${sp}${v ? 'true' : 'false'}\n`;
    } else if (v === null) {
      chunk += `${sp}null\n`;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v) || Object.is(v, -0)) {
        return -1;
      }
      chunk += `${sp}${v}\n`;
    } else {
      if (chunk.length > 0) {
        writer.out += chunk;
        chunk = '';
      }
      if (!emitFieldValue(sp, headerPrefixes[i] ?? '', v, depth, maxPlainLen, writer)) {
        return -1;
      }
    }
  }
  if (chunk.length > 0) {
    writer.out += chunk;
  }
  return 1;
}

function captureOrderedMappingShape(
  obj: Record<string, unknown>,
  depth: number,
  firstLinePrefix: string,
  orderMeta: PreferredOrderMeta
): OrderedMappingShape | undefined {
  const rawKeys: string[] = [];
  for (const k in obj) {
    if (obj[k] === undefined) {
      return undefined;
    }
    rawKeys.push(k);
  }
  if (rawKeys.length === 0) {
    return undefined;
  }
  const sortedKeys = getSortedDefinedKeys(obj, orderMeta);
  if (sortedKeys.length !== rawKeys.length) {
    return undefined;
  }
  let inOrder = true;
  const baseIndent = getIndent(depth);
  const scalarPrefixes: string[] = new Array(sortedKeys.length);
  const headerPrefixes: string[] = new Array(sortedKeys.length);
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const sk = sortedKeys[i] ?? '';
    if (rawKeys[i] !== sk) {
      inOrder = false;
    }
    const fk = formatYamlKey(sk);
    const p = i === 0 ? firstLinePrefix : baseIndent;
    scalarPrefixes[i] = `${p}${fk}: `;
    headerPrefixes[i] = `${p}${fk}:\n`;
  }
  return { rawKeys, sortedKeys, scalarPrefixes, headerPrefixes, inOrder };
}

function emitOrderedMappingFast(
  obj: Record<string, unknown>,
  depth: number,
  firstLinePrefix: string | null,
  orderMeta: PreferredOrderMeta,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  const { order, rankMap } = orderMeta;
  const orderLen = order.length;
  const checkOwn = writer.checkOwn;
  let mask = 0;
  let cursor = 0;
  let extra0: string | undefined;
  let extra1: string | undefined;
  let extraRest: string[] | undefined;

  for (const k in obj) {
    const v = obj[k];
    if (v === undefined || (checkOwn && !Object.hasOwn(obj, k))) {
      continue;
    }
    let rank: number | undefined;
    if (cursor < orderLen && order[cursor] === k) {
      rank = cursor;
      cursor += 1;
    } else {
      rank = rankMap.get(k);
      if (rank !== undefined) {
        cursor = rank + 1;
      }
    }
    if (rank !== undefined) {
      mask |= 1 << rank;
    } else if (extra0 === undefined) {
      extra0 = k;
    } else if (extra1 === undefined) {
      extra1 = k;
    } else if (extraRest === undefined) {
      extraRest = [extra0, extra1, k];
    } else {
      extraRest.push(k);
    }
  }

  if (mask === 0 && extra0 === undefined) {
    writer.out += `${firstLinePrefix !== null ? firstLinePrefix : getIndent(depth)}{}\n`;
    return true;
  }

  const baseIndent = getIndent(depth);
  const useD1 = depth === 1 && firstLinePrefix === '- ';
  const useD0 = depth === 0 && firstLinePrefix === null;
  let isFirst = true;

  if (useD1) {
    const { d1FirstScalar, d1FirstHeader, d1ContScalar, d1ContHeader } = orderMeta;
    while (mask !== 0) {
      const bit = mask & -mask;
      const idx = 31 - Math.clz32(bit);
      mask ^= bit;
      const key = order[idx];
      if (key === undefined) {
        continue;
      }
      const scalarPrefix = isFirst ? (d1FirstScalar[idx] ?? '') : (d1ContScalar[idx] ?? '');
      const headerPrefix = isFirst ? (d1FirstHeader[idx] ?? '') : (d1ContHeader[idx] ?? '');
      isFirst = false;
      if (!emitFieldValue(scalarPrefix, headerPrefix, obj[key], depth, maxPlainLen, writer)) {
        return false;
      }
    }
  } else if (useD0) {
    const { d0Scalar, d0Header } = orderMeta;
    while (mask !== 0) {
      const bit = mask & -mask;
      const idx = 31 - Math.clz32(bit);
      mask ^= bit;
      const key = order[idx];
      if (key === undefined) {
        continue;
      }
      isFirst = false;
      if (!emitFieldValue(d0Scalar[idx] ?? '', d0Header[idx] ?? '', obj[key], depth, maxPlainLen, writer)) {
        return false;
      }
    }
  } else {
    const { formattedKeys } = orderMeta;
    while (mask !== 0) {
      const bit = mask & -mask;
      const idx = 31 - Math.clz32(bit);
      mask ^= bit;
      const key = order[idx];
      if (key === undefined) {
        continue;
      }
      const fk = formattedKeys[idx] ?? formatYamlKey(key);
      const prefix = isFirst && firstLinePrefix !== null ? firstLinePrefix : baseIndent;
      isFirst = false;
      if (!emitFieldValue(`${prefix}${fk}: `, `${prefix}${fk}:\n`, obj[key], depth, maxPlainLen, writer)) {
        return false;
      }
    }
  }

  if (extra0 !== undefined) {
    if (extra1 === undefined) {
      const prefix = isFirst && firstLinePrefix !== null ? firstLinePrefix : baseIndent;
      return emitKeyField(prefix, extra0, obj[extra0], depth, maxPlainLen, writer);
    }
    if (extraRest === undefined) {
      if (fastLocaleCompare(extra0, extra1) > 0) {
        const tmp = extra0;
        extra0 = extra1;
        extra1 = tmp;
      }
      const prefix0 = isFirst && firstLinePrefix !== null ? firstLinePrefix : baseIndent;
      if (!emitKeyField(prefix0, extra0, obj[extra0], depth, maxPlainLen, writer)) {
        return false;
      }
      return emitKeyField(baseIndent, extra1, obj[extra1], depth, maxPlainLen, writer);
    }
    sortKeysSmall(extraRest);
    for (let i = 0; i < extraRest.length; i += 1) {
      const k = extraRest[i];
      if (k === undefined) {
        continue;
      }
      const prefix = isFirst && firstLinePrefix !== null ? firstLinePrefix : baseIndent;
      isFirst = false;
      if (!emitKeyField(prefix, k, obj[k], depth, maxPlainLen, writer)) {
        return false;
      }
    }
  }
  return true;
}

function emitMappingLines(
  obj: Record<string, unknown>,
  depth: number,
  firstLinePrefix: string | null,
  orderMeta: PreferredOrderMeta | undefined,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  if (orderMeta === undefined) {
    return emitUnorderedMapping(obj, depth, firstLinePrefix, maxPlainLen, writer);
  }
  if (orderMeta.order.length <= 30) {
    return emitOrderedMappingFast(obj, depth, firstLinePrefix, orderMeta, maxPlainLen, writer);
  }
  const keys = getSortedDefinedKeys(obj, orderMeta);
  if (keys.length === 0) {
    writer.out += `${firstLinePrefix !== null ? firstLinePrefix : getIndent(depth)}{}\n`;
    return true;
  }
  const baseIndent = getIndent(depth);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === undefined) {
      continue;
    }
    const prefix = i === 0 && firstLinePrefix !== null ? firstLinePrefix : baseIndent;
    if (!emitKeyField(prefix, k, obj[k], depth, maxPlainLen, writer)) {
      return false;
    }
  }
  return true;
}

function emitSequenceLines(
  arr: readonly unknown[],
  depth: number,
  itemOrderMeta: PreferredOrderMeta | undefined,
  maxPlainLen: number,
  writer: YamlWriter
): boolean {
  const len = arr.length;
  if (len === 0) {
    writer.out += `${getIndent(depth)}[]\n`;
    return true;
  }
  const indent = getIndent(depth);
  const itemPrefix = getItemPrefix(depth);
  const useOrderedShapeCache = itemOrderMeta !== undefined && !writer.checkOwn && len >= 2;
  let shape0: OrderedMappingShape | undefined;
  let shape1: OrderedMappingShape | undefined;

  for (let i = 0; i < len; i += 1) {
    const item = arr[i];
    if (typeof item === 'string') {
      const scalar = isSafeUnquotedString(item, maxPlainLen) ? item : JSON.stringify(item);
      writer.out += `${itemPrefix}${scalar}\n`;
    } else if (item === null) {
      writer.out += `${itemPrefix}null\n`;
    } else if (typeof item === 'boolean') {
      writer.out += `${itemPrefix}${item ? 'true' : 'false'}\n`;
    } else if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) {
        return false;
      }
      writer.out += `${itemPrefix}${item}\n`;
    } else if (Array.isArray(item)) {
      if (item.length === 0) {
        writer.out += `${itemPrefix}[]\n`;
      } else {
        writer.out += `${indent}-\n`;
        if (!emitSequenceLines(item, depth + 1, undefined, maxPlainLen, writer)) {
          return false;
        }
      }
    } else if (typeof item === 'object') {
      const proto = Object.getPrototypeOf(item);
      if (proto === Object.prototype || proto === null) {
        const record = item as Record<string, unknown>;
        if (useOrderedShapeCache && itemOrderMeta !== undefined) {
          if (shape0 !== undefined) {
            const r0 = tryEmitOrderedShape(record, shape0, depth + 1, maxPlainLen, writer);
            if (r0 === 1) {
              continue;
            }
            if (r0 === -1) {
              return false;
            }
          }
          if (shape1 !== undefined) {
            const r1 = tryEmitOrderedShape(record, shape1, depth + 1, maxPlainLen, writer);
            if (r1 === 1) {
              continue;
            }
            if (r1 === -1) {
              return false;
            }
          }
          if (shape0 === undefined) {
            shape0 = captureOrderedMappingShape(record, depth + 1, itemPrefix, itemOrderMeta);
            if (shape0 !== undefined) {
              const r0 = tryEmitOrderedShape(record, shape0, depth + 1, maxPlainLen, writer);
              if (r0 === 1) {
                continue;
              }
              if (r0 === -1) {
                return false;
              }
            }
          } else if (shape1 === undefined) {
            shape1 = captureOrderedMappingShape(record, depth + 1, itemPrefix, itemOrderMeta);
            if (shape1 !== undefined) {
              const r1 = tryEmitOrderedShape(record, shape1, depth + 1, maxPlainLen, writer);
              if (r1 === 1) {
                continue;
              }
              if (r1 === -1) {
                return false;
              }
            }
          }
          if (!emitMappingLines(record, depth + 1, itemPrefix, itemOrderMeta, maxPlainLen, writer)) {
            return false;
          }
        } else {
          if (!emitMappingLines(record, depth + 1, itemPrefix, itemOrderMeta, maxPlainLen, writer)) {
            return false;
          }
        }
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function canonicalizeFallback(value: unknown, orderMeta?: PreferredOrderMeta): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeFallback(item));
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const keys = getSortedDefinedKeys(value, orderMeta);
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    out[k] = canonicalizeFallback(value[k]);
  }
  return out;
}

const CANONICAL_EVENT_BASE_KEYS = new Set([
  'id',
  'title',
  'scope',
  'event_kind',
  'category',
  'edtf_date',
  'place_id',
  'summary',
  'participants',
  'sources',
  'has_primary_source',
]);

function isSafeEventScope(v: string): boolean {
  return (
    v === 'personal' || v === 'family' || v === 'local' || v === 'state' || v === 'national' || v === 'global'
  );
}

function isSafeEventKind(v: string): boolean {
  return v === 'point_event' || v === 'residence_anchor' || v === 'context_span';
}

function isSafeCommonCategory(v: string): boolean {
  return (
    v === 'birth' ||
    v === 'census' ||
    v === 'residence' ||
    v === 'milestone' ||
    v === 'death' ||
    v === 'marriage' ||
    v === 'life_milestone'
  );
}

function isSafeCommonRole(v: string): boolean {
  return v === 'principal' || v === 'head' || v === 'resident' || v === 'attendee' || v === 'spouse';
}

function isSafeConfidence(v: string): boolean {
  return v === 'high' || v === 'medium' || v === 'low';
}

function formatFastString(v: string, maxPlainLen: number): string {
  return isSafeUnquotedString(v, maxPlainLen) ? v : JSON.stringify(v);
}

function formatSingleParticipantBlock(p: unknown, maxPlainLen: number): string | null {
  if (typeof p !== 'object' || p === null || Array.isArray(p)) {
    return null;
  }
  const proto = Object.getPrototypeOf(p);
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  const rec = p as Record<string, unknown>;
  let count = 0;
  for (const k in rec) {
    if (rec[k] === undefined) {
      continue;
    }
    if (k !== 'person_id' && k !== 'role') {
      return null;
    }
    count += 1;
  }
  if (count !== 2) {
    return null;
  }
  const pid = rec['person_id'];
  const role = rec['role'];
  if (typeof pid !== 'string' || typeof role !== 'string') {
    return null;
  }
  const sPid = formatFastString(pid, maxPlainLen);
  const sRole = isSafeCommonRole(role) ? role : formatFastString(role, maxPlainLen);
  return `  participants:\n    - person_id: ${sPid}\n      role: ${sRole}\n`;
}

function formatSingleSourceBlock(s: unknown, maxPlainLen: number): string | null {
  if (typeof s !== 'object' || s === null || Array.isArray(s)) {
    return null;
  }
  const proto = Object.getPrototypeOf(s);
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  const rec = s as Record<string, unknown>;
  let count = 0;
  let hasCitation = false;
  for (const k in rec) {
    if (rec[k] === undefined) {
      continue;
    }
    if (k === 'source_id' || k === 'confidence') {
      count += 1;
    } else if (k === 'citation_detail') {
      hasCitation = true;
      count += 1;
    } else {
      return null;
    }
  }
  const sid = rec['source_id'];
  const conf = rec['confidence'];
  if (typeof sid !== 'string' || typeof conf !== 'string') {
    return null;
  }
  if (hasCitation) {
    if (count !== 3) {
      return null;
    }
    const cd = rec['citation_detail'];
    let sCd: string;
    if (cd === null) {
      sCd = 'null';
    } else if (typeof cd === 'string') {
      sCd = formatFastString(cd, maxPlainLen);
    } else {
      return null;
    }
    const sConf = isSafeConfidence(conf) ? conf : formatFastString(conf, maxPlainLen);
    const sSid = formatFastString(sid, maxPlainLen);
    return `  sources:\n    - citation_detail: ${sCd}\n      confidence: ${sConf}\n      source_id: ${sSid}\n`;
  }
  if (count !== 2) {
    return null;
  }
  const sConf = isSafeConfidence(conf) ? conf : formatFastString(conf, maxPlainLen);
  const sSid = formatFastString(sid, maxPlainLen);
  return `  sources:\n    - confidence: ${sConf}\n      source_id: ${sSid}\n`;
}

/**
 * Fail-closed fast canonical YAML emitter for `RawEvent[]` in `EVENT_KEY_ORDER`.
 * Guarantees 100% byte-for-byte parity with `emitCanonicalYaml(events, { preferredKeyOrder })`
 * by delegating any event with extra/non-standard keys or multi-item blocks to `emitMappingLines`.
 */
export function emitCanonicalEventsYamlFast(
  events: readonly unknown[],
  preferredKeyOrder: readonly string[],
  lineWidth = 110
): string {
  const len = events.length;
  if (len === 0) {
    return '[]\n';
  }
  const maxPlainLen = Math.max(40, lineWidth - 16);
  const orderMeta = getPreferredOrderMeta(preferredKeyOrder);
  const checkOwn = hasEnumerableObjectPrototypeKeys();
  if (checkOwn || orderMeta === undefined) {
    return emitCanonicalYaml(events, { preferredKeyOrder, lineWidth });
  }

  const writer: YamlWriter = {
    out: '',
    checkOwn: false,
    uShape0: undefined,
    uShape1: undefined,
    uShape2: undefined,
    uShape3: undefined,
    uNextSlot: 0,
  };

  let fastKeyList: string[] | undefined;
  let fastKeyCount = 0;

  for (let i = 0; i < len; i += 1) {
    const item = events[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return emitCanonicalYaml(events, { preferredKeyOrder, lineWidth });
    }
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) {
      return emitCanonicalYaml(events, { preferredKeyOrder, lineWidth });
    }
    const rec = item as Record<string, unknown>;

    // Verify every enumerable defined key belongs strictly to CANONICAL_EVENT_BASE_KEYS.
    let keyMatch = true;
    if (fastKeyList !== undefined) {
      let pos = 0;
      for (const k in rec) {
        if (pos >= fastKeyCount || fastKeyList[pos] !== k || rec[k] === undefined) {
          keyMatch = false;
          break;
        }
        pos += 1;
      }
      if (pos !== fastKeyCount) {
        keyMatch = false;
      }
    } else {
      const captured: string[] = [];
      for (const k in rec) {
        if (rec[k] === undefined) {
          keyMatch = false;
          break;
        }
        if (!CANONICAL_EVENT_BASE_KEYS.has(k)) {
          keyMatch = false;
          break;
        }
        captured.push(k);
      }
      if (keyMatch && captured.length >= 9) {
        fastKeyList = captured;
        fastKeyCount = captured.length;
      } else {
        keyMatch = false;
      }
    }

    if (keyMatch) {
      const id = rec['id'];
      const title = rec['title'];
      const scope = rec['scope'];
      const eventKind = rec['event_kind'];
      const category = rec['category'];
      const edtfDate = rec['edtf_date'];
      const placeId = rec['place_id'];
      const summary = rec['summary'];
      const participants = rec['participants'];
      const sources = rec['sources'];
      const hasPrimary = rec['has_primary_source'];

      if (
        typeof id === 'string' &&
        typeof title === 'string' &&
        typeof scope === 'string' &&
        typeof eventKind === 'string' &&
        typeof edtfDate === 'string' &&
        (placeId === null || typeof placeId === 'string') &&
        typeof summary === 'string' &&
        Array.isArray(participants) &&
        Array.isArray(sources) &&
        (category === undefined || category === null || typeof category === 'string') &&
        (hasPrimary === undefined || typeof hasPrimary === 'boolean')
      ) {
        let pBlock: string | null = null;
        if (participants.length === 0) {
          pBlock = '  participants: []\n';
        } else if (participants.length === 1) {
          pBlock = formatSingleParticipantBlock(participants[0], maxPlainLen);
        }

        let sBlock: string | null = null;
        if (pBlock !== null) {
          if (sources.length === 0) {
            sBlock = '  sources: []\n';
          } else if (sources.length === 1) {
            sBlock = formatSingleSourceBlock(sources[0], maxPlainLen);
          }
        }

        if (pBlock !== null && sBlock !== null) {
          const sId = formatFastString(id, maxPlainLen);
          const sTitle = formatFastString(title, maxPlainLen);
          const sScope = isSafeEventScope(scope) ? scope : formatFastString(scope, maxPlainLen);
          const sKind = isSafeEventKind(eventKind) ? eventKind : formatFastString(eventKind, maxPlainLen);
          const sCatLine =
            category === undefined
              ? ''
              : category === null
                ? '  category: null\n'
                : `  category: ${isSafeCommonCategory(category) ? category : formatFastString(category, maxPlainLen)}\n`;
          const sDate = formatFastString(edtfDate, maxPlainLen);
          const sPlace = placeId === null ? 'null' : formatFastString(placeId, maxPlainLen);
          const sSummary = formatFastString(summary, maxPlainLen);
          const sPrimaryLine =
            hasPrimary === undefined
              ? ''
              : hasPrimary
                ? '  has_primary_source: true\n'
                : '  has_primary_source: false\n';

          writer.out += `- id: ${sId}\n  title: ${sTitle}\n  scope: ${sScope}\n  event_kind: ${sKind}\n${sCatLine}  edtf_date: ${sDate}\n  place_id: ${sPlace}\n  summary: ${sSummary}\n${pBlock}${sBlock}${sPrimaryLine}`;
          continue;
        }
      }
    }

    if (!emitMappingLines(rec, 1, '- ', orderMeta, maxPlainLen, writer)) {
      return emitCanonicalYaml(events, { preferredKeyOrder, lineWidth });
    }
  }

  return writer.out;
}

export function emitCanonicalYaml(
  value: unknown,
  options?: { preferredKeyOrder?: readonly string[] | undefined; lineWidth?: number | undefined }
): string {
  const lineWidth = options?.lineWidth ?? 110;
  const maxPlainLen = Math.max(40, lineWidth - 16);
  const orderMeta = getPreferredOrderMeta(options?.preferredKeyOrder);
  const writer: YamlWriter = {
    out: '',
    checkOwn: hasEnumerableObjectPrototypeKeys(),
    uShape0: undefined,
    uShape1: undefined,
    uShape2: undefined,
    uShape3: undefined,
    uNextSlot: 0,
  };

  if (Array.isArray(value)) {
    if (emitSequenceLines(value, 0, orderMeta, maxPlainLen, writer)) {
      return writer.out;
    }
  } else if (isPlainObject(value)) {
    if (emitMappingLines(value, 0, null, orderMeta, maxPlainLen, writer)) {
      return writer.out;
    }
  } else if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    const scalar = formatYamlScalar(value, maxPlainLen);
    if (scalar !== null) {
      return `${scalar}\n`;
    }
  }

  const canonical = Array.isArray(value)
    ? value.map((item) => canonicalizeFallback(item, orderMeta))
    : canonicalizeFallback(value, orderMeta);
  return dumpYamlRaw(canonical, {
    schema: CORE_SCHEMA,
    lineWidth,
    noRefs: true,
    quoteStyle: 'double',
    skipInvalid: true,
  });
}
