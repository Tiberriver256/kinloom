import {
  type AlternateDate,
  type EventKind,
  type EventParticipant,
  type EventScope,
  type EventSourceRef,
  isSafeArchiveMediaRef,
  type KinshipEdge,
  type KinshipRelation,
  type MediaItem,
  type Narrative,
  type NarrativeKind,
  type Place,
  type PlaceType,
  type Pronunciation,
  type RawEvent,
  type RawPerson,
  type SourceConfidence,
  type SourceRecord,
} from './schemas/entities.js';

/**
 * Single-pass fail-closed canonical YAML parsers for the seven Kinloom entity collections.
 *
 * Each parser accepts only canonical block-YAML emitted by `emitCanonicalYaml` (2-space indent,
 * LF line endings, no tabs, no inline `#` comments, no duplicate or unknown keys, and strict
 * Core Schema scalar parity). On ANY unexpected construct, unknown key, numeric coercion, or
 * schema violation, the parser returns `null` so the caller falls back cleanly to `parseYamlFast`
 * + `fastEntities` + Zod, preserving 100% validation fidelity and exact `ZodError` diagnostics.
 *
 * Privacy note: returned records are raw and unredacted; callers must still apply
 * `applyPrivacyFilter` or `compileArchive` before exposing data publicly.
 */

const canonicalVerifiedCollections = new WeakSet<readonly unknown[]>();

/**
 * Returns `true` when `value` is an entity array produced directly by one of the fail-closed
 * canonical YAML parsers, which already reject every unknown or duplicate top-level key.
 */
export function isCanonicalVerifiedCollection(value: unknown): boolean {
  return Array.isArray(value) && canonicalVerifiedCollections.has(value);
}

function markCanonicalVerified<T>(items: T[]): T[] {
  canonicalVerifiedCollections.add(items);
  return items;
}

const FAST_REJECT_PREFILTER_RE = /[\t\r#]/;
const FAST_REJECT_RE = /[\t\r]| #/;
const NUMERIC_SCALAR_RE = /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+)$/;
const CORE_KEYWORD_SET = new Set([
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

// Classify first ASCII byte of a plain scalar:
// 0 = ordinary plain char, 1 = YAML indicator (bail), 2 = '"' (double-quoted), 3 = numeric/keyword start
const SCALAR_FIRST = new Uint8Array(128);
for (const code of [39, 124, 62, 38, 42, 33, 37, 64, 96, 63, 91, 123]) {
  SCALAR_FIRST[code] = 1;
}
SCALAR_FIRST[34] = 2;
for (let c = 48; c <= 57; c += 1) {
  SCALAR_FIRST[c] = 3;
}
SCALAR_FIRST[43] = 3; // +
SCALAR_FIRST[45] = 3; // -
SCALAR_FIRST[46] = 3; // .

interface ScanState {
  readonly text: string;
  readonly len: number;
  nextColon: number;
  pos: number;
}

function initCanonicalScan(text: string): ScanState | null {
  const len = text.length;
  if (len === 0) {
    return null;
  }
  const c0 = text.charCodeAt(0);
  if (c0 !== 45) {
    return null;
  }
  // Reject document start marker "---"
  if (len >= 3 && text.charCodeAt(1) === 45 && text.charCodeAt(2) === 45) {
    return null;
  }
  if (FAST_REJECT_PREFILTER_RE.test(text) && FAST_REJECT_RE.test(text)) {
    return null;
  }
  return {
    text,
    len,
    nextColon: text.indexOf(':'),
    pos: 0,
  };
}

function matchLit(text: string, pos: number, end: number, lit: string): boolean {
  return pos + lit.length <= end && text.startsWith(lit, pos);
}

function matchExact(text: string, start: number, end: number, lit: string): boolean {
  return end - start === lit.length && text.startsWith(lit, start);
}

function hasInvalidColonInSpan(st: ScanState, start: number, end: number): boolean {
  const text = st.text;
  let ci = st.nextColon;
  if (ci !== -1 && ci < start) {
    ci = text.indexOf(':', start);
    st.nextColon = ci;
  }
  while (ci !== -1 && ci < end) {
    if (ci + 1 === end || text.charCodeAt(ci + 1) === 32) {
      return true;
    }
    ci = text.indexOf(':', ci + 1);
    st.nextColon = ci;
  }
  return false;
}

function readDoubleQuotedString(text: string, start: number, end: number): string | null {
  const len = end - start;
  if (len < 2 || text.charCodeAt(end - 1) !== 34) {
    return null;
  }
  let hasEscape = false;
  for (let i = start + 1; i < end - 1; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 92) {
      hasEscape = true;
      break;
    }
    if (c === 34 || c < 32) {
      return null;
    }
  }
  if (!hasEscape) {
    return text.slice(start + 1, end - 1);
  }
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end));
    return typeof parsed === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads a YAML scalar that MUST decode to a `string` under YAML 1.2 Core Schema.
 * Rejects bare booleans, nulls, numbers, flow collections, comments, and invalid colons.
 */
function readStrictString(st: ScanState, start: number, end: number): string | null {
  const len = end - start;
  if (len <= 0) {
    return null;
  }
  const text = st.text;
  if (text.charCodeAt(start) === 32 || text.charCodeAt(end - 1) === 32) {
    return null;
  }
  const c0 = text.charCodeAt(start);
  if (c0 < 128) {
    const cls = SCALAR_FIRST[c0];
    if (cls === 2) {
      return readDoubleQuotedString(text, start, end);
    }
    if (cls === 1) {
      return null;
    }
    if (cls === 3) {
      if (hasInvalidColonInSpan(st, start, end)) {
        return null;
      }
      // Fast path for EDTF dates like "1755-06-01", "1735~", "1797/1798"
      if (len >= 5 && c0 >= 48 && c0 <= 57) {
        const c4 = text.charCodeAt(start + 4);
        if (c4 === 45 || c4 === 126 || c4 === 47) {
          return text.slice(start, end);
        }
      }
      const raw = text.slice(start, end);
      if (NUMERIC_SCALAR_RE.test(raw) || CORE_KEYWORD_SET.has(raw)) {
        return null;
      }
      return raw;
    }
  }

  if (hasInvalidColonInSpan(st, start, end)) {
    return null;
  }

  if (len <= 5) {
    if (len === 1 && c0 === 126) {
      return null;
    }
    if (len === 4 && (c0 === 110 || c0 === 78 || c0 === 116 || c0 === 84)) {
      const s = text.slice(start, end);
      if (s === 'null' || s === 'Null' || s === 'NULL' || s === 'true' || s === 'True' || s === 'TRUE') {
        return null;
      }
      return s;
    }
    if (len === 5 && (c0 === 102 || c0 === 70)) {
      const s = text.slice(start, end);
      if (s === 'false' || s === 'False' || s === 'FALSE') {
        return null;
      }
      return s;
    }
  }

  return text.slice(start, end);
}

function readNullableStrictString(st: ScanState, start: number, end: number): string | null | undefined {
  if (
    end - start === 4 &&
    st.text.charCodeAt(start) === 110 &&
    st.text.charCodeAt(start + 1) === 117 &&
    st.text.charCodeAt(start + 2) === 108 &&
    st.text.charCodeAt(start + 3) === 108
  ) {
    return null;
  }
  const s = readStrictString(st, start, end);
  return s === null ? undefined : s;
}

function readBoolean(text: string, start: number, end: number): boolean | null {
  const len = end - start;
  if (
    len === 4 &&
    text.charCodeAt(start) === 116 &&
    text.charCodeAt(start + 1) === 114 &&
    text.charCodeAt(start + 2) === 117 &&
    text.charCodeAt(start + 3) === 101
  ) {
    return true;
  }
  if (
    len === 5 &&
    text.charCodeAt(start) === 102 &&
    text.charCodeAt(start + 1) === 97 &&
    text.charCodeAt(start + 2) === 108 &&
    text.charCodeAt(start + 3) === 115 &&
    text.charCodeAt(start + 4) === 101
  ) {
    return false;
  }
  return null;
}

function readFiniteNumber(text: string, start: number, end: number): number | null {
  const len = end - start;
  if (len <= 0) {
    return null;
  }
  const c0 = text.charCodeAt(start);
  if (!((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46)) {
    return null;
  }
  const raw = text.slice(start, end);
  if (!NUMERIC_SCALAR_RE.test(raw)) {
    return null;
  }
  if (raw.startsWith('0x') || raw.startsWith('0o')) {
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || Object.is(n, -0)) {
    return null;
  }
  return n;
}

function readEventScope(text: string, start: number, end: number): EventScope | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (
    len === 8 &&
    c0 === 112 &&
    text.charCodeAt(start + 1) === 101 &&
    text.charCodeAt(start + 2) === 114 &&
    text.charCodeAt(start + 3) === 115 &&
    text.charCodeAt(start + 4) === 111 &&
    text.charCodeAt(start + 5) === 110 &&
    text.charCodeAt(start + 6) === 97 &&
    text.charCodeAt(start + 7) === 108
  ) {
    return 'personal';
  }
  if (
    len === 6 &&
    c0 === 102 &&
    text.charCodeAt(start + 1) === 97 &&
    text.charCodeAt(start + 2) === 109 &&
    text.charCodeAt(start + 3) === 105 &&
    text.charCodeAt(start + 4) === 108 &&
    text.charCodeAt(start + 5) === 121
  ) {
    return 'family';
  }
  if (len === 5 && c0 === 108 && matchExact(text, start, end, 'local')) return 'local';
  if (len === 5 && c0 === 115 && matchExact(text, start, end, 'state')) return 'state';
  if (len === 8 && c0 === 110 && matchExact(text, start, end, 'national')) return 'national';
  if (len === 6 && c0 === 103 && matchExact(text, start, end, 'global')) return 'global';
  return null;
}

