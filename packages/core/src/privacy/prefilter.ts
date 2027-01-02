export interface WordTokenPrefilter {
  readonly minLen: number;
  readonly caseInsensitive: boolean;
  readonly hasNonAsciiNames: boolean;
  readonly hasSingleWords: boolean;
  readonly hasBigrams: boolean;
  readonly singleTable: Uint32Array;
  readonly singleMask: number;
  readonly bigramTable: Uint32Array;
  readonly bigramMask: number;
  readonly singleCandidates: ReadonlyMap<number, readonly AsciiNameCandidate[]>;
  readonly bigramCandidates: ReadonlyMap<number, readonly AsciiNameCandidate[]>;
}

interface AsciiNameCandidate {
  readonly name: string;
  readonly anchorOffset: number;
  readonly len: number;
}

const prefilters = new WeakMap<RegExp, WordTokenPrefilter>();
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_CANDIDATE_MAP: ReadonlyMap<number, readonly AsciiNameCandidate[]> = new Map();

// ASCII lookup tables: 0 = non-word, >0 = char code (exact or ASCII-lowercased)
const ASCII_WORD_EXACT = new Uint8Array(128);
const ASCII_WORD_LOWER = new Uint8Array(128);
for (let c = 48; c <= 57; c += 1) {
  ASCII_WORD_EXACT[c] = c;
  ASCII_WORD_LOWER[c] = c;
}
for (let c = 65; c <= 90; c += 1) {
  ASCII_WORD_EXACT[c] = c;
  ASCII_WORD_LOWER[c] = c | 32;
}
for (let c = 97; c <= 122; c += 1) {
  ASCII_WORD_EXACT[c] = c;
  ASCII_WORD_LOWER[c] = c;
}
ASCII_WORD_EXACT[95] = 95;
ASCII_WORD_LOWER[95] = 95;

interface TrieNode {
  end: boolean;
  readonly children: Map<string, TrieNode>;
}

