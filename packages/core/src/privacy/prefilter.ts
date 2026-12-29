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

function buildAsciiWordTrieRegex(words: readonly string[], caseInsensitive: boolean): RegExp {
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

  const body = emitTrieRegexBody(root);
  if (caseInsensitive) {
    // Under Unicode /iu simple case folding, U+017F (long s) and U+212A (Kelvin sign) are the only
    // non-ASCII code points that fold to ASCII letters ('s' and 'k'). Including them keeps the
    // ASCII word-boundary prefilter 100% zero-false-negative across all 1,114,112 Unicode code points.
    const foldSuffix = hasS && hasK ? '|[\\u017f\\u212a]' : hasS ? '|\\u017f' : hasK ? '|\\u212a' : '';
    return new RegExp(`\\b(?:${body})\\b${foldSuffix}`, 'i');
  }
  return new RegExp(`\\b(?:${body})\\b`);
}

/**
 * Attach a zero-false-negative first-word ASCII trie RegExp prefilter to a compiled
 * word-bounded alternation RegExp `/(^|[^\p{L}\p{N}_])(...)(?![\p{L}\p{N}_])/u`.
 *
 * Every registered name must begin with >= 2 ASCII word characters (`[A-Za-z0-9_]`) followed by
 * either end-of-string or an ASCII non-word character (`< 128`). Because `[^\p{L}\p{N}_]` is a
 * strict subset of ASCII `\W` (`[^A-Za-z0-9_]`), any Unicode word-bounded match of such a name
 * must satisfy an ASCII `\b` boundary around its first word (accounting for U+017F/U+212A under
 * case-insensitive matching).
 */
export function buildPatternPrefilter(
  names: readonly string[],
  caseInsensitive: boolean
): WordTokenPrefilter | null {
  if (names.length === 0) {
    return null;
  }

  let minLen = Infinity;
  const firstWords = new Set<string>();

  for (let nIdx = 0; nIdx < names.length; nIdx += 1) {
    const s = names[nIdx];
    if (!s || s.length < 2) {
      return null;
    }
    const c0 = s.charCodeAt(0);
    if (!isAsciiWordCode(c0)) {
      return null;
    }
    let wEnd = 1;
    while (wEnd < s.length && isAsciiWordCode(s.charCodeAt(wEnd))) {
      wEnd += 1;
    }
    if (wEnd < 2 || (wEnd < s.length && s.charCodeAt(wEnd) >= 128)) {
      return null;
    }
    if (s.length < minLen) {
      minLen = s.length;
    }
    const firstWord = s.slice(0, wEnd);
    firstWords.add(caseInsensitive ? firstWord.toLowerCase() : firstWord);
    if (firstWords.size > MAX_PREFILTER_FIRST_WORDS) {
      return null;
    }
  }

  if (firstWords.size === 0) {
    return null;
  }

  const sortedWords = [...firstWords].sort();
  return {
    minLen,
    regex: buildAsciiWordTrieRegex(sortedWords, caseInsensitive),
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