function readEventKind(text: string, start: number, end: number): EventKind | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 11 && c0 === 112 && matchExact(text, start, end, 'point_event')) return 'point_event';
  if (len === 16 && c0 === 114 && matchExact(text, start, end, 'residence_anchor')) return 'residence_anchor';
  if (len === 12 && c0 === 99 && matchExact(text, start, end, 'context_span')) return 'context_span';
  return null;
}

function readSourceConfidence(text: string, start: number, end: number): SourceConfidence | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (
    len === 4 &&
    c0 === 104 &&
    text.charCodeAt(start + 1) === 105 &&
    text.charCodeAt(start + 2) === 103 &&
    text.charCodeAt(start + 3) === 104
  ) {
    return 'high';
  }
  if (len === 6 && c0 === 109 && matchExact(text, start, end, 'medium')) return 'medium';
  if (len === 3 && c0 === 108 && text.charCodeAt(start + 1) === 111 && text.charCodeAt(start + 2) === 119) {
    return 'low';
  }
  return null;
}

function readCommonCategory(st: ScanState, start: number, end: number): string | null {
  const text = st.text;
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (
    len === 6 &&
    c0 === 99 &&
    text.charCodeAt(start + 1) === 101 &&
    text.charCodeAt(start + 2) === 110 &&
    text.charCodeAt(start + 3) === 115 &&
    text.charCodeAt(start + 4) === 117 &&
    text.charCodeAt(start + 5) === 115
  ) {
    return 'census';
  }
  if (
    len === 5 &&
    c0 === 98 &&
    text.charCodeAt(start + 1) === 105 &&
    text.charCodeAt(start + 2) === 114 &&
    text.charCodeAt(start + 3) === 116 &&
    text.charCodeAt(start + 4) === 104
  ) {
    return 'birth';
  }
  if (len === 9 && c0 === 114 && matchExact(text, start, end, 'residence')) return 'residence';
  if (len === 9 && c0 === 109 && matchExact(text, start, end, 'milestone')) return 'milestone';
  if (
    len === 5 &&
    c0 === 100 &&
    text.charCodeAt(start + 1) === 101 &&
    text.charCodeAt(start + 2) === 97 &&
    text.charCodeAt(start + 3) === 116 &&
    text.charCodeAt(start + 4) === 104
  ) {
    return 'death';
  }
  if (len === 8 && c0 === 109 && matchExact(text, start, end, 'marriage')) return 'marriage';
  if (len === 14 && c0 === 108 && matchExact(text, start, end, 'life_milestone')) return 'life_milestone';
  return readStrictString(st, start, end);
}

function readCommonRole(st: ScanState, start: number, end: number): string | null {
  const text = st.text;
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (
    len === 4 &&
    c0 === 104 &&
    text.charCodeAt(start + 1) === 101 &&
    text.charCodeAt(start + 2) === 97 &&
    text.charCodeAt(start + 3) === 100
  ) {
    return 'head';
  }
  if (len === 9 && c0 === 112 && matchExact(text, start, end, 'principal')) return 'principal';
  if (len === 8 && c0 === 114 && matchExact(text, start, end, 'resident')) return 'resident';
  if (len === 8 && c0 === 97 && matchExact(text, start, end, 'attendee')) return 'attendee';
  if (
    len === 6 &&
    c0 === 115 &&
    text.charCodeAt(start + 1) === 112 &&
    text.charCodeAt(start + 2) === 111 &&
    text.charCodeAt(start + 3) === 117 &&
    text.charCodeAt(start + 4) === 115 &&
    text.charCodeAt(start + 5) === 101
  ) {
    return 'spouse';
  }
  return readStrictString(st, start, end);
}

function readCommonSex(st: ScanState, start: number, end: number): string | null {
  if (end - start === 1) {
    const c = st.text.charCodeAt(start);
    if (c === 77) return 'M';
    if (c === 70) return 'F';
    if (c === 85) return 'U';
  }
  return readStrictString(st, start, end);
}

function readCommonLineageGroup(st: ScanState, start: number, end: number): string | null {
  const text = st.text;
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 15 && c0 === 100 && matchExact(text, start, end, 'direct_ancestor')) return 'direct_ancestor';
  if (len === 10 && c0 === 99 && matchExact(text, start, end, 'collateral')) return 'collateral';
  if (len === 13 && c0 === 115 && matchExact(text, start, end, 'spouse_in_law')) return 'spouse_in_law';
  if (len === 14 && c0 === 112 && matchExact(text, start, end, 'pivot_ancestor')) return 'pivot_ancestor';
  if (len === 8 && c0 === 101 && matchExact(text, start, end, 'extended')) return 'extended';
  if (len === 8 && c0 === 97 && matchExact(text, start, end, 'ancestor')) return 'ancestor';
  return readStrictString(st, start, end);
}

function readPlaceType(text: string, start: number, end: number): PlaceType | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 4 && c0 === 116 && matchExact(text, start, end, 'town')) return 'town';
  if (len === 9 && c0 === 104 && matchExact(text, start, end, 'homestead')) return 'homestead';
  if (len === 6 && c0 === 99 && matchExact(text, start, end, 'county')) return 'county';
  if (len === 5 && c0 === 115 && matchExact(text, start, end, 'state')) return 'state';
  if (len === 7 && c0 === 99 && matchExact(text, start, end, 'country')) return 'country';
  return null;
}

function readKinshipRelation(text: string, start: number, end: number): KinshipRelation | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 6 && c0 === 112 && matchExact(text, start, end, 'parent')) return 'parent';
  if (len === 6 && c0 === 115 && matchExact(text, start, end, 'spouse')) return 'spouse';
  if (len === 5 && c0 === 99 && matchExact(text, start, end, 'child')) return 'child';
  return null;
}

function readMediaKind(text: string, start: number, end: number): MediaItem['kind'] | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 8 && c0 === 112 && matchExact(text, start, end, 'portrait')) return 'portrait';
  if (len === 13 && c0 === 100 && matchExact(text, start, end, 'document_scan')) return 'document_scan';
  if (len === 9 && c0 === 104 && matchExact(text, start, end, 'headstone')) return 'headstone';
  if (len === 12 && c0 === 102 && matchExact(text, start, end, 'family_photo')) return 'family_photo';
  if (len === 11 && c0 === 114 && matchExact(text, start, end, 'record_scan')) return 'record_scan';
  if (len === 9 && c0 === 109 && matchExact(text, start, end, 'milestone')) return 'milestone';
  if (len === 11 && c0 === 118 && matchExact(text, start, end, 'video_story')) return 'video_story';
  if (len === 18 && c0 === 97 && matchExact(text, start, end, 'audio_oral_history')) {
    return 'audio_oral_history';
  }
  return null;
}

function readNarrativeKind(text: string, start: number, end: number): NarrativeKind | null {
  const len = end - start;
  const c0 = text.charCodeAt(start);
  if (len === 9 && c0 === 98 && matchExact(text, start, end, 'biography')) return 'biography';
  if (len === 12 && c0 === 102 && matchExact(text, start, end, 'family_story')) return 'family_story';
  if (len === 13 && c0 === 114 && matchExact(text, start, end, 'research_note')) return 'research_note';
  if (len === 6 && c0 === 109 && matchExact(text, start, end, 'memoir')) return 'memoir';
  return null;
}

function hasFourSpaces(text: string, pos: number, len: number): boolean {
  return (
    pos + 4 < len &&
    text.charCodeAt(pos) === 32 &&
    text.charCodeAt(pos + 1) === 32 &&
    text.charCodeAt(pos + 2) === 32 &&
    text.charCodeAt(pos + 3) === 32
  );
}

function hasSixSpaces(text: string, pos: number, len: number): boolean {
  return (
    pos + 6 < len &&
    text.charCodeAt(pos) === 32 &&
    text.charCodeAt(pos + 1) === 32 &&
    text.charCodeAt(pos + 2) === 32 &&
    text.charCodeAt(pos + 3) === 32 &&
    text.charCodeAt(pos + 4) === 32 &&
    text.charCodeAt(pos + 5) === 32
  );
}

function parseIndentedStringList(
  st: ScanState,
  startPos: number,
  requireNonEmpty: boolean
): { values: string[]; nextPos: number } | null {
  const text = st.text;
  const len = st.len;
  const values: string[] = [];
  let pos = startPos;
  while (hasFourSpaces(text, pos, len)) {
    if (text.charCodeAt(pos + 4) !== 45 || text.charCodeAt(pos + 5) !== 32) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) {
      nl = len;
    }
    const v = readStrictString(st, pos + 6, nl);
    if (v === null || (requireNonEmpty && v.length === 0)) {
      return null;
    }
    values.push(v);
    pos = nl + 1;
  }
  if (values.length === 0) {
    return null;
  }
  return { values, nextPos: pos };
}

