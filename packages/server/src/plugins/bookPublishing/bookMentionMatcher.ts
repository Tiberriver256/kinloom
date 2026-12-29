/**
 * Zero-dependency Aho-Corasick mention matcher for Book IR compilation.
 *
 * Replaces flat alternation RegExps (`combinedPlaceMentionRe` and
 * `combinedPersonMentionRe`) with a linear-time `O(T + K)` automaton that
 * preserves exact JavaScript non-`/u` RegExp `'gi'` semantics:
 * - 1:1 UTF-16 code-unit case folding (matching ECMAScript non-`/u` Canonicalize)
 * - Left ASCII word boundary `\b` (`[A-Za-z0-9_]` transition)
 * - Right non-alphanumeric boundary `(?=$|[^A-Za-z0-9])`
 * - Optional place-mention quote guards (`(?<![“"'])` and `(?![”"']\s+[A-Za-z])`)
 * - Leftmost-longest non-overlapping match resolution
 */

export interface MentionMatcherOptions {
  /**
   * When true, applies place-mention quote guards:
   * - rejects matches immediately preceded by `“`, `"`, or `'`
   * - rejects matches immediately followed by `[”"']\s+[A-Za-z]`
   */
  readonly rejectQuotedNicknames?: boolean;
}

export interface MentionMatch {
  readonly start: number;
  readonly end: number;
  /** Lowercased surface key matching the compiler's lookup maps. */
  readonly key: string;
}

export interface MentionMatcher {
  readonly patternCount: number;
  findMatches(text: string): readonly MentionMatch[];
}

const EMPTY_MATCHES: readonly MentionMatch[] = [];

const CODE_LEFT_DOUBLE_QUOTE = 0x201c; // “
const CODE_RIGHT_DOUBLE_QUOTE = 0x201d; // ”
const CODE_ASCII_DOUBLE_QUOTE = 0x22; // "
const CODE_ASCII_SINGLE_QUOTE = 0x27; // '

/**
 * 1:1 UTF-16 code-unit case folding matching ECMAScript non-`/u` RegExp `'i'`
 * `Canonicalize` semantics so match offsets stay aligned with UTF-16 indices.
 */
function foldCodeUnit(code: number): number {
  if (code >= 65 && code <= 90) return code + 32; // A-Z -> a-z
  if (code < 128) return code;
  const up = String.fromCharCode(code).toUpperCase();
  if (up.length !== 1) return code;
  const upCode = up.charCodeAt(0);
  return upCode < 128 ? code : upCode;
}

/** True for ASCII word characters `[A-Za-z0-9_]` used by JS non-`/u` `\b`. */
function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

/** True for ASCII alphanumeric characters `[A-Za-z0-9]`. */
function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

/** True for ASCII letters `[A-Za-z]`. */
function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** True for ECMAScript RegExp `\s` whitespace code units. */
function isRegexWhitespace(code: number): boolean {
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return true;
  if (code < 0xa0) return false;
  return /\s/.test(String.fromCharCode(code));
}

function isOpeningQuote(code: number): boolean {
  return (
    code === CODE_LEFT_DOUBLE_QUOTE || code === CODE_ASCII_DOUBLE_QUOTE || code === CODE_ASCII_SINGLE_QUOTE
  );
}

function isClosingQuote(code: number): boolean {
  return (
    code === CODE_RIGHT_DOUBLE_QUOTE || code === CODE_ASCII_DOUBLE_QUOTE || code === CODE_ASCII_SINGLE_QUOTE
  );
}

