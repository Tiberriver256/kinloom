import type { ParsedInlineMediaStrip, Person, Place, Pronunciation } from '@kinloom/core';
import { parseInlineMediaStripLine, resolvePlacePronunciation } from '@kinloom/core';

export type MarkdownBlock =
  | { kind: 'heading'; level: 3 | 4; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'blockquote'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'media_strip'; strip: ParsedInlineMediaStrip };

export type AutoEntityTarget =
  { kind: 'person'; key: string; person: Person } | { kind: 'place'; key: string; place: Place };

export interface InlineEntityRenderContext {
  peopleById?: ReadonlyMap<string, Person> | undefined;
  placesById?: ReadonlyMap<string, Place> | undefined;
  pronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  baseUrl?: string | undefined;
  autoRegex: RegExp | null;
  autoTargetsByText: ReadonlyMap<string, AutoEntityTarget>;
}

const SAFE_LINK_PATTERN = /^(https?:\/\/|\/(?!\/))/i;

const INLINE_MARKDOWN_TOKEN_TEMPLATE =
  /(\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\[\^([A-Za-z0-9._:-]+)(?:\|([A-Za-z0-9._:-]+))?\]|\[\[(person|place):([A-Za-z0-9._:-]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*]+)\*|_([^_]+)_(?!\w))/g;

const ASCII_WORD_CHAR_RE = /\w/;

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const inlineTokenRegexPool: RegExp[] = [];

const NO_PRONUNCIATIONS: Readonly<Record<string, Pronunciation>> = Object.freeze({});

interface CachedPlacePronunciations {
  readonly size: number;
  readonly resolvedEntries: readonly (readonly [id: string, entry: Pronunciation])[];
  readonly idsByPredicate: WeakMap<(entry: Pronunciation | null) => boolean, readonly string[]>;
}

const pronouncedPlacesCache = new WeakMap<
  ReadonlyMap<string, Place>,
  WeakMap<Readonly<Record<string, Pronunciation>>, CachedPlacePronunciations>
>();

function getPronouncedPlaceIds(
  placesById: ReadonlyMap<string, Place>,
  pronunciations: Readonly<Record<string, Pronunciation>> | undefined,
  hasPronunciation: (entry: Pronunciation | null) => boolean
): readonly string[] {
  const lexiconKey = pronunciations ?? NO_PRONUNCIATIONS;
  let byLexicon = pronouncedPlacesCache.get(placesById);
  if (!byLexicon) {
    byLexicon = new WeakMap();
    pronouncedPlacesCache.set(placesById, byLexicon);
  }

  let cached = byLexicon.get(lexiconKey);
  if (!cached || cached.size !== placesById.size) {
    const resolvedEntries: (readonly [id: string, entry: Pronunciation])[] = [];
    for (const [id, place] of placesById) {
      const resolved = resolvePlacePronunciation(place, pronunciations);
      if (resolved !== null) {
        resolvedEntries.push([id, resolved]);
      }
    }
    cached = {
      size: placesById.size,
      resolvedEntries,
      idsByPredicate: new WeakMap(),
    };
    byLexicon.set(lexiconKey, cached);
  }

  let ids = cached.idsByPredicate.get(hasPronunciation);
  if (!ids) {
    if (cached.resolvedEntries.length < placesById.size && hasPronunciation(null)) {
      ids = Array.from(placesById.keys());
    } else {
      const matching: string[] = [];
      for (const [id, entry] of cached.resolvedEntries) {
        if (hasPronunciation(entry)) {
          matching.push(id);
        }
      }
      ids = matching;
    }
    cached.idsByPredicate.set(hasPronunciation, ids);
  }
  return ids;
}

export function createInlineMarkdownTokenRegex(): RegExp {
  return new RegExp(INLINE_MARKDOWN_TOKEN_TEMPLATE.source, 'g');
}

export function acquireInlineMarkdownTokenRegex(): RegExp {
  const tokenRe = inlineTokenRegexPool.pop() ?? createInlineMarkdownTokenRegex();
  tokenRe.lastIndex = 0;
  return tokenRe;
}

export function releaseInlineMarkdownTokenRegex(tokenRe: RegExp): void {
  tokenRe.lastIndex = 0;
  inlineTokenRegexPool.push(tokenRe);
}

export function nextInlineMarkdownToken(tokenRe: RegExp, text: string): RegExpExecArray | null {
  let match = tokenRe.exec(text);
  while (match !== null) {
    // Reject underscore-italics immediately preceded by an ASCII word character (Safari < 16.4 lacks lookbehind).
    if (match[13] !== undefined && match.index > 0 && ASCII_WORD_CHAR_RE.test(text.charAt(match.index - 1))) {
      tokenRe.lastIndex = match.index + 1;
      match = tokenRe.exec(text);
      continue;
    }
    return match;
  }
  return null;
}

export function isSafeLinkHref(href: string): boolean {
  return SAFE_LINK_PATTERN.test(href.trim());
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildEntityRenderContext(params: {
  peopleById?: ReadonlyMap<string, Person> | undefined;
  placesById?: ReadonlyMap<string, Place> | undefined;
  pronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
  linkedPersonIds?: readonly string[] | undefined;
  linkedPlaceIds?: readonly string[] | undefined;
  subjectPersonId?: string | undefined;
  baseUrl?: string | undefined;
  hasPronunciation: (entry: Pronunciation | null) => boolean;
}): InlineEntityRenderContext | undefined {
  const {
    peopleById,
    placesById,
    pronunciations,
    linkedPersonIds,
    linkedPlaceIds,
    subjectPersonId,
    baseUrl,
    hasPronunciation,
  } = params;
  if (!peopleById && !placesById) {
    return undefined;
  }

  const candidates: { text: string; target: AutoEntityTarget }[] = [];
  const seenText = new Set<string>();

  const addCandidate = (rawText: string | undefined, target: AutoEntityTarget): void => {
    const trimmed = rawText?.trim();
    if (!trimmed || trimmed.length < 2) {
      return;
    }
    if (seenText.has(trimmed)) {
      return;
    }
    seenText.add(trimmed);
    candidates.push({ text: trimmed, target });
  };

  if (placesById) {
    const candidatePlaceIds = new Set<string>(linkedPlaceIds ?? []);
    for (const id of getPronouncedPlaceIds(placesById, pronunciations, hasPronunciation)) {
      candidatePlaceIds.add(id);
    }
    for (const id of candidatePlaceIds) {
      const place = placesById.get(id);
      if (!place) {
        continue;
      }
      const target: AutoEntityTarget = { kind: 'place', key: `place:${place.id}`, place };
      addCandidate(place.full_name, target);
      addCandidate(place.name, target);
    }
  }

  if (peopleById && linkedPersonIds) {
    for (const id of linkedPersonIds) {
      if (subjectPersonId && id === subjectPersonId) {
        continue;
      }
      const person = peopleById.get(id);
      if (!person || person.is_living || person.full_name === 'Living') {
        continue;
      }
      const target: AutoEntityTarget = { kind: 'person', key: `person:${person.id}`, person };
      addCandidate(person.full_name, target);
    }
  }

  candidates.sort((a, b) => b.text.length - a.text.length);

  const autoTargetsByText = new Map<string, AutoEntityTarget>();
  for (const item of candidates) {
    autoTargetsByText.set(item.text, item.target);
  }

  const autoRegex =
    candidates.length > 0
      ? new RegExp(
          `(^|[^\\p{L}\\p{N}_])(${candidates.map((c) => escapeRegExp(c.text)).join('|')})(?![\\p{L}\\p{N}_])`,
          'gu'
        )
      : null;

  return {
    peopleById,
    placesById,
    pronunciations,
    baseUrl,
    autoRegex,
    autoTargetsByText,
  };
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const mediaStrip = parseInlineMediaStripLine(trimmed);
    if (mediaStrip) {
      blocks.push({ kind: 'media_strip', strip: mediaStrip });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length <= 2 ? 3 : 4;
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', text: quoteLines.join(' ').trim() });
      continue;
    }

    const unorderedMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (unorderedMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemMatch = /^[-*]\s+(.+)$/.exec((lines[i] ?? '').trim());
        if (!itemMatch?.[1]) {
          break;
        }
        items.push(itemMatch[1].trim());
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    const orderedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (orderedMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemMatch = /^\d+\.\s+(.+)$/.exec((lines[i] ?? '').trim());
        if (!itemMatch?.[1]) {
          break;
        }
        items.push(itemMatch[1].trim());
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const line = (lines[i] ?? '').trim();
      if (
        !line ||
        parseInlineMediaStripLine(line) !== null ||
        /^(#{1,6})\s+/.test(line) ||
        line.startsWith('>') ||
        /^[-*]\s+/.test(line) ||
        /^\d+\.\s+/.test(line)
      ) {
        break;
      }
      paragraphLines.push(line);
      i += 1;
    }
    if (paragraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paragraphLines.join(' ') });
    }
  }

  return blocks;
}

function formatSingleEdtfDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '?';
  }
  const approx = trimmed.includes('~');
  const cleaned = trimmed.replaceAll('~', '').replaceAll('?', '').trim();
  const prefix = approx ? 'c. ' : '';

  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
  if (ymd?.[1] && ymd[2] && ymd[3]) {
    const year = ymd[1];
    const monthIdx = Number.parseInt(ymd[2], 10) - 1;
    const day = Number.parseInt(ymd[3], 10);
    const monthName = SHORT_MONTH_NAMES[monthIdx];
    if (monthName && day >= 1 && day <= 31) {
      return `${prefix}${monthName} ${day}, ${year}`;
    }
  }

  const ym = /^(\d{4})-(\d{2})$/.exec(cleaned);
  if (ym?.[1] && ym[2]) {
    const year = ym[1];
    const monthIdx = Number.parseInt(ym[2], 10) - 1;
    const monthName = SHORT_MONTH_NAMES[monthIdx];
    if (monthName) {
      return `${prefix}${monthName} ${year}`;
    }
  }

  return `${prefix}${cleaned || '?'}`;
}