function parseSimplePronunciationBlock(
  st: ScanState,
  startPos: number
): { value: Pronunciation; nextPos: number } | null {
  const text = st.text;
  const len = st.len;
  const out: Pronunciation = {};
  let seen = 0;
  let pos = startPos;
  while (hasFourSpaces(text, pos, len)) {
    const kStart = pos + 4;
    const k0 = text.charCodeAt(kStart);
    if (k0 === 32 || k0 === 45) {
      return null;
    }
    let nl = text.indexOf('\n', kStart);
    if (nl === -1) {
      nl = len;
    }
    if (k0 === 105 && matchLit(text, kStart, nl, 'ipa: ')) {
      if (seen & 1) return null;
      seen |= 1;
      const v = readStrictString(st, kStart + 5, nl);
      if (!v) return null;
      out.ipa = v;
    } else if (k0 === 112 && matchLit(text, kStart, nl, 'phonetic: ')) {
      if (seen & 2) return null;
      seen |= 2;
      const v = readStrictString(st, kStart + 10, nl);
      if (!v) return null;
      out.phonetic = v;
    } else if (k0 === 115 && matchLit(text, kStart, nl, 'source_label: ')) {
      if (seen & 4) return null;
      seen |= 4;
      const v = readStrictString(st, kStart + 14, nl);
      if (!v) return null;
      out.source_label = v;
    } else if (k0 === 108 && matchLit(text, kStart, nl, 'language: ')) {
      if (seen & 8) return null;
      seen |= 8;
      const v = readStrictString(st, kStart + 10, nl);
      if (!v) return null;
      out.language = v;
    } else if (k0 === 114 && matchLit(text, kStart, nl, 'region: ')) {
      if (seen & 16) return null;
      seen |= 16;
      const v = readStrictString(st, kStart + 8, nl);
      if (!v) return null;
      out.region = v;
    } else if (k0 === 110 && matchLit(text, kStart, nl, 'note: ')) {
      if (seen & 32) return null;
      seen |= 32;
      const v = readStrictString(st, kStart + 6, nl);
      if (!v) return null;
      out.note = v;
    } else if (k0 === 97 && matchLit(text, kStart, nl, 'audio_url: ')) {
      if (seen & 64) return null;
      seen |= 64;
      const v = readStrictString(st, kStart + 11, nl);
      if (!v) return null;
      out.audio_url = v;
    } else if (k0 === 115 && matchLit(text, kStart, nl, 'source_url: ')) {
      if (seen & 128) return null;
      seen |= 128;
      const v = readStrictString(st, kStart + 12, nl);
      if (!v) return null;
      out.source_url = v;
    } else {
      return null;
    }
    pos = nl + 1;
  }
  if (seen === 0) {
    return null;
  }
  return { value: out, nextPos: pos };
}

function parseEventParticipantsBlock(st: ScanState, startPos: number): EventParticipant[] | null {
  const text = st.text;
  const len = st.len;
  let pos = startPos;

  // Fast path: canonical single participant (`    - person_id: ...\n      role: ...\n`).
  if (pos + 17 < len && text.startsWith('    - person_id: ', pos)) {
    const pNl = text.indexOf('\n', pos + 17);
    if (pNl !== -1 && text.startsWith('      role: ', pNl + 1)) {
      let rNl = text.indexOf('\n', pNl + 13);
      if (rNl === -1) rNl = len;
      const afterRole = rNl + 1;
      if (!hasFourSpaces(text, afterRole, len)) {
        const personId = readStrictString(st, pos + 17, pNl);
        if (!personId) return null;
        const role = readCommonRole(st, pNl + 13, rNl);
        if (!role) return null;
        st.pos = afterRole;
        return [{ person_id: personId, role }];
      }
    }
  }

  const pArr: EventParticipant[] = [];
  while (hasFourSpaces(text, pos, len)) {
    if (text.charCodeAt(pos + 4) !== 45 || text.charCodeAt(pos + 5) !== 32) {
      return null;
    }
    let personId = '';
    let role = '';
    let pMask = 0;
    let fStart = pos + 6;
    let firstField = true;
    while (true) {
      if (!firstField) {
        if (!hasSixSpaces(text, pos, len)) {
          break;
        }
        fStart = pos + 6;
        if (text.charCodeAt(fStart) === 32 || text.charCodeAt(fStart) === 45) {
          return null;
        }
      }
      firstField = false;
      let fnl = text.indexOf('\n', fStart);
      if (fnl === -1) {
        fnl = len;
      }
      const fc0 = text.charCodeAt(fStart);
      if (fc0 === 112 && matchLit(text, fStart, fnl, 'person_id: ')) {
        if (pMask & 1) return null;
        pMask |= 1;
        const v = readStrictString(st, fStart + 11, fnl);
        if (!v) return null;
        personId = v;
      } else if (fc0 === 114 && matchLit(text, fStart, fnl, 'role: ')) {
        if (pMask & 2) return null;
        pMask |= 2;
        const v = readCommonRole(st, fStart + 6, fnl);
        if (!v) return null;
        role = v;
      } else {
        return null;
      }
      pos = fnl + 1;
    }
    if (pMask !== 3) return null;
    pArr.push({ person_id: personId, role });
  }
  if (pArr.length === 0) return null;
  st.pos = pos;
  return pArr;
}

function parseEventSourcesBlock(st: ScanState, startPos: number): EventSourceRef[] | null {
  const text = st.text;
  const len = st.len;
  let pos = startPos;

  // Fast path: canonical single source emitted with alphabetical keys
  // (`citation_detail`, `confidence`, `source_id`) or (`confidence`, `source_id`).
  if (pos + 18 < len && text.charCodeAt(pos + 6) === 99) {
    const c7 = text.charCodeAt(pos + 7);
    if (c7 === 105 && pos + 23 < len && text.startsWith('    - citation_detail: ', pos)) {
      const cdNl = text.indexOf('\n', pos + 23);
      if (cdNl !== -1 && text.startsWith('      confidence: ', cdNl + 1)) {
        const cfNl = text.indexOf('\n', cdNl + 19);
        if (cfNl !== -1 && text.startsWith('      source_id: ', cfNl + 1)) {
          let siNl = text.indexOf('\n', cfNl + 18);
          if (siNl === -1) siNl = len;
          const afterSrc = siNl + 1;
          if (!hasFourSpaces(text, afterSrc, len)) {
            const citationDetail = readNullableStrictString(st, pos + 23, cdNl);
            if (citationDetail === undefined) return null;
            const confidence = readSourceConfidence(text, cdNl + 19, cfNl);
            if (confidence === null) return null;
            const sourceId = readStrictString(st, cfNl + 18, siNl);
            if (!sourceId) return null;
            st.pos = afterSrc;
            return [{ source_id: sourceId, confidence, citation_detail: citationDetail }];
          }
        }
      }
    } else if (c7 === 111 && text.startsWith('    - confidence: ', pos)) {
      const cfNl = text.indexOf('\n', pos + 18);
      if (cfNl !== -1 && text.startsWith('      source_id: ', cfNl + 1)) {
        let siNl = text.indexOf('\n', cfNl + 18);
        if (siNl === -1) siNl = len;
        const afterSrc = siNl + 1;
        if (!hasFourSpaces(text, afterSrc, len)) {
          const confidence = readSourceConfidence(text, pos + 18, cfNl);
          if (confidence === null) return null;
          const sourceId = readStrictString(st, cfNl + 18, siNl);
          if (!sourceId) return null;
          st.pos = afterSrc;
          return [{ source_id: sourceId, confidence }];
        }
      }
    }
  }

  const sArr: EventSourceRef[] = [];
  while (hasFourSpaces(text, pos, len)) {
    if (text.charCodeAt(pos + 4) !== 45 || text.charCodeAt(pos + 5) !== 32) {
      return null;
    }
    let sourceId = '';
    let confidence: SourceConfidence | undefined;
    let citationDetail: string | null | undefined;
    let claimedDate: string | null | undefined;
    let scanUrl: string | null | undefined;
    let scanTitle: string | null | undefined;
    let sMask = 0;
    let fStart = pos + 6;
    let firstField = true;
    while (true) {
      if (!firstField) {
        if (!hasSixSpaces(text, pos, len)) {
          break;
        }
        fStart = pos + 6;
        if (text.charCodeAt(fStart) === 32 || text.charCodeAt(fStart) === 45) {
          return null;
        }
      }
      firstField = false;
      let fnl = text.indexOf('\n', fStart);
      if (fnl === -1) {
        fnl = len;
      }
      const fc0 = text.charCodeAt(fStart);
      if (fc0 === 115 && matchLit(text, fStart, fnl, 'source_id: ')) {
        if (sMask & 1) return null;
        sMask |= 1;
        const v = readStrictString(st, fStart + 11, fnl);
        if (!v) return null;
        sourceId = v;
      } else if (
        fc0 === 99 &&
        text.charCodeAt(fStart + 1) === 111 &&
        matchLit(text, fStart, fnl, 'confidence: ')
      ) {
        if (sMask & 2) return null;
        sMask |= 2;
        const v = readSourceConfidence(text, fStart + 12, fnl);
        if (v === null) return null;
        confidence = v;
      } else if (
        fc0 === 99 &&
        text.charCodeAt(fStart + 1) === 105 &&
        matchLit(text, fStart, fnl, 'citation_detail: ')
      ) {
        if (sMask & 4) return null;
        sMask |= 4;
        const v = readNullableStrictString(st, fStart + 17, fnl);
        if (v === undefined) return null;
        citationDetail = v;
      } else if (
        fc0 === 99 &&
        text.charCodeAt(fStart + 1) === 108 &&
        matchLit(text, fStart, fnl, 'claimed_date: ')
      ) {
        if (sMask & 8) return null;
        sMask |= 8;
        const v = readNullableStrictString(st, fStart + 14, fnl);
        if (v === undefined) return null;
        claimedDate = v;
      } else if (fc0 === 115 && matchLit(text, fStart, fnl, 'scan_url: ')) {
        if (sMask & 16) return null;
        sMask |= 16;
        const v = readNullableStrictString(st, fStart + 10, fnl);
        if (v === undefined) return null;
        scanUrl = v;
      } else if (fc0 === 115 && matchLit(text, fStart, fnl, 'scan_title: ')) {
        if (sMask & 32) return null;
        sMask |= 32;
        const v = readNullableStrictString(st, fStart + 12, fnl);
        if (v === undefined) return null;
        scanTitle = v;
      } else {
        return null;
      }
      pos = fnl + 1;
    }
    if ((sMask & 3) !== 3 || confidence === undefined) {
      return null;
    }
    const sItem: EventSourceRef =
      citationDetail !== undefined &&
      claimedDate === undefined &&
      scanUrl === undefined &&
      scanTitle === undefined
        ? { source_id: sourceId, confidence, citation_detail: citationDetail }
        : { source_id: sourceId, confidence };
    if (claimedDate !== undefined) sItem.claimed_date = claimedDate;
    if (citationDetail !== undefined && sItem.citation_detail === undefined) {
      sItem.citation_detail = citationDetail;
    }
    if (scanUrl !== undefined) sItem.scan_url = scanUrl;
    if (scanTitle !== undefined) sItem.scan_title = scanTitle;
    sArr.push(sItem);
  }
  if (sArr.length === 0) return null;
  st.pos = pos;
  return sArr;
}

