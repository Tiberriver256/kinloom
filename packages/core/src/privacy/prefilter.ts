export interface WordTokenPrefilter {
  readonly minLen: number;
  readonly regex: RegExp;
}

const prefilters = new WeakMap<RegExp, WordTokenPrefilter>();
const MAX_PREFILTER_FIRST_WORDS = 4096;

interface TrieNode {
  end: boolean;
  readonly children: Map<string, TrieNode>;
}

function isAsciiWordCode(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;
}

function emitTrieRegexBody(node: TrieNode): string {
  const parts: string[] = [];
  for (const [ch, child] of node.children) {
    parts.push(ch + emitTrieRegexBody(child));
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

function buildAsciiWordTrieRegex(
  words: readonly string[],
  caseInsensitive: boolean,
  hasNonAsciiNames: boolean
): RegExp {
  const root: TrieNode = { end: false, children: new Map() };
  let hasS = false;
  let hasK = false;

  for (let wIdx = 0; wIdx < words.length; wIdx += 1) {
    const word = words[wIdx];
    if (!word) {
      continue;
    }
    let node = root;
    for (let i = 0; i < word.length; i += 1) {
      const ch = word.charAt(i);
      if (caseInsensitive) {
        if (ch === 's') {
          hasS = true;
        } else if (ch === 'k') {
          hasK = true;
        }
      }
      let next = node.children.get(ch);
      if (!next) {
        next = { end: false, children: new Map() };
        node.children.set(ch, next);
      }
      node = next;
    }
    node.end = true;
  }

  const nonAsciiBranch = hasNonAsciiNames ? '|[\\u0080-\\uffff]' : '';
  if (words.length === 0) {
    return /[\u0080-\uffff]/;
  }

  const body = emitTrieRegexBody(root);
  if (caseInsensitive) {
    // Under Unicode /iu simple case folding, U+017F (long s) and U+212A (Kelvin sign) are the only
    // non-ASCII code points that fold to ASCII letters ('s' and 'k'). Including them (or the
    // broader [\u0080-\uffff] branch when non-ASCII names are present) keeps the prefilter 100%
    // zero-false-negative across all 1,114,112 Unicode code points.
    const foldSuffix = hasNonAsciiNames
      ? nonAsciiBranch
      : hasS && hasK
        ? '|[\\u017f\\u212a]'
        : hasS
          ? '|\\u017f'
          : hasK
            ? '|\\u212a'
            : '';
    return new RegExp(`\\b(?:${body})\\b${foldSuffix}`, 'i');
  }
  return new RegExp(`\\b(?:${body})\\b${nonAsciiBranch}`);
}

function hasIrreducibleNonAsciiCodeUnit(s: string, caseInsensitive: boolean): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 128) {
      if (!caseInsensitive || (c !== 0x017f && c !== 0x212a)) {
        return true;
      }
    }
  }
  return false;
}

function escapeTrieAtom(cp: string): string {
  return cp.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTrieCodePoint(cp: string, caseInsensitive: boolean): string {
  if (!caseInsensitive) {
    return cp;
  }
  const lower = cp.toLowerCase();
  // Only fold 1-to-1 stable Unicode code points so multi-code-point expansions (e.g. U+0130) never split.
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
  // Greedy `(?:...)?` tries longer suffixes before falling back to the prefix, preserving longest-match semantics.
  return node.end ? `(?:${joined})?` : `(?:${joined})`;
}

/**
 * Factors a list of literal strings into a compact prefix-trie alternation body.
 * Keeps V8 Irregexp on its fast prefix-dispatch path instead of linearly scanning
 * hundreds or thousands of flat `A|B|C|...` branches on every input position.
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
  // Emit top-level branches without an outer redundant `(?:...)` wrapper since callers already wrap in `(...)`.
  const topParts: string[] = [];
  for (const [atom, child] of root.children) {
    topParts.push(atom + emitEscapedTrieBody(child));
  }
  return topParts.join('|');
}

function findAsciiAnchorWord(s: string): string | null {
  let i = 0;
  const len = s.length;
  while (i < len) {
    const c = s.charCodeAt(i);
    if (isAsciiWordCode(c)) {
      const start = i;
      while (i < len && isAsciiWordCode(s.charCodeAt(i))) {
        i += 1;
      }
      // Guarantee ASCII word boundaries on both sides: preceding char (if any) must be ASCII non-word
      // (or start of string, which is preceded by [^\p{L}\p{N}_]) and following char (if any) must be
      // ASCII non-word (or end of string, which is followed by (?![\p{L}\p{N}_])).
      const leftOk =
        start === 0 || (s.charCodeAt(start - 1) < 128 && !isAsciiWordCode(s.charCodeAt(start - 1)));
      const rightOk = i === len || (s.charCodeAt(i) < 128 && !isAsciiWordCode(s.charCodeAt(i)));
      if (leftOk && rightOk && i - start >= 2) {
        return s.slice(start, i);
      }
    } else {
      i += 1;
    }
  }
  return null;
}

/**
 * Attach a zero-false-negative ASCII word-anchor trie RegExp prefilter to a compiled
 * word-bounded alternation RegExp `/(^|[^\p{L}\p{N}_])(...)(?![\p{L}\p{N}_])/u`.
 *
 * Names containing at least one word-bounded ASCII token of length >= 2 (including
 * initial-prefixed names such as `"J. Smith"`) are indexed into a compact ASCII
 * `\b(?:trie)\b` matcher. When any name has no ASCII anchor but contains an
 * irreducible non-ASCII code unit (for example `Élodie`, `Søren`, or `张伟`), an
 * additional `[\u0080-\uffff]` branch guarantees zero false negatives on non-ASCII
 * inputs while still rejecting non-matching pure-ASCII text without invoking the full
 * alternation regex.
 */
export function buildPatternPrefilter(
  names: readonly string[],
  caseInsensitive: boolean
): WordTokenPrefilter | null {
  if (names.length === 0) {
    return null;
  }

  let minLen = Infinity;
  const anchorWords = new Set<string>();
  let hasNonAsciiNames = false;

  for (let nIdx = 0; nIdx < names.length; nIdx += 1) {
    const s = names[nIdx];
    if (!s || s.length < 2) {
      return null;
    }
    if (s.length < minLen) {
      minLen = s.length;
    }
    const anchor = findAsciiAnchorWord(s);
    if (anchor !== null) {
      anchorWords.add(caseInsensitive ? anchor.toLowerCase() : anchor);
      if (anchorWords.size > MAX_PREFILTER_FIRST_WORDS) {
        return null;
      }
      continue;
    }
    if (hasIrreducibleNonAsciiCodeUnit(s, caseInsensitive)) {
      hasNonAsciiNames = true;
      continue;
    }
    return null;
  }

  if (anchorWords.size === 0 && !hasNonAsciiNames) {
    return null;
  }

  const sortedWords = [...anchorWords].sort();
  return {
    minLen,
    regex: buildAsciiWordTrieRegex(sortedWords, caseInsensitive, hasNonAsciiNames),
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
  if (text.length < pf.minLen) {
    return false;
  }
  return pf.regex.test(text);
}

/**
 * Returns `false` only when `text` is guaranteed NOT to match `pattern`.
 */
export function mayMatchPattern(pattern: RegExp, text: string): boolean {
  const pf = prefilters.get(pattern);
  if (!pf) {
    return true;
  }
  if (text.length < pf.minLen) {
    return false;
  }
  return pf.regex.test(text);
}