function mixBigramHash(h1: number, h2: number): number {
  let x = (Math.imul(h1 ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(h2 ^ 0xc2b2ae35, 0x27d4eb2d)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x === 0 ? 1 : x;
}

function buildUint32HashSet(values: readonly number[]): { table: Uint32Array; mask: number } {
  if (values.length === 0) {
    return { table: EMPTY_U32, mask: 0 };
  }
  let size = 64;
  const target = values.length * 4;
  while (size < target) {
    size <<= 1;
  }
  const mask = size - 1;
  const table = new Uint32Array(size);
  for (let i = 0; i < values.length; i += 1) {
    const raw = values[i] ?? 0;
    const v = raw === 0 ? 1 : raw >>> 0;
    let slot = v & mask;
    for (;;) {
      const cur = table[slot] ?? 0;
      if (cur === 0 || cur === v) {
        table[slot] = v;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return { table, mask };
}

function hasUint32Hash(table: Uint32Array, mask: number, value: number): boolean {
  let slot = value & mask;
  for (;;) {
    const cur = table[slot] ?? 0;
    if (cur === value) {
      return true;
    }
    if (cur === 0) {
      return false;
    }
    slot = (slot + 1) & mask;
  }
}

interface ExtractedAsciiWords {
  readonly hashes: number[];
  readonly starts: number[];
  readonly hasNonAscii: boolean;
  readonly hasIrreducibleNonAscii: boolean;
}

function extractAsciiWordHashes(
  s: string,
  wordTable: Uint8Array,
  caseInsensitive: boolean
): ExtractedAsciiWords {
  const hashes: number[] = [];
  const starts: number[] = [];
  const len = s.length;
  let i = 0;
  let hasNonAscii = false;
  let hasIrreducibleNonAscii = false;

  while (i < len) {
    const c = s.charCodeAt(i);
    let wc = 0;
    if (c < 128) {
      wc = wordTable[c] ?? 0;
    } else if (caseInsensitive && c === 0x017f) {
      hasNonAscii = true;
      wc = 115; // 's'
    } else if (caseInsensitive && c === 0x212a) {
      hasNonAscii = true;
      wc = 107; // 'k'
    } else {
      hasNonAscii = true;
      hasIrreducibleNonAscii = true;
      i += 1;
      continue;
    }
    if (wc === 0) {
      i += 1;
      continue;
    }
    const wordStart = i;
    let h = Math.imul(0x811c9dc5 ^ wc, 16777619) >>> 0;
    i += 1;
    while (i < len) {
      const c2 = s.charCodeAt(i);
      let wc2 = 0;
      if (c2 < 128) {
        wc2 = wordTable[c2] ?? 0;
      } else if (caseInsensitive && c2 === 0x017f) {
        hasNonAscii = true;
        wc2 = 115;
      } else if (caseInsensitive && c2 === 0x212a) {
        hasNonAscii = true;
        wc2 = 107;
      } else {
        break;
      }
      if (wc2 === 0) {
        break;
      }
      h = Math.imul(h ^ wc2, 16777619) >>> 0;
      i += 1;
    }
    hashes.push(h === 0 ? 1 : h);
    starts.push(wordStart);
  }

  return { hashes, starts, hasNonAscii, hasIrreducibleNonAscii };
}

function escapeTrieAtom(cp: string): string {
  return cp.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTrieCodePoint(cp: string, caseInsensitive: boolean): string {
  if (!caseInsensitive) {
    return cp;
  }
  const lower = cp.toLowerCase();
  if (lower.length === 1 && lower === cp.toUpperCase().toLowerCase()) {
    return lower;
  }
  return cp;
}

function emitEscapedTrieBody(node: TrieNode): string {
  const parts: string[] = [];
  for (const [atom, child] of node.children) {
    parts.push(atom + emitEscapedTrieBody(child));
  }
  if (parts.length === 0) {
    return '';
  }
  if (parts.length === 1) {
    const only = parts[0] ?? '';
    return node.end ? `(?:${only})?` : only;
  }
  const joined = parts.join('|');
  return node.end ? `(?:${joined})?` : `(?:${joined})`;
}

/**
 * Factors a list of literal strings into a compact prefix-trie alternation body.
 */
export function buildPrefixTrieRegexBody(names: readonly string[], caseInsensitive: boolean): string {
  if (names.length === 0) {
    return '';
  }
  const sorted = [...new Set(names)].toSorted((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  if (sorted.length === 1) {
    return escapeTrieAtom(sorted[0] ?? '');
  }
  const root: TrieNode = { end: false, children: new Map() };
  for (let i = 0; i < sorted.length; i += 1) {
    const name = sorted[i];
    if (!name) {
      continue;
    }
    let node = root;
    for (const cp of name) {
      const atom = escapeTrieAtom(normalizeTrieCodePoint(cp, caseInsensitive));
      let next = node.children.get(atom);
      if (!next) {
        next = { end: false, children: new Map() };
        node.children.set(atom, next);
      }
      node = next;
    }
    node.end = true;
  }
  const topParts: string[] = [];
  for (const [atom, child] of root.children) {
    topParts.push(atom + emitEscapedTrieBody(child));
  }
  return topParts.join('|');
}

/**
 * Builds a zero-false-negative, zero-allocation char-code word-token bigram + single-word
 * prefilter and exact pure-ASCII matcher for word-bounded alternation RegExps.
 */
export function buildPatternPrefilter(
  names: readonly string[],
  caseInsensitive: boolean
): WordTokenPrefilter | null {
  if (names.length === 0) {
    return null;
  }

  const wordTable = caseInsensitive ? ASCII_WORD_LOWER : ASCII_WORD_EXACT;
  let minLen = Infinity;
  let hasNonAsciiNames = false;
  const extracted: Array<{ readonly name: string; readonly hashes: number[]; readonly starts: number[] }> =
    [];
  const wordFreq = new Map<number, number>();

  for (let nIdx = 0; nIdx < names.length; nIdx += 1) {
    const s = names[nIdx];
    if (!s || s.length < 2) {
      return null;
    }
    if (s.length < minLen) {
      minLen = s.length;
    }
    const info = extractAsciiWordHashes(s, wordTable, caseInsensitive);
    if (info.hasIrreducibleNonAscii) {
      hasNonAsciiNames = true;
      continue;
    }
    if (info.hashes.length === 0) {
      return null;
    }
    if (info.hasNonAscii) {
      // Name contains U+017F/U+212A under /iu — mark non-ASCII so exact ASCII matcher skips it if needed
      hasNonAsciiNames = true;
    }
    const canonicalName = caseInsensitive ? s.toLowerCase() : s;
    extracted.push({ name: canonicalName, hashes: info.hashes, starts: info.starts });
    for (let j = 0; j < info.hashes.length; j += 1) {
      const wh = info.hashes[j] ?? 0;
      wordFreq.set(wh, (wordFreq.get(wh) ?? 0) + 1);
    }
  }

  if (extracted.length === 0 && !hasNonAsciiNames) {
    return null;
  }

  const singleValues: number[] = [];
  const bigramValues: number[] = [];
  const singleMap = new Map<number, AsciiNameCandidate[]>();
  const bigramMap = new Map<number, AsciiNameCandidate[]>();

  for (let i = 0; i < extracted.length; i += 1) {
    const item = extracted[i];
    if (!item || item.hashes.length === 0) {
      continue;
    }
    const words = item.hashes;
    const starts = item.starts;
    if (words.length === 1) {
      const wh = words[0] ?? 1;
      singleValues.push(wh);
      let list = singleMap.get(wh);
      if (!list) {
        list = [];
        singleMap.set(wh, list);
      }
      list.push({ name: item.name, anchorOffset: starts[0] ?? 0, len: item.name.length });
      continue;
    }
    // Choose the consecutive pair with the lowest combined frequency (preferring later/surname pairs on ties).
    let bestScore = Infinity;
    let bestIdx = words.length - 2;
    for (let j = words.length - 2; j >= 0; j -= 1) {
      const a = words[j] ?? 1;
      const b = words[j + 1] ?? 1;
      const score = (wordFreq.get(a) ?? 1) + (wordFreq.get(b) ?? 1);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = j;
      }
    }
    const bh = mixBigramHash(words[bestIdx] ?? 1, words[bestIdx + 1] ?? 1);
    bigramValues.push(bh);
    let list = bigramMap.get(bh);
    if (!list) {
      list = [];
      bigramMap.set(bh, list);
    }
    list.push({ name: item.name, anchorOffset: starts[bestIdx] ?? 0, len: item.name.length });
  }

  const singleSet = buildUint32HashSet(singleValues);
  const bigramSet = buildUint32HashSet(bigramValues);

  return {
    minLen,
    caseInsensitive,
    hasNonAsciiNames,
    hasSingleWords: singleValues.length > 0,
    hasBigrams: bigramValues.length > 0,
    singleTable: singleSet.table,
    singleMask: singleSet.mask,
    bigramTable: bigramSet.table,
    bigramMask: bigramSet.mask,
    singleCandidates: singleMap.size > 0 ? singleMap : EMPTY_CANDIDATE_MAP,
    bigramCandidates: bigramMap.size > 0 ? bigramMap : EMPTY_CANDIDATE_MAP,
  };
}

export function registerPatternPrefilter(
  pattern: RegExp,
  names: readonly string[],
  caseInsensitive: boolean
): void {
  const pf = buildPatternPrefilter(names, caseInsensitive);
  if (pf) {
    prefilters.set(pattern, pf);
  }
}

export function mayMatchPrefilter(pf: WordTokenPrefilter | null, text: string): boolean {
  if (!pf) {
    return true;
  }
  const len = text.length;
  if (len < pf.minLen) {
    return false;
  }

  const wordTable = pf.caseInsensitive ? ASCII_WORD_LOWER : ASCII_WORD_EXACT;
  const hasNonAsciiNames = pf.hasNonAsciiNames;
  const checkFoldChars = pf.caseInsensitive;
  const hasSingleWords = pf.hasSingleWords;
  const hasBigrams = pf.hasBigrams;
  const singleTable = pf.singleTable;
  const singleMask = pf.singleMask;
  const bigramTable = pf.bigramTable;
  const bigramMask = pf.bigramMask;

  let prevHash = 0;
  let i = 0;

  while (i < len) {
    const c = text.charCodeAt(i);
    if (c >= 128) {
      if (hasNonAsciiNames || (checkFoldChars && (c === 0x017f || c === 0x212a))) {
        return true;
      }
      i += 1;
      continue;
    }
    const wc = wordTable[c] ?? 0;
    if (wc === 0) {
      i += 1;
      continue;
    }
    let h = Math.imul(0x811c9dc5 ^ wc, 16777619) >>> 0;
    i += 1;
    while (i < len) {
      const c2 = text.charCodeAt(i);
      if (c2 >= 128) {
        if (hasNonAsciiNames || (checkFoldChars && (c2 === 0x017f || c2 === 0x212a))) {
          return true;
        }
        break;
      }
      const wc2 = wordTable[c2] ?? 0;
      if (wc2 === 0) {
        break;
      }
      h = Math.imul(h ^ wc2, 16777619) >>> 0;
      i += 1;
    }
    const wh = h === 0 ? 1 : h;
    if (hasSingleWords && hasUint32Hash(singleTable, singleMask, wh)) {
      return true;
    }
    if (prevHash !== 0 && hasBigrams && hasUint32Hash(bigramTable, bigramMask, mixBigramHash(prevHash, wh))) {
      return true;
    }
    prevHash = wh;
  }

  return false;
}

/**
 * Returns `false` only when `text` is guaranteed NOT to match `pattern`.
 */
export function mayMatchPattern(pattern: RegExp, text: string): boolean {
  const pf = prefilters.get(pattern);
  if (!pf) {
    return true;
  }
  return mayMatchPrefilter(pf, text);
}

function matchesAsciiCandidateAt(
  text: string,
  matchStart: number,
  cand: AsciiNameCandidate,
  caseInsensitive: boolean,
  wordTable: Uint8Array
): boolean {
  const matchEnd = matchStart + cand.len;
  if (matchStart < 0 || matchEnd > text.length) {
    return false;
  }
  if (matchStart > 0 && (wordTable[text.charCodeAt(matchStart - 1)] ?? 0) !== 0) {
    return false;
  }
  if (matchEnd < text.length && (wordTable[text.charCodeAt(matchEnd)] ?? 0) !== 0) {
    return false;
  }
  if (!caseInsensitive) {
    return text.startsWith(cand.name, matchStart);
  }
  const lowerName = cand.name;
  for (let k = 0; k < cand.len; k += 1) {
    const tc = text.charCodeAt(matchStart + k);
    const tl = tc >= 65 && tc <= 90 ? tc | 32 : tc;
    if (tl !== lowerName.charCodeAt(k)) {
      return false;
    }
  }
  return true;
}

export function registerPrefilterObject(pattern: RegExp, pf: WordTokenPrefilter): void {
  prefilters.set(pattern, pf);
}

/**
 * Finds all non-overlapping leftmost-longest exact matches of `pf` in pure-ASCII `text`
 * using the O(1) bigram/single-word index without invoking V8 Irregexp.
 * Returns `null` if `text` contains any non-ASCII character or `pf` is null.
 */
function findExactAsciiMatchSpansForPrefilter(
  pf: WordTokenPrefilter | null,
  text: string
): Array<{ readonly start: number; readonly end: number }> | null {
  if (!pf) {
    return null;
  }
  const len = text.length;
  if (len < pf.minLen) {
    return [];
  }

  const wordTable = pf.caseInsensitive ? ASCII_WORD_LOWER : ASCII_WORD_EXACT;
  const caseInsensitive = pf.caseInsensitive;
  const hasSingleWords = pf.hasSingleWords;
  const hasBigrams = pf.hasBigrams;
  const singleTable = pf.singleTable;
  const singleMask = pf.singleMask;
  const bigramTable = pf.bigramTable;
  const bigramMask = pf.bigramMask;

  let rawSpans: Array<{ readonly start: number; readonly end: number }> | null = null;
  let prevHash = 0;
  let prevStart = 0;
  let i = 0;

  while (i < len) {
    const c = text.charCodeAt(i);
    if (c >= 128) {
      return null;
    }
    const wc = wordTable[c] ?? 0;
    if (wc === 0) {
      i += 1;
      continue;
    }
    const currStart = i;
    let h = Math.imul(0x811c9dc5 ^ wc, 16777619) >>> 0;
    i += 1;
    while (i < len) {
      const c2 = text.charCodeAt(i);
      if (c2 >= 128) {
        return null;
      }
      const wc2 = wordTable[c2] ?? 0;
      if (wc2 === 0) {
        break;
      }
      h = Math.imul(h ^ wc2, 16777619) >>> 0;
      i += 1;
    }
    const wh = h === 0 ? 1 : h;
    if (hasSingleWords && hasUint32Hash(singleTable, singleMask, wh)) {
      const cands = pf.singleCandidates.get(wh);
      if (cands) {
        for (let ci = 0; ci < cands.length; ci += 1) {
          const cand = cands[ci];
          if (!cand) continue;
          const mStart = currStart - cand.anchorOffset;
          if (matchesAsciiCandidateAt(text, mStart, cand, caseInsensitive, wordTable)) {
            if (!rawSpans) rawSpans = [];
            rawSpans.push({ start: mStart, end: mStart + cand.len });
          }
        }
      }
    }
    if (prevHash !== 0 && hasBigrams) {
      const bh = mixBigramHash(prevHash, wh);
      if (hasUint32Hash(bigramTable, bigramMask, bh)) {
        const cands = pf.bigramCandidates.get(bh);
        if (cands) {
          for (let ci = 0; ci < cands.length; ci += 1) {
            const cand = cands[ci];
            if (!cand) continue;
            const mStart = prevStart - cand.anchorOffset;
            if (matchesAsciiCandidateAt(text, mStart, cand, caseInsensitive, wordTable)) {
              if (!rawSpans) rawSpans = [];
              rawSpans.push({ start: mStart, end: mStart + cand.len });
            }
          }
        }
      }
    }
    prevHash = wh;
    prevStart = currStart;
  }

  if (!rawSpans || rawSpans.length === 0) {
    return [];
  }
  if (rawSpans.length === 1) {
    return rawSpans;
  }
  rawSpans.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const resolved: Array<{ readonly start: number; readonly end: number }> = [];
  let minNextStart = 0;
  for (let s = 0; s < rawSpans.length; s += 1) {
    const sp = rawSpans[s];
    if (!sp) continue;
    if (sp.start >= minNextStart) {
      resolved.push(sp);
      minNextStart = sp.end + 1;
    }
  }
  return resolved;
}

export function tryScrubAsciiWithPrefilterObj(
  pf: WordTokenPrefilter | null,
  text: string,
  replacement: string
): string | null {
  const spans = findExactAsciiMatchSpansForPrefilter(pf, text);
  if (spans === null) {
    return null;
  }
  if (spans.length === 0) {
    return text;
  }
  let out = '';
  let cursor = 0;
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    if (!sp) continue;
    if (sp.start > cursor) {
      out += text.slice(cursor, sp.start);
    }
    out += replacement;
    cursor = sp.end;
  }
  if (cursor < text.length) {
    out += text.slice(cursor);
  }
  return out;
}

export function tryCollectAsciiMatchesWithPrefilterObj(
  pf: WordTokenPrefilter | null,
  text: string
): string[] | null {
  const spans = findExactAsciiMatchSpansForPrefilter(pf, text);
  if (spans === null) {
    return null;
  }
  if (spans.length === 0) {
    return [];
  }
  const matches = new Array<string>(spans.length);
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    matches[i] = sp ? text.slice(sp.start, sp.end) : '';
  }
  return matches;
}

/**
 * Pure-ASCII zero-regex fast path for `scrubLivingNames`. Returns `null` when non-ASCII
 * fallback to the Unicode RegExp is required.
 */
export function tryScrubAsciiWithPrefilter(
  pattern: RegExp,
  text: string,
  replacement: string
): string | null {
  return tryScrubAsciiWithPrefilterObj(prefilters.get(pattern) ?? null, text, replacement);
}

/**
 * Pure-ASCII zero-regex fast path for `collectReviewFlagsForField`. Returns `null` when
 * non-ASCII fallback to the Unicode RegExp is required.
 */
export function tryCollectAsciiMatchesWithPrefilter(pattern: RegExp, text: string): string[] | null {
  return tryCollectAsciiMatchesWithPrefilterObj(prefilters.get(pattern) ?? null, text);
}