export function tryParseCanonicalEventsYaml(rawText: string): RawEvent[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: RawEvent[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) {
      nl = len;
    }
    const id = readStrictString(st, pos + 6, nl);
    if (!id) {
      return null;
    }
    pos = nl + 1;

    let title = '';
    let scope: EventScope | undefined;
    let eventKind: EventKind | undefined;
    let category: string | null | undefined;
    let edtfDate = '';
    let placeId: string | null = null;
    let placePrecision: string | null | undefined;
    let summary = '';
    let sourceUrl: string | null | undefined;
    let photoUrl: string | null | undefined;
    let photoPlaceholderCaption: string | null | undefined;
    let participants: EventParticipant[] = [];
    let sources: EventSourceRef[] = [];
    let alternateDates: AlternateDate[] | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1; // bit 0 = id

    // Straight-line fast path for canonical EVENT_KEY_ORDER emitted by serializeEventsYaml.
    // Falls through cleanly into the general key-dispatch loop on any non-standard key or order.
    if (pos + 9 < len && text.startsWith('  title: ', pos)) {
      nl = text.indexOf('\n', pos + 9);
      if (nl === -1) nl = len;
      const vTitle = readStrictString(st, pos + 9, nl);
      if (vTitle === null) return null;
      title = vTitle;
      seen |= 2;
      pos = nl + 1;

      if (pos + 9 < len && text.startsWith('  scope: ', pos)) {
        nl = text.indexOf('\n', pos + 9);
        if (nl === -1) nl = len;
        const vScope = readEventScope(text, pos + 9, nl);
        if (vScope === null) return null;
        scope = vScope;
        seen |= 4;
        pos = nl + 1;

        if (pos + 14 < len && text.startsWith('  event_kind: ', pos)) {
          nl = text.indexOf('\n', pos + 14);
          if (nl === -1) nl = len;
          const vKind = readEventKind(text, pos + 14, nl);
          if (vKind === null) return null;
          eventKind = vKind;
          seen |= 32;
          pos = nl + 1;

          if (pos + 12 < len && text.charCodeAt(pos + 2) === 99 && text.startsWith('  category: ', pos)) {
            nl = text.indexOf('\n', pos + 12);
            if (nl === -1) nl = len;
            if (
              nl - (pos + 12) === 4 &&
              text.charCodeAt(pos + 12) === 110 &&
              text.charCodeAt(pos + 13) === 117 &&
              text.charCodeAt(pos + 14) === 108 &&
              text.charCodeAt(pos + 15) === 108
            ) {
              category = null;
            } else {
              const vCat = readCommonCategory(st, pos + 12, nl);
              if (vCat === null) return null;
              category = vCat;
            }
            seen |= 128;
            pos = nl + 1;
          }

          if (pos + 13 < len && text.charCodeAt(pos + 2) === 101 && text.startsWith('  edtf_date: ', pos)) {
            nl = text.indexOf('\n', pos + 13);
            if (nl === -1) nl = len;
            const vDate = readNullableStrictString(st, pos + 13, nl);
            if (vDate === undefined) return null;
            edtfDate = vDate ?? '';
            seen |= 64;
            pos = nl + 1;

            if (pos + 12 < len && text.charCodeAt(pos + 2) === 112 && text.startsWith('  place_id: ', pos)) {
              nl = text.indexOf('\n', pos + 12);
              if (nl === -1) nl = len;
              const vPlace = readNullableStrictString(st, pos + 12, nl);
              if (vPlace === undefined) return null;
              placeId = vPlace;
              seen |= 256;
              pos = nl + 1;

              if (pos + 11 < len && text.charCodeAt(pos + 2) === 115 && text.startsWith('  summary: ', pos)) {
                nl = text.indexOf('\n', pos + 11);
                if (nl === -1) nl = len;
                const vSummary = readNullableStrictString(st, pos + 11, nl);
                if (vSummary === undefined) return null;
                summary = vSummary ?? '';
                seen |= 8;
                pos = nl + 1;

                if (
                  pos + 15 < len &&
                  text.charCodeAt(pos + 2) === 112 &&
                  text.startsWith('  participants:', pos)
                ) {
                  nl = text.indexOf('\n', pos + 15);
                  if (nl === -1) nl = len;
                  if (pos + 15 === nl) {
                    const parsedParticipants = parseEventParticipantsBlock(st, nl + 1);
                    if (!parsedParticipants) return null;
                    participants = parsedParticipants;
                    seen |= 512;
                    pos = st.pos;
                  } else if (matchExact(text, pos + 15, nl, ' []')) {
                    participants = [];
                    seen |= 512;
                    pos = nl + 1;
                  }
                }

                if (
                  (seen & 512) !== 0 &&
                  pos + 10 < len &&
                  text.charCodeAt(pos + 2) === 115 &&
                  text.startsWith('  sources:', pos)
                ) {
                  nl = text.indexOf('\n', pos + 10);
                  if (nl === -1) nl = len;
                  if (pos + 10 === nl) {
                    const parsedSources = parseEventSourcesBlock(st, nl + 1);
                    if (!parsedSources) return null;
                    sources = parsedSources;
                    seen |= 16;
                    pos = st.pos;
                  } else if (matchExact(text, pos + 10, nl, ' []')) {
                    sources = [];
                    seen |= 16;
                    pos = nl + 1;
                  }
                }

                if (
                  (seen & 16) !== 0 &&
                  pos + 22 < len &&
                  text.charCodeAt(pos + 2) === 104 &&
                  text.startsWith('  has_primary_source: ', pos)
                ) {
                  nl = text.indexOf('\n', pos + 22);
                  if (nl === -1) nl = len;
                  const b = readBoolean(text, pos + 22, nl);
                  if (b === null) return null;
                  hasPrimarySource = b;
                  seen |= 2048;
                  pos = nl + 1;
                }

                if (
                  (pos >= len || text.charCodeAt(pos) === 45) &&
                  category !== undefined &&
                  hasPrimarySource !== undefined
                ) {
                  out.push({
                    id,
                    title,
                    scope,
                    event_kind: eventKind,
                    edtf_date: edtfDate,
                    place_id: placeId,
                    summary,
                    participants,
                    sources,
                    category,
                    has_primary_source: hasPrimarySource,
                  });
                  continue;
                }
              }
            }
          }
        }
      }
    }

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) {
        break;
      }
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) {
        return null;
      }
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) {
        return null;
      }
      nl = text.indexOf('\n', kStart);
      if (nl === -1) {
        nl = len;
      }

      if (k0 === 116 && matchLit(text, kStart, nl, 'title: ')) {
        if (seen & 2) return null;
        seen |= 2;
        const v = readStrictString(st, kStart + 7, nl);
        if (v === null) return null;
        title = v;
        pos = nl + 1;
      } else if (k0 === 115) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 99 && matchLit(text, kStart, nl, 'scope: ')) {
          if (seen & 4) return null;
          seen |= 4;
          const v = readEventScope(text, kStart + 7, nl);
          if (v === null) return null;
          scope = v;
          pos = nl + 1;
        } else if (k1 === 117 && matchLit(text, kStart, nl, 'summary: ')) {
          if (seen & 8) return null;
          seen |= 8;
          const v = readNullableStrictString(st, kStart + 9, nl);
          if (v === undefined) return null;
          summary = v ?? '';
          pos = nl + 1;
        } else if (k1 === 111 && matchLit(text, kStart, nl, 'sources:')) {
          if (seen & 16) return null;
          seen |= 16;
          if (kStart + 8 === nl) {
            const parsedSources = parseEventSourcesBlock(st, nl + 1);
            if (!parsedSources) return null;
            sources = parsedSources;
            pos = st.pos;
          } else if (matchExact(text, kStart, nl, 'sources: []')) {
            sources = [];
            pos = nl + 1;
          } else {
            return null;
          }
        } else if (k1 === 111 && matchLit(text, kStart, nl, 'source_url: ')) {
          if (seen & 4096) return null;
          seen |= 4096;
          const v = readNullableStrictString(st, kStart + 12, nl);
          if (v === undefined) return null;
          sourceUrl = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 101) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 118 && matchLit(text, kStart, nl, 'event_kind: ')) {
          if (seen & 32) return null;
          seen |= 32;
          const v = readEventKind(text, kStart + 12, nl);
          if (v === null) return null;
          eventKind = v;
          pos = nl + 1;
        } else if (k1 === 100 && matchLit(text, kStart, nl, 'edtf_date: ')) {
          if (seen & 64) return null;
          seen |= 64;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          edtfDate = v ?? '';
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 99 && matchLit(text, kStart, nl, 'category: ')) {
        if (seen & 128) return null;
        seen |= 128;
        if (matchExact(text, kStart + 10, nl, 'null')) {
          category = null;
        } else {
          const v = readCommonCategory(st, kStart + 10, nl);
          if (v === null) return null;
          category = v;
        }
        pos = nl + 1;
      } else if (k0 === 112) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 108 && matchLit(text, kStart, nl, 'place_id: ')) {
          if (seen & 256) return null;
          seen |= 256;
          const v = readNullableStrictString(st, kStart + 10, nl);
          if (v === undefined) return null;
          placeId = v;
          pos = nl + 1;
        } else if (k1 === 97 && matchLit(text, kStart, nl, 'participants:')) {
          if (seen & 512) return null;
          seen |= 512;
          if (kStart + 13 === nl) {
            const parsedParticipants = parseEventParticipantsBlock(st, nl + 1);
            if (!parsedParticipants) return null;
            participants = parsedParticipants;
            pos = st.pos;
          } else if (matchExact(text, kStart, nl, 'participants: []')) {
            participants = [];
            pos = nl + 1;
          } else {
            return null;
          }
        } else if (k1 === 108 && matchLit(text, kStart, nl, 'place_precision: ')) {
          if (seen & 8192) return null;
          seen |= 8192;
          const v = readNullableStrictString(st, kStart + 17, nl);
          if (v === undefined) return null;
          placePrecision = v;
          pos = nl + 1;
        } else if (k1 === 104 && matchLit(text, kStart, nl, 'photo_url: ')) {
          if (seen & 16384) return null;
          seen |= 16384;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          photoUrl = v;
          pos = nl + 1;
        } else if (k1 === 104 && matchLit(text, kStart, nl, 'photo_placeholder_caption: ')) {
          if (seen & 32768) return null;
          seen |= 32768;
          const v = readNullableStrictString(st, kStart + 27, nl);
          if (v === undefined) return null;
          photoPlaceholderCaption = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 97 && matchExact(text, kStart, nl, 'alternate_dates:')) {
        if (seen & 1024) return null;
        seen |= 1024;
        pos = nl + 1;
        const aArr: AlternateDate[] = [];
        while (hasFourSpaces(text, pos, len)) {
          if (text.charCodeAt(pos + 4) !== 45 || text.charCodeAt(pos + 5) !== 32) {
            return null;
          }
          let adEdtf = '';
          let adSourceId = '';
          let adNote = '';
          let aMask = 0;
          let fStart = pos + 6;
          let firstField = true;
          while (true) {
            if (!firstField) {
              if (!hasSixSpaces(text, pos, len)) {
                break;
              }
              fStart = pos + 6;
              if (text.charCodeAt(fStart) === 32 || text.charCodeAt(fStart) === 45) {
                return null;
              }
            }
            firstField = false;
            let fnl = text.indexOf('\n', fStart);
            if (fnl === -1) {
              fnl = len;
            }
            const fc0 = text.charCodeAt(fStart);
            if (fc0 === 101 && matchLit(text, fStart, fnl, 'edtf_date: ')) {
              if (aMask & 1) return null;
              aMask |= 1;
              const v = readNullableStrictString(st, fStart + 11, fnl);
              if (v === undefined) return null;
              adEdtf = v ?? '';
            } else if (fc0 === 115 && matchLit(text, fStart, fnl, 'source_id: ')) {
              if (aMask & 2) return null;
              aMask |= 2;
              const v = readStrictString(st, fStart + 11, fnl);
              if (!v) return null;
              adSourceId = v;
            } else if (fc0 === 110 && matchLit(text, fStart, fnl, 'note: ')) {
              if (aMask & 4) return null;
              aMask |= 4;
              const v = readNullableStrictString(st, fStart + 6, fnl);
              if (v === undefined) return null;
              adNote = v ?? '';
            } else {
              return null;
            }
            pos = fnl + 1;
          }
          if ((aMask & 2) === 0) return null;
          aArr.push({ edtf_date: adEdtf, source_id: adSourceId, note: adNote });
        }
        if (aArr.length === 0) return null;
        alternateDates = aArr;
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 2048) return null;
        seen |= 2048;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & (2 | 4 | 32)) !== (2 | 4 | 32) || scope === undefined || eventKind === undefined) {
      return null;
    }

    if (
      category !== undefined &&
      hasPrimarySource !== undefined &&
      placePrecision === undefined &&
      sourceUrl === undefined &&
      photoUrl === undefined &&
      photoPlaceholderCaption === undefined
    ) {
      if (alternateDates === undefined) {
        out.push({
          id,
          title,
          scope,
          event_kind: eventKind,
          edtf_date: edtfDate,
          place_id: placeId,
          summary,
          participants,
          sources,
          category,
          has_primary_source: hasPrimarySource,
        });
      } else {
        out.push({
          id,
          title,
          scope,
          event_kind: eventKind,
          edtf_date: edtfDate,
          place_id: placeId,
          summary,
          participants,
          sources,
          category,
          alternate_dates: alternateDates,
          has_primary_source: hasPrimarySource,
        });
      }
      continue;
    }

    const ev: RawEvent = {
      id,
      title,
      scope,
      event_kind: eventKind,
      edtf_date: edtfDate,
      place_id: placeId,
      summary,
      participants,
      sources,
    };
    if (category !== undefined) ev.category = category;
    if (alternateDates !== undefined) ev.alternate_dates = alternateDates;
    if (placePrecision !== undefined) ev.place_precision = placePrecision;
    if (sourceUrl !== undefined) ev.source_url = sourceUrl;
    if (photoUrl !== undefined) ev.photo_url = photoUrl;
    if (photoPlaceholderCaption !== undefined) ev.photo_placeholder_caption = photoPlaceholderCaption;
    if (hasPrimarySource !== undefined) ev.has_primary_source = hasPrimarySource;
    out.push(ev);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalPeopleYaml(rawText: string): RawPerson[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: RawPerson[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) {
      nl = len;
    }
    const id = readStrictString(st, pos + 6, nl);
    if (!id) {
      return null;
    }
    pos = nl + 1;

    let slug = '';
    let gedcomXref: string | null | undefined;
    let fullName = '';
    let givenName = '';
    let surname = '';
    let altNames: string[] = [];
    let sex = 'U';
    let isLiving = false;
    let lineageGroup = 'extended';
    let branch: string | undefined;
    let birthEdtf = '';
    let deathEdtf = '';
    let portraitUrl: string | null = null;
    let thumbUrl: string | null | undefined;
    let pronunciation: Pronunciation | null | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1; // bit 0 = id

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) {
        break;
      }
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) {
        return null;
      }
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) {
        return null;
      }
      nl = text.indexOf('\n', kStart);
      if (nl === -1) {
        nl = len;
      }

      if (k0 === 115) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 108 && matchLit(text, kStart, nl, 'slug: ')) {
          if (seen & 2) return null;
          seen |= 2;
          const v = readStrictString(st, kStart + 6, nl);
          if (!v) return null;
          slug = v;
          pos = nl + 1;
        } else if (k1 === 117 && matchLit(text, kStart, nl, 'surname: ')) {
          if (seen & 4) return null;
          seen |= 4;
          const v = readStrictString(st, kStart + 9, nl);
          if (v === null) return null;
          surname = v;
          pos = nl + 1;
        } else if (k1 === 101 && matchLit(text, kStart, nl, 'sex: ')) {
          if (seen & 8) return null;
          seen |= 8;
          const v = readCommonSex(st, kStart + 5, nl);
          if (v === null) return null;
          sex = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 102 && matchLit(text, kStart, nl, 'full_name: ')) {
        if (seen & 16) return null;
        seen |= 16;
        const v = readStrictString(st, kStart + 11, nl);
        if (v === null) return null;
        fullName = v;
        pos = nl + 1;
      } else if (k0 === 103) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 105 && matchLit(text, kStart, nl, 'given_name: ')) {
          if (seen & 32) return null;
          seen |= 32;
          const v = readStrictString(st, kStart + 12, nl);
          if (v === null) return null;
          givenName = v;
          pos = nl + 1;
        } else if (k1 === 101 && matchLit(text, kStart, nl, 'gedcom_xref: ')) {
          if (seen & 64) return null;
          seen |= 64;
          const v = readNullableStrictString(st, kStart + 13, nl);
          if (v === undefined) return null;
          gedcomXref = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 97 && matchLit(text, kStart, nl, 'alt_names:')) {
        if (seen & 128) return null;
        seen |= 128;
        if (matchExact(text, kStart, nl, 'alt_names: []')) {
          altNames = [];
          pos = nl + 1;
        } else if (kStart + 10 === nl) {
          const list = parseIndentedStringList(st, nl + 1, false);
          if (!list) return null;
          altNames = list.values;
          pos = list.nextPos;
        } else {
          return null;
        }
      } else if (k0 === 105 && matchLit(text, kStart, nl, 'is_living: ')) {
        if (seen & 256) return null;
        seen |= 256;
        const b = readBoolean(text, kStart + 11, nl);
        if (b === null) return null;
        isLiving = b;
        pos = nl + 1;
      } else if (k0 === 108 && matchLit(text, kStart, nl, 'lineage_group: ')) {
        if (seen & 512) return null;
        seen |= 512;
        const v = readCommonLineageGroup(st, kStart + 15, nl);
        if (v === null) return null;
        lineageGroup = v;
        pos = nl + 1;
      } else if (k0 === 98) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 114 && matchLit(text, kStart, nl, 'branch: ')) {
          if (seen & 1024) return null;
          seen |= 1024;
          const v = readStrictString(st, kStart + 8, nl);
          if (v === null) return null;
          branch = v;
          pos = nl + 1;
        } else if (k1 === 105 && matchLit(text, kStart, nl, 'birth_edtf: ')) {
          if (seen & 2048) return null;
          seen |= 2048;
          const v = readNullableStrictString(st, kStart + 12, nl);
          if (v === undefined) return null;
          birthEdtf = v ?? '';
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 100 && matchLit(text, kStart, nl, 'death_edtf: ')) {
        if (seen & 4096) return null;
        seen |= 4096;
        const v = readNullableStrictString(st, kStart + 12, nl);
        if (v === undefined) return null;
        deathEdtf = v ?? '';
        pos = nl + 1;
      } else if (k0 === 112) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 111 && matchLit(text, kStart, nl, 'portrait_url: ')) {
          if (seen & 8192) return null;
          seen |= 8192;
          const v = readNullableStrictString(st, kStart + 14, nl);
          if (v === undefined) return null;
          if (v !== null && !isSafeArchiveMediaRef(v)) return null;
          portraitUrl = v;
          pos = nl + 1;
        } else if (k1 === 114 && matchLit(text, kStart, nl, 'pronunciation:')) {
          if (seen & 16384) return null;
          seen |= 16384;
          if (matchExact(text, kStart, nl, 'pronunciation: null')) {
            pronunciation = null;
            pos = nl + 1;
          } else if (kStart + 14 === nl) {
            const parsedPron = parseSimplePronunciationBlock(st, nl + 1);
            if (!parsedPron) return null;
            pronunciation = parsedPron.value;
            pos = parsedPron.nextPos;
          } else {
            return null;
          }
        } else {
          return null;
        }
      } else if (k0 === 116 && matchLit(text, kStart, nl, 'thumb_url: ')) {
        if (seen & 32768) return null;
        seen |= 32768;
        const v = readNullableStrictString(st, kStart + 11, nl);
        if (v === undefined) return null;
        if (v !== null && !isSafeArchiveMediaRef(v)) return null;
        thumbUrl = v;
        pos = nl + 1;
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 65536) return null;
        seen |= 65536;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    // Required: id(1), slug(2), surname(4), full_name(16), given_name(32)
    if ((seen & (1 | 2 | 4 | 16 | 32)) !== (1 | 2 | 4 | 16 | 32)) {
      return null;
    }

    if (
      branch !== undefined &&
      hasPrimarySource !== undefined &&
      gedcomXref === undefined &&
      thumbUrl === undefined
    ) {
      if (pronunciation === undefined) {
        out.push({
          id,
          slug,
          full_name: fullName,
          given_name: givenName,
          surname,
          alt_names: altNames,
          sex,
          is_living: isLiving,
          lineage_group: lineageGroup,
          birth_edtf: birthEdtf,
          death_edtf: deathEdtf,
          portrait_url: portraitUrl,
          branch,
          has_primary_source: hasPrimarySource,
        });
      } else {
        out.push({
          id,
          slug,
          full_name: fullName,
          given_name: givenName,
          surname,
          alt_names: altNames,
          sex,
          is_living: isLiving,
          lineage_group: lineageGroup,
          birth_edtf: birthEdtf,
          death_edtf: deathEdtf,
          portrait_url: portraitUrl,
          branch,
          pronunciation,
          has_primary_source: hasPrimarySource,
        });
      }
      continue;
    }

    const person: RawPerson = {
      id,
      slug,
      full_name: fullName,
      given_name: givenName,
      surname,
      alt_names: altNames,
      sex,
      is_living: isLiving,
      lineage_group: lineageGroup,
      birth_edtf: birthEdtf,
      death_edtf: deathEdtf,
      portrait_url: portraitUrl,
    };
    if (gedcomXref !== undefined) person.gedcom_xref = gedcomXref;
    if (branch !== undefined) person.branch = branch;
    if (thumbUrl !== undefined) person.thumb_url = thumbUrl;
    if (pronunciation !== undefined) person.pronunciation = pronunciation;
    if (hasPrimarySource !== undefined) person.has_primary_source = hasPrimarySource;
    out.push(person);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalPlacesYaml(rawText: string): Place[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: Place[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) {
      nl = len;
    }
    const id = readStrictString(st, pos + 6, nl);
    if (!id) {
      return null;
    }
    pos = nl + 1;

    let slug = '';
    let name = '';
    let fullName = '';
    let placeType: PlaceType | undefined;
    let parentId: string | null = null;
    let lat = 0;
    let lng = 0;
    let summary: string | null | undefined;
    let photoUrl: string | null | undefined;
    let photoCaption: string | null | undefined;
    let pronunciation: Pronunciation | null | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1;

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) break;
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) return null;
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) return null;
      nl = text.indexOf('\n', kStart);
      if (nl === -1) nl = len;

      if (k0 === 115) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 108 && matchLit(text, kStart, nl, 'slug: ')) {
          if (seen & 2) return null;
          seen |= 2;
          const v = readStrictString(st, kStart + 6, nl);
          if (!v) return null;
          slug = v;
          pos = nl + 1;
        } else if (k1 === 117 && matchLit(text, kStart, nl, 'summary: ')) {
          if (seen & 256) return null;
          seen |= 256;
          const v = readNullableStrictString(st, kStart + 9, nl);
          if (v === undefined) return null;
          summary = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 110 && matchLit(text, kStart, nl, 'name: ')) {
        if (seen & 4) return null;
        seen |= 4;
        const v = readStrictString(st, kStart + 6, nl);
        if (!v) return null;
        name = v;
        pos = nl + 1;
      } else if (k0 === 102 && matchLit(text, kStart, nl, 'full_name: ')) {
        if (seen & 8) return null;
        seen |= 8;
        const v = readStrictString(st, kStart + 11, nl);
        if (!v) return null;
        fullName = v;
        pos = nl + 1;
      } else if (k0 === 112) {
        const k1 = text.charCodeAt(kStart + 1);
        if (k1 === 108 && matchLit(text, kStart, nl, 'place_type: ')) {
          if (seen & 16) return null;
          seen |= 16;
          const v = readPlaceType(text, kStart + 12, nl);
          if (v === null) return null;
          placeType = v;
          pos = nl + 1;
        } else if (k1 === 97 && matchLit(text, kStart, nl, 'parent_id: ')) {
          if (seen & 32) return null;
          seen |= 32;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          parentId = v;
          pos = nl + 1;
        } else if (k1 === 104 && matchLit(text, kStart, nl, 'photo_url: ')) {
          if (seen & 512) return null;
          seen |= 512;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          photoUrl = v;
          pos = nl + 1;
        } else if (k1 === 104 && matchLit(text, kStart, nl, 'photo_caption: ')) {
          if (seen & 1024) return null;
          seen |= 1024;
          const v = readNullableStrictString(st, kStart + 15, nl);
          if (v === undefined) return null;
          photoCaption = v;
          pos = nl + 1;
        } else if (k1 === 114 && matchLit(text, kStart, nl, 'pronunciation:')) {
          if (seen & 2048) return null;
          seen |= 2048;
          if (matchExact(text, kStart, nl, 'pronunciation: null')) {
            pronunciation = null;
            pos = nl + 1;
          } else if (kStart + 14 === nl) {
            const parsedPron = parseSimplePronunciationBlock(st, nl + 1);
            if (!parsedPron) return null;
            pronunciation = parsedPron.value;
            pos = parsedPron.nextPos;
          } else {
            return null;
          }
        } else {
          return null;
        }
      } else if (k0 === 108) {
        if (matchLit(text, kStart, nl, 'lat: ')) {
          if (seen & 64) return null;
          seen |= 64;
          const n = readFiniteNumber(text, kStart + 5, nl);
          if (n === null || n < -90 || n > 90) return null;
          lat = n;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'lng: ')) {
          if (seen & 128) return null;
          seen |= 128;
          const n = readFiniteNumber(text, kStart + 5, nl);
          if (n === null || n < -180 || n > 180) return null;
          lng = n;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 4096) return null;
        seen |= 4096;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & 255) !== 255 || placeType === undefined) {
      return null;
    }

    const pl: Place = {
      id,
      slug,
      name,
      full_name: fullName,
      place_type: placeType,
      parent_id: parentId,
      lat,
      lng,
    };
    if (summary !== undefined) pl.summary = summary;
    if (photoUrl !== undefined) pl.photo_url = photoUrl;
    if (photoCaption !== undefined) pl.photo_caption = photoCaption;
    if (pronunciation !== undefined) pl.pronunciation = pronunciation;
    if (hasPrimarySource !== undefined) pl.has_primary_source = hasPrimarySource;
    out.push(pl);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalSourcesYaml(rawText: string): SourceRecord[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: SourceRecord[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) nl = len;
    const id = readStrictString(st, pos + 6, nl);
    if (!id) return null;
    pos = nl + 1;

    let gedcomXref: string | null | undefined;
    let citation = '';
    let author: string | null | undefined;
    let publisher: string | null | undefined;
    let sourceType = '';
    let repository: string | null | undefined;
    let url: string | null | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1;

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) break;
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) return null;
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) return null;
      nl = text.indexOf('\n', kStart);
      if (nl === -1) nl = len;

      if (k0 === 99 && matchLit(text, kStart, nl, 'citation: ')) {
        if (seen & 2) return null;
        seen |= 2;
        const v = readStrictString(st, kStart + 10, nl);
        if (v === null) return null;
        citation = v;
        pos = nl + 1;
      } else if (k0 === 115 && matchLit(text, kStart, nl, 'source_type: ')) {
        if (seen & 4) return null;
        seen |= 4;
        const v = readStrictString(st, kStart + 13, nl);
        if (v === null) return null;
        sourceType = v;
        pos = nl + 1;
      } else if (k0 === 97 && matchLit(text, kStart, nl, 'author: ')) {
        if (seen & 8) return null;
        seen |= 8;
        const v = readNullableStrictString(st, kStart + 8, nl);
        if (v === undefined) return null;
        author = v;
        pos = nl + 1;
      } else if (k0 === 112 && matchLit(text, kStart, nl, 'publisher: ')) {
        if (seen & 16) return null;
        seen |= 16;
        const v = readNullableStrictString(st, kStart + 11, nl);
        if (v === undefined) return null;
        publisher = v;
        pos = nl + 1;
      } else if (k0 === 114 && matchLit(text, kStart, nl, 'repository: ')) {
        if (seen & 32) return null;
        seen |= 32;
        const v = readNullableStrictString(st, kStart + 12, nl);
        if (v === undefined) return null;
        repository = v;
        pos = nl + 1;
      } else if (k0 === 117 && matchLit(text, kStart, nl, 'url: ')) {
        if (seen & 64) return null;
        seen |= 64;
        const v = readNullableStrictString(st, kStart + 5, nl);
        if (v === undefined) return null;
        url = v;
        pos = nl + 1;
      } else if (k0 === 103 && matchLit(text, kStart, nl, 'gedcom_xref: ')) {
        if (seen & 128) return null;
        seen |= 128;
        const v = readNullableStrictString(st, kStart + 13, nl);
        if (v === undefined) return null;
        gedcomXref = v;
        pos = nl + 1;
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 256) return null;
        seen |= 256;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & 7) !== 7) {
      return null;
    }

    const src: SourceRecord = {
      id,
      citation,
      source_type: sourceType,
    };
    if (gedcomXref !== undefined) src.gedcom_xref = gedcomXref;
    if (author !== undefined) src.author = author;
    if (publisher !== undefined) src.publisher = publisher;
    if (repository !== undefined) src.repository = repository;
    if (url !== undefined) src.url = url;
    if (hasPrimarySource !== undefined) src.has_primary_source = hasPrimarySource;
    out.push(src);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalKinshipYaml(rawText: string): KinshipEdge[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: KinshipEdge[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- from: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 8);
    if (nl === -1) nl = len;
    const from = readStrictString(st, pos + 8, nl);
    if (!from) return null;
    pos = nl + 1;

    let to = '';
    let relation: KinshipRelation | undefined;
    let familyXref: string | null | undefined;
    let seen = 1;

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) break;
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) return null;
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) return null;
      nl = text.indexOf('\n', kStart);
      if (nl === -1) nl = len;

      if (k0 === 116 && matchLit(text, kStart, nl, 'to: ')) {
        if (seen & 2) return null;
        seen |= 2;
        const v = readStrictString(st, kStart + 4, nl);
        if (!v) return null;
        to = v;
        pos = nl + 1;
      } else if (k0 === 114 && matchLit(text, kStart, nl, 'relation: ')) {
        if (seen & 4) return null;
        seen |= 4;
        const v = readKinshipRelation(text, kStart + 10, nl);
        if (v === null) return null;
        relation = v;
        pos = nl + 1;
      } else if (k0 === 102 && matchLit(text, kStart, nl, 'family_xref: ')) {
        if (seen & 8) return null;
        seen |= 8;
        const v = readNullableStrictString(st, kStart + 13, nl);
        if (v === undefined) return null;
        familyXref = v;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & 7) !== 7 || relation === undefined) {
      return null;
    }

    const edge: KinshipEdge =
      familyXref !== undefined ? { from, to, relation, family_xref: familyXref } : { from, to, relation };
    out.push(edge);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalMediaYaml(rawText: string): MediaItem[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: MediaItem[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) nl = len;
    const id = readStrictString(st, pos + 6, nl);
    if (!id) return null;
    pos = nl + 1;

    let kind: MediaItem['kind'] | undefined;
    let sourceId: string | null | undefined;
    let page: number | null | undefined;
    let personId: string | null | undefined;
    let personIds: string[] | undefined;
    let personSlug: string | null | undefined;
    let personName: string | null | undefined;
    let eventId: string | null | undefined;
    let file = '';
    let thumbFile: string | null | undefined;
    let caption = '';
    let dateEdtf: string | null | undefined;
    let provenance: string | null | undefined;
    let mimeType: string | null | undefined;
    let durationSeconds: number | null | undefined;
    let posterUrl: string | null | undefined;
    let transcriptUrl: string | null | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1;

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) break;
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) return null;
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) return null;
      nl = text.indexOf('\n', kStart);
      if (nl === -1) nl = len;

      if (k0 === 107 && matchLit(text, kStart, nl, 'kind: ')) {
        if (seen & 2) return null;
        seen |= 2;
        const v = readMediaKind(text, kStart + 6, nl);
        if (v === null) return null;
        kind = v;
        pos = nl + 1;
      } else if (k0 === 102 && matchLit(text, kStart, nl, 'file: ')) {
        if (seen & 4) return null;
        seen |= 4;
        const v = readStrictString(st, kStart + 6, nl);
        if (!v || !isSafeArchiveMediaRef(v)) return null;
        file = v;
        pos = nl + 1;
      } else if (k0 === 99 && matchLit(text, kStart, nl, 'caption: ')) {
        if (seen & 8) return null;
        seen |= 8;
        const v = readStrictString(st, kStart + 9, nl);
        if (v === null) return null;
        caption = v;
        pos = nl + 1;
      } else if (k0 === 115 && matchLit(text, kStart, nl, 'source_id: ')) {
        if (seen & 16) return null;
        seen |= 16;
        const v = readNullableStrictString(st, kStart + 11, nl);
        if (v === undefined) return null;
        sourceId = v;
        pos = nl + 1;
      } else if (k0 === 112) {
        if (matchLit(text, kStart, nl, 'person_id: ')) {
          if (seen & 32) return null;
          seen |= 32;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          personId = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'person_ids:')) {
          if (seen & 64) return null;
          seen |= 64;
          if (matchExact(text, kStart, nl, 'person_ids: []')) {
            personIds = [];
            pos = nl + 1;
          } else if (kStart + 11 === nl) {
            const list = parseIndentedStringList(st, nl + 1, true);
            if (!list) return null;
            personIds = list.values;
            pos = list.nextPos;
          } else {
            return null;
          }
        } else if (matchLit(text, kStart, nl, 'provenance: ')) {
          if (seen & 128) return null;
          seen |= 128;
          const v = readNullableStrictString(st, kStart + 12, nl);
          if (v === undefined) return null;
          provenance = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'page: ')) {
          if (seen & 256) return null;
          seen |= 256;
          if (matchExact(text, kStart + 6, nl, 'null')) {
            page = null;
          } else {
            const n = readFiniteNumber(text, kStart + 6, nl);
            if (n === null || !Number.isInteger(n)) return null;
            page = n;
          }
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'person_slug: ')) {
          if (seen & 512) return null;
          seen |= 512;
          const v = readNullableStrictString(st, kStart + 13, nl);
          if (v === undefined) return null;
          personSlug = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'person_name: ')) {
          if (seen & 1024) return null;
          seen |= 1024;
          const v = readNullableStrictString(st, kStart + 13, nl);
          if (v === undefined) return null;
          personName = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'poster_url: ')) {
          if (seen & 2048) return null;
          seen |= 2048;
          const v = readNullableStrictString(st, kStart + 12, nl);
          if (v === undefined) return null;
          if (v !== null && (v.length === 0 || !isSafeArchiveMediaRef(v))) return null;
          posterUrl = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 101 && matchLit(text, kStart, nl, 'event_id: ')) {
        if (seen & 4096) return null;
        seen |= 4096;
        const v = readNullableStrictString(st, kStart + 10, nl);
        if (v === undefined) return null;
        eventId = v;
        pos = nl + 1;
      } else if (k0 === 100) {
        if (matchLit(text, kStart, nl, 'date_edtf: ')) {
          if (seen & 8192) return null;
          seen |= 8192;
          const v = readNullableStrictString(st, kStart + 11, nl);
          if (v === undefined) return null;
          dateEdtf = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'duration_seconds: ')) {
          if (seen & 16384) return null;
          seen |= 16384;
          if (matchExact(text, kStart + 18, nl, 'null')) {
            durationSeconds = null;
          } else {
            const n = readFiniteNumber(text, kStart + 18, nl);
            if (n === null || n < 0) return null;
            durationSeconds = n;
          }
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 109 && matchLit(text, kStart, nl, 'mime_type: ')) {
        if (seen & 32768) return null;
        seen |= 32768;
        const v = readNullableStrictString(st, kStart + 11, nl);
        if (v === undefined || (v !== null && v.length === 0)) return null;
        mimeType = v;
        pos = nl + 1;
      } else if (k0 === 116) {
        if (matchLit(text, kStart, nl, 'thumb_file: ')) {
          if (seen & 65536) return null;
          seen |= 65536;
          const v = readNullableStrictString(st, kStart + 12, nl);
          if (v === undefined) return null;
          if (v !== null && !isSafeArchiveMediaRef(v)) return null;
          thumbFile = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'transcript_url: ')) {
          if (seen & 131072) return null;
          seen |= 131072;
          const v = readNullableStrictString(st, kStart + 16, nl);
          if (v === undefined || (v !== null && v.length === 0)) return null;
          transcriptUrl = v;
          pos = nl + 1;
        } else {
          return null;
        }
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 262144) return null;
        seen |= 262144;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & 15) !== 15 || kind === undefined) {
      return null;
    }

    const item: MediaItem = { id, kind, file, caption };
    if (sourceId !== undefined) item.source_id = sourceId;
    if (page !== undefined) item.page = page;
    if (personId !== undefined) item.person_id = personId;
    if (personIds !== undefined) item.person_ids = personIds;
    if (personSlug !== undefined) item.person_slug = personSlug;
    if (personName !== undefined) item.person_name = personName;
    if (eventId !== undefined) item.event_id = eventId;
    if (thumbFile !== undefined) item.thumb_file = thumbFile;
    if (dateEdtf !== undefined) item.date_edtf = dateEdtf;
    if (provenance !== undefined) item.provenance = provenance;
    if (mimeType !== undefined) item.mime_type = mimeType;
    if (durationSeconds !== undefined) item.duration_seconds = durationSeconds;
    if (posterUrl !== undefined) item.poster_url = posterUrl;
    if (transcriptUrl !== undefined) item.transcript_url = transcriptUrl;
    if (hasPrimarySource !== undefined) item.has_primary_source = hasPrimarySource;
    out.push(item);
  }

  return markCanonicalVerified(out);
}