function passesBoundaryPredicates(
  text: string,
  start: number,
  end: number,
  rejectQuotedNicknames: boolean
): boolean {
  // Left ASCII word boundary `\b`
  const prevIsWord = start > 0 && isAsciiWordChar(text.charCodeAt(start - 1));
  const firstIsWord = isAsciiWordChar(text.charCodeAt(start));
  if (prevIsWord === firstIsWord) return false;

  // Right non-alphanumeric boundary `(?=$|[^A-Za-z0-9])`
  if (end < text.length && isAsciiAlphaNum(text.charCodeAt(end))) return false;

  if (rejectQuotedNicknames) {
    // Reject `(?<![“"'])`
    if (start > 0 && isOpeningQuote(text.charCodeAt(start - 1))) return false;

    // Reject `(?![”"']\s+[A-Za-z])`
    if (end < text.length && isClosingQuote(text.charCodeAt(end))) {
      let k = end + 1;
      while (k < text.length && isRegexWhitespace(text.charCodeAt(k))) {
        k += 1;
      }
      if (k > end + 1 && k < text.length && isAsciiAlpha(text.charCodeAt(k))) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Builds an Aho-Corasick mention matcher for the given surface strings.
 * Returns `null` when no non-empty surface patterns are provided.
 */
export function createMentionMatcher(
  surfaces: readonly string[],
  options?: MentionMatcherOptions
): MentionMatcher | null {
  const rejectQuotedNicknames = options?.rejectQuotedNicknames ?? false;

  // Node 0 is the root of the trie.
  const children: Array<Map<number, number> | undefined> = [undefined];
  const nodeMatchId: number[] = [-1];
  const patternLengths: number[] = [];
  const patternKeys: string[] = [];

  for (const surface of surfaces) {
    if (surface.length === 0) continue;
    let node = 0;
    for (let i = 0; i < surface.length; i += 1) {
      const code = foldCodeUnit(surface.charCodeAt(i));
      let edges = children[node];
      if (!edges) {
        edges = new Map<number, number>();
        children[node] = edges;
      }
      let next = edges.get(code);
      if (next === undefined) {
        next = children.length;
        edges.set(code, next);
        children.push(undefined);
        nodeMatchId.push(-1);
      }
      node = next;
    }
    if (nodeMatchId[node] === -1) {
      const patId = patternLengths.length;
      nodeMatchId[node] = patId;
      patternLengths.push(surface.length);
      patternKeys.push(surface.toLowerCase());
    }
  }

  const patternCount = patternLengths.length;
  if (patternCount === 0) return null;

  const nodeCount = children.length;
  const fail = new Int32Array(nodeCount);
  const dictLink = new Int32Array(nodeCount);
  dictLink.fill(-1);

  // BFS to build failure links and dictionary (output) links.
  const queue = new Int32Array(nodeCount);
  let qHead = 0;
  let qTail = 0;

  const rootEdges = children[0];
  if (rootEdges) {
    for (const child of rootEdges.values()) {
      fail[child] = 0;
      dictLink[child] = -1;
      queue[qTail] = child;
      qTail += 1;
    }
  }

  while (qHead < qTail) {
    const u = queue[qHead] as number;
    qHead += 1;
    const uEdges = children[u];
    if (!uEdges) continue;

    for (const [code, v] of uEdges) {
      let f = fail[u] as number;
      while (f !== 0 && !children[f]?.has(code)) {
        f = fail[f] as number;
      }
      const nextFail = children[f]?.get(code) ?? 0;
      fail[v] = nextFail;
      dictLink[v] = (nodeMatchId[nextFail] as number) !== -1 ? nextFail : (dictLink[nextFail] as number);
      queue[qTail] = v;
      qTail += 1;
    }
  }

  const matchIds = Int32Array.from(nodeMatchId);
  const firstOutput = new Int32Array(nodeCount);
  for (let s = 0; s < nodeCount; s += 1) {
    firstOutput[s] = (matchIds[s] as number) !== -1 ? s : (dictLink[s] as number);
  }

  // Flat ASCII root transition table + single-child flat arrays + dense ASCII tables for multi-child nodes
  // eliminate Map hashing on >99% of transitions.
  // singleChar[s] >= 0: single outgoing edge with charCode singleChar[s] -> singleNext[s]
  // singleChar[s] === -2: leaf node (0 outgoing edges)
  // singleChar[s] === -1: multi-child node (dense ASCII slice at multiAsciiBase[s], non-ASCII fallback in children[s])
  const rootAscii = new Int32Array(128);
  if (rootEdges) {
    for (const [code, nextNode] of rootEdges) {
      if (code < 128) {
        rootAscii[code] = nextNode;
      }
    }
  }
  const singleChar = new Int32Array(nodeCount);
  const singleNext = new Int32Array(nodeCount);
  let multiCount = 0;
  for (let s = 1; s < nodeCount; s += 1) {
    const edges = children[s];
    if (!edges || edges.size === 0) {
      singleChar[s] = -2;
    } else if (edges.size === 1) {
      for (const [code, nxt] of edges) {
        singleChar[s] = code;
        singleNext[s] = nxt;
      }
    } else {
      singleChar[s] = -1;
      multiCount += 1;
    }
  }
  const multiAsciiBase = new Int32Array(nodeCount);
  multiAsciiBase.fill(-1);
  const multiAscii = new Int32Array(multiCount * 128);
  let multiCursor = 0;
  for (let s = 1; s < nodeCount; s += 1) {
    if (singleChar[s] !== -1) continue;
    const edges = children[s];
    if (!edges) continue;
    const base = multiCursor * 128;
    multiAsciiBase[s] = base;
    multiCursor += 1;
    for (const [code, nxt] of edges) {
      if (code < 128) {
        multiAscii[base + code] = nxt;
      }
    }
  }

  return {
    patternCount,
    findMatches(text: string): readonly MentionMatch[] {
      const len = text.length;
      if (len === 0) return EMPTY_MATCHES;

      let candidates: MentionMatch[] | null = null;
      let state = 0;

      for (let i = 0; i < len; i += 1) {
        const rawCode = text.charCodeAt(i);
        const code =
          rawCode >= 65 && rawCode <= 90 ? rawCode + 32 : rawCode < 128 ? rawCode : foldCodeUnit(rawCode);
        if (state === 0) {
          state = code < 128 ? (rootAscii[code] as number) : (rootEdges?.get(code) ?? 0);
          if (state === 0) continue;
        } else {
          for (;;) {
            const sc = singleChar[state] as number;
            if (sc === code) {
              state = singleNext[state] as number;
              break;
            }
            if (sc === -1) {
              if (code < 128) {
                const next = multiAscii[(multiAsciiBase[state] as number) + code] as number;
                if (next !== 0) {
                  state = next;
                  break;
                }
              } else {
                const next = children[state]?.get(code);
                if (next !== undefined) {
                  state = next;
                  break;
                }
              }
            }
            state = fail[state] as number;
            if (state === 0) {
              state = code < 128 ? (rootAscii[code] as number) : (rootEdges?.get(code) ?? 0);
              break;
            }
          }
          if (state === 0) continue;
        }

        let outNode = firstOutput[state] as number;
        while (outNode !== -1) {
          const patId = matchIds[outNode] as number;
          const patLen = patternLengths[patId] as number;
          const end = i + 1;
          const start = end - patLen;
          if (passesBoundaryPredicates(text, start, end, rejectQuotedNicknames)) {
            const key = patternKeys[patId] as string;
            if (!candidates) {
              candidates = [{ start, end, key }];
            } else {
              candidates.push({ start, end, key });
            }
          }
          outNode = dictLink[outNode] as number;
        }
      }

      if (!candidates) return EMPTY_MATCHES;
      if (candidates.length === 1) return candidates;

      // Leftmost-longest non-overlapping resolution:
      // sort by start ascending, then end descending (longest match first at each start).
      candidates.sort((a, b) => a.start - b.start || b.end - a.end);

      const selected: MentionMatch[] = [];
      let cursor = 0;
      for (const cand of candidates) {
        if (cand.start < cursor) continue;
        selected.push(cand);
        cursor = cand.end;
      }
      return selected;
    },
  };
}
