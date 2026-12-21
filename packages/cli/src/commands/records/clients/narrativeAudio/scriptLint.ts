import {
  CHIRP_MAX_NOTES_PER_CHUNK,
  countWords,
  NOTES_MARKER,
  speakDates,
  speakNumbers,
  splitScript,
} from './script.js';

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';

export const CHIRP_SENTENCE_WARN_BYTES = 350;
export const CHIRP_SENTENCE_ERROR_BYTES = 400;
export const CHIRP_NOTES_WARN_COUNT = 6;

/**
 * IPA symbols outside Google Cloud TTS `en-US-Chirp3-HD-*` General American phoneme support.
 * Passing these in `customPronunciations` triggers HTTP 400 from Cloud TTS.
 */
export const NON_EN_US_CHIRP_IPA_SYMBOLS: ReadonlySet<string> = new Set([
  'ø',
  'œ',
  'y',
  'ʉ',
  'ɵ',
  'ɕ',
  'ɧ',
  'ʋ',
  'χ',
  'ɣ',
  'ʁ',
  'ɲ',
  'ʎ',
  'ç',
  'x',
  'ʏ',
  'ɶ',
  'ɤ',
  'ɯ',
  'ɨ',
  'β',
  'ɸ',
  'ʀ',
  'ɽ',
  'ɭ',
  'ɳ',
  'ʈ',
  'ɖ',
  'ʂ',
  'ʐ',
  'ʑ',
  'ʝ',
  'ɟ',
  'q',
  'ɢ',
  'ɴ',
  'ħ',
  'ʕ',
]);

export interface ScriptLintResult {
  readonly sections: readonly string[];
  readonly notes: readonly string[];
  readonly wordCount: number;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findNonEnUsChirpIpaSymbols(ipa: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const ch of ipa) {
    if (NON_EN_US_CHIRP_IPA_SYMBOLS.has(ch) && !seen.has(ch)) {
      seen.add(ch);
      found.push(ch);
    }
  }
  return found;
}

function formatSentencePreview(sentence: string): string {
  return `${sentence.slice(0, 77)}...`;
}

function lintChirpSentenceLengths(
  scriptLabel: string,
  text: string
): { readonly errors: string[]; readonly warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);

  let sentenceParts: string[] = [];
  let sentenceStartLine = 0;
  let inNotes = false;
  let notesHeadingLine = 0;
  let notesBulletCount = 0;

  const flushSentence = (): void => {
    if (sentenceParts.length === 0) {
      return;
    }
    const sentence = sentenceParts.join(' ').trim();
    const startLine = sentenceStartLine;
    sentenceParts = [];
    sentenceStartLine = 0;
    const byteLen = Buffer.byteLength(sentence, 'utf8');
    if (byteLen > CHIRP_SENTENCE_ERROR_BYTES) {
      errors.push(
        `${scriptLabel}:${startLine}: Chirp 3 HD sentence too long (${byteLen} UTF-8 bytes after spoken normalization > ${CHIRP_SENTENCE_ERROR_BYTES}; split at a clause boundary with a period): ${formatSentencePreview(sentence)}`
      );
    } else if (byteLen > CHIRP_SENTENCE_WARN_BYTES) {
      warnings.push(
        `${scriptLabel}:${startLine}: Chirp 3 HD sentence near byte limit (${byteLen} UTF-8 bytes after spoken normalization > ${CHIRP_SENTENCE_WARN_BYTES}; consider splitting at a clause boundary): ${formatSentencePreview(sentence)}`
      );
    }
  };

  for (const [idx, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushSentence();
      continue;
    }
    if (trimmed === NOTES_MARKER) {
      flushSentence();
      inNotes = true;
      notesHeadingLine = idx + 1;
      continue;
    }
    if (trimmed.startsWith('#')) {
      flushSentence();
      continue;
    }
    const isBullet = /^[-*]\s+/.test(trimmed);
    if (isBullet) {
      flushSentence();
    }
    const cleaned = isBullet ? trimmed.replace(/^[-*]\s+/, '') : trimmed;
    if (inNotes) {
      notesBulletCount += 1;
      if (!/[.!?]["')\]]*$/.test(cleaned)) {
        warnings.push(
          `${scriptLabel}:${idx + 1}: Editor's note bullet lacks terminal punctuation (add a period so Chirp 3 HD pauses cleanly between notes): ${cleaned.slice(0, 77)}`
        );
      }
    }
    const spoken = speakNumbers(speakDates(cleaned));
    const segments = spoken.split(/(?<=[.!?])\s+/);
    for (const seg of segments) {
      if (sentenceParts.length === 0) {
        sentenceStartLine = idx + 1;
      }
      sentenceParts.push(seg);
      if (/[.!?]$/.test(seg)) {
        flushSentence();
      }
    }
  }
  flushSentence();

  if (notesBulletCount > CHIRP_NOTES_WARN_COUNT) {
    warnings.push(
      `${scriptLabel}:${notesHeadingLine}: ${NOTES_MARKER} has ${notesBulletCount} bullet lines (> ${CHIRP_NOTES_WARN_COUNT}); Chirp 3 HD synthesis auto-chunks notes in groups of ${CHIRP_MAX_NOTES_PER_CHUNK}`
    );
  }

  return { errors, warnings };
}