export function formatNarrativeDateSpan(dateSpan?: string | null): string | null {
  if (!dateSpan) {
    return null;
  }
  const trimmed = dateSpan.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.includes('/')) {
    const [startRaw, endRaw] = trimmed.split('/', 2);
    const start = formatSingleEdtfDate(startRaw ?? '');
    const end = formatSingleEdtfDate(endRaw ?? '');
    if (/^\d{4}$/.test(start) && /^\d{4}$/.test(end)) {
      return `${start}–${end}`;
    }
    return `${start} — ${end}`;
  }
  return formatSingleEdtfDate(trimmed);
}

function extractInlinePlainText(
  text: string,
  peopleById?: ReadonlyMap<string, Person>,
  placesById?: ReadonlyMap<string, Place>
): string {
  const tokenRe = acquireInlineMarkdownTokenRegex();
  try {
    let out = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null = nextInlineMarkdownToken(tokenRe, text);

    while (match !== null) {
      if (match.index > lastIndex) {
        out += text.slice(lastIndex, match.index);
      }

      if (match[2] !== undefined || match[3] !== undefined) {
        out += extractInlinePlainText(match[2] ?? match[3] ?? '', peopleById, placesById);
      } else if (match[4] !== undefined) {
        out += match[4];
      } else if (match[5] !== undefined) {
        // Footnote citation marker is excluded from canonical prose text.
      } else if (match[7] !== undefined && match[8] !== undefined) {
        const entityKind = match[7] as 'person' | 'place';
        const entityId = match[8];
        const explicitLabel = match[9]?.trim() || undefined;
        if (entityKind === 'person') {
          const person = peopleById?.get(entityId);
          if (person) {
            out +=
              person.is_living || person.full_name === 'Living'
                ? 'Living'
                : (explicitLabel ?? person.full_name);
          } else {
            out += explicitLabel ?? entityId;
          }
        } else {
          const place = placesById?.get(entityId);
          out += place ? (explicitLabel ?? place.name) : (explicitLabel ?? entityId);
        }
      } else if (match[10] !== undefined && match[11] !== undefined) {
        out += match[10];
      } else if (match[12] !== undefined || match[13] !== undefined) {
        out += extractInlinePlainText(match[12] ?? match[13] ?? '', peopleById, placesById);
      } else {
        out += match[0];
      }

      lastIndex = match.index + match[0].length;
      match = nextInlineMarkdownToken(tokenRe, text);
    }

    if (lastIndex < text.length) {
      out += text.slice(lastIndex);
    }
    return out;
  } finally {
    releaseInlineMarkdownTokenRegex(tokenRe);
  }
}

/**
 * Projects Kinloom archival Markdown into canonical plain prose matching the exact
 * character sequence rendered by `ArchivalMarkdown` (excluding footnote superscript triggers).
 */
export function extractArchivalMarkdownPlainText(
  markdown: string,
  options?: {
    readonly peopleById?: ReadonlyMap<string, Person> | undefined;
    readonly placesById?: ReadonlyMap<string, Place> | undefined;
  }
): string {
  const blocks = parseMarkdownBlocks(markdown);
  const blockTexts: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'media_strip') {
      continue;
    }
    if (block.kind === 'list') {
      for (const item of block.items) {
        blockTexts.push(extractInlinePlainText(item, options?.peopleById, options?.placesById));
      }
    } else {
      blockTexts.push(extractInlinePlainText(block.text, options?.peopleById, options?.placesById));
    }
  }
  return blockTexts.join('\n');
}