export function tryParseCanonicalNarrativesYaml(rawText: string): Narrative[] | null {
  const st = initCanonicalScan(rawText);
  if (!st) {
    return null;
  }
  const text = st.text;
  const len = st.len;
  const out: Narrative[] = [];
  let pos = 0;

  while (pos < len) {
    if (!matchLit(text, pos, len, '- id: ')) {
      return null;
    }
    let nl = text.indexOf('\n', pos + 6);
    if (nl === -1) nl = len;
    const id = readStrictString(st, pos + 6, nl);
    if (!id) return null;
    pos = nl + 1;

    let slug = '';
    let kind: NarrativeKind | undefined;
    let subjectPersonId: string | undefined;
    let title = '';
    let summary: string | undefined;
    let bodyMd = '';
    let dateEdtf: string | null | undefined;
    let personIds: string[] = [];
    let placeIds: string[] = [];
    let eventIds: string[] = [];
    let sourceIds: string[] = [];
    let updatedAt: string | undefined;
    let hasPrimarySource: boolean | undefined;
    let seen = 1;

    while (pos < len) {
      const ch0 = text.charCodeAt(pos);
      if (ch0 === 45) break;
      if (ch0 !== 32 || text.charCodeAt(pos + 1) !== 32) return null;
      const kStart = pos + 2;
      const k0 = text.charCodeAt(kStart);
      if (k0 === 32 || k0 === 45) return null;
      nl = text.indexOf('\n', kStart);
      if (nl === -1) nl = len;

      if (k0 === 115) {
        if (matchLit(text, kStart, nl, 'slug: ')) {
          if (seen & 2) return null;
          seen |= 2;
          const v = readStrictString(st, kStart + 6, nl);
          if (!v) return null;
          slug = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'subject_person_id: ')) {
          if (seen & 16) return null;
          seen |= 16;
          const v = readStrictString(st, kStart + 19, nl);
          if (!v) return null;
          subjectPersonId = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'summary: ')) {
          if (seen & 32) return null;
          seen |= 32;
          const v = readStrictString(st, kStart + 9, nl);
          if (v === null) return null;
          summary = v;
          pos = nl + 1;
        } else if (matchLit(text, kStart, nl, 'source_ids:')) {
          if (seen & 64) return null;
          seen |= 64;
          if (matchExact(text, kStart, nl, 'source_ids: []')) {
            sourceIds = [];
            pos = nl + 1;
          } else if (kStart + 11 === nl) {
            const list = parseIndentedStringList(st, nl + 1, true);
            if (!list) return null;
            sourceIds = list.values;
            pos = list.nextPos;
          } else {
            return null;
          }
        } else {
          return null;
        }
      } else if (k0 === 107 && matchLit(text, kStart, nl, 'kind: ')) {
        if (seen & 128) return null;
        seen |= 128;
        const v = readNarrativeKind(text, kStart + 6, nl);
        if (v === null) return null;
        kind = v;
        pos = nl + 1;
      } else if (k0 === 116 && matchLit(text, kStart, nl, 'title: ')) {
        if (seen & 4) return null;
        seen |= 4;
        const v = readStrictString(st, kStart + 7, nl);
        if (!v) return null;
        title = v;
        pos = nl + 1;
      } else if (k0 === 98 && matchLit(text, kStart, nl, 'body_md: ')) {
        if (seen & 8) return null;
        seen |= 8;
        const v = readStrictString(st, kStart + 9, nl);
        if (v === null) return null;
        bodyMd = v;
        pos = nl + 1;
      } else if (k0 === 100 && matchLit(text, kStart, nl, 'date_edtf: ')) {
        if (seen & 256) return null;
        seen |= 256;
        const v = readNullableStrictString(st, kStart + 11, nl);
        if (v === undefined) return null;
        dateEdtf = v;
        pos = nl + 1;
      } else if (k0 === 112) {
        if (matchLit(text, kStart, nl, 'person_ids:')) {
          if (seen & 512) return null;
          seen |= 512;
          if (matchExact(text, kStart, nl, 'person_ids: []')) {
            personIds = [];
            pos = nl + 1;
          } else if (kStart + 11 === nl) {
            const list = parseIndentedStringList(st, nl + 1, true);
            if (!list) return null;
            personIds = list.values;
            pos = list.nextPos;
          } else {
            return null;
          }
        } else if (matchLit(text, kStart, nl, 'place_ids:')) {
          if (seen & 1024) return null;
          seen |= 1024;
          if (matchExact(text, kStart, nl, 'place_ids: []')) {
            placeIds = [];
            pos = nl + 1;
          } else if (kStart + 10 === nl) {
            const list = parseIndentedStringList(st, nl + 1, true);
            if (!list) return null;
            placeIds = list.values;
            pos = list.nextPos;
          } else {
            return null;
          }
        } else {
          return null;
        }
      } else if (k0 === 101 && matchLit(text, kStart, nl, 'event_ids:')) {
        if (seen & 2048) return null;
        seen |= 2048;
        if (matchExact(text, kStart, nl, 'event_ids: []')) {
          eventIds = [];
          pos = nl + 1;
        } else if (kStart + 10 === nl) {
          const list = parseIndentedStringList(st, nl + 1, true);
          if (!list) return null;
          eventIds = list.values;
          pos = list.nextPos;
        } else {
          return null;
        }
      } else if (k0 === 117 && matchLit(text, kStart, nl, 'updated_at: ')) {
        if (seen & 4096) return null;
        seen |= 4096;
        const v = readStrictString(st, kStart + 12, nl);
        if (v === null) return null;
        updatedAt = v;
        pos = nl + 1;
      } else if (k0 === 104 && matchLit(text, kStart, nl, 'has_primary_source: ')) {
        if (seen & 8192) return null;
        seen |= 8192;
        const b = readBoolean(text, kStart + 20, nl);
        if (b === null) return null;
        hasPrimarySource = b;
        pos = nl + 1;
      } else {
        return null;
      }
    }

    if ((seen & 15) !== 15) {
      return null;
    }

    const nar: Narrative = {
      id,
      slug,
      title,
      body_md: bodyMd,
      person_ids: personIds,
      place_ids: placeIds,
      event_ids: eventIds,
      source_ids: sourceIds,
    };
    if (kind !== undefined) nar.kind = kind;
    if (subjectPersonId !== undefined) nar.subject_person_id = subjectPersonId;
    if (summary !== undefined) nar.summary = summary;
    if (dateEdtf !== undefined) nar.date_edtf = dateEdtf;
    if (updatedAt !== undefined) nar.updated_at = updatedAt;
    if (hasPrimarySource !== undefined) nar.has_primary_source = hasPrimarySource;
    out.push(nar);
  }

  return markCanonicalVerified(out);
}