export function lintNarrativeScript(
  scriptLabel: string,
  text: string,
  names?: Readonly<Record<string, string>>
): ScriptLintResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const patterns: readonly (readonly [string, RegExp])[] = [
    ["day-before-month date (write 'May ninth, 1766')", new RegExp(`\\b\\d{1,2} (${MONTHS})\\b`)],
    ["numeric month-day date (write 'May ninth')", new RegExp(`\\b(${MONTHS}) \\d{1,2}\\b(?!\\d)`)],
    ["currency symbol (write '470 pounds')", /[£$]/],
    ['s./d. money abbreviation', /\b\d+[sd]\./],
    ['citation remnant', /\b(Lib\.|Vol\.|pp?\.\s*\d|DB \d|FHL|Book \d+)/],
    ["slash (write 'or')", /\S\/\S/],
    ['comma-grouped number (Chirp pauses on commas; spell out in words)', /\b\d{1,3}(?:,\d{3})+\b/],
    ['abbreviation to spell out', /\b(ca\.|b\.|d\.|decd|Co\.|Jr\.|Sr\.|Capt\.|U\.S\.|No\.)(?=\s|$)/],
    ['markdown emphasis or link', /[*_`]|\]\(/],
    ['quotation mark', /["\u201c\u201d]/],
  ];

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;
    for (const [label, rx] of patterns) {
      if (rx.test(line)) {
        problems.push(`${scriptLabel}:${i + 1}: ${label}: ${line.trim().slice(0, 100)}`);
      }
    }
  }

  const chirpLengthChecks = lintChirpSentenceLengths(scriptLabel, text);
  problems.push(...chirpLengthChecks.errors);
  warnings.push(...chirpLengthChecks.warnings);

  if (!text.includes(NOTES_MARKER)) {
    problems.push(`no '${NOTES_MARKER}' section (fine only if there are no notes)`);
  }

  if (names) {
    for (const [k, v] of Object.entries(names)) {
      const rx = new RegExp(`(?<!\\w)${escapeRegExp(k)}(?!\\w)`);
      if (!rx.test(text)) {
        problems.push(`names: '${k}' does not appear in the script`);
      }
      if (!(v.startsWith('/') && v.endsWith('/'))) {
        problems.push(`names: '${k}' value is not /IPA/ in slashes: ${v}`);
      } else {
        const invalidSymbols = findNonEnUsChirpIpaSymbols(v.slice(1, -1));
        if (invalidSymbols.length > 0) {
          problems.push(
            `names: '${k}' has non-en-US Chirp 3 HD IPA symbol(s) (${invalidSymbols.join(', ')}) in ${v}`
          );
        }
      }
    }
  }

  const { sections, notes } = splitScript(text);
  return {
    sections,
    notes,
    wordCount: countWords(text),
    problems,
    warnings,
  };
}
