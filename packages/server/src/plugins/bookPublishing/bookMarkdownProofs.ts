import {
  type ParsedInlineMediaStrip,
  parseInlineMediaStripLine,
  stripInlineMediaStripDirectives,
} from '@kinloom/core';
import { hasBalancedParens, softWrapLongArchivalTokens, stripRawArchivalJargon } from './bookArchivalText.js';
import { escapeHtml, typographize } from './bookTypography.js';

export function stripMarkdownLinksAndImages(input: string): string {
  const firstBracket = input.indexOf('[');
  if (firstBracket === -1) {
    return input;
  }
  let out = '';
  let lastCopied = 0;
  let i = firstBracket > 0 && input.charCodeAt(firstBracket - 1) === 33 ? firstBracket - 1 : firstBracket;
  const len = input.length;
  while (i < len) {
    const ch = input.charCodeAt(i);
    const isImage = ch === 33 /* '!' */ && i + 1 < len && input.charCodeAt(i + 1) === 91 /* '[' */;
    const openBracket = isImage ? i + 1 : ch === 91 /* '[' */ ? i : -1;
    if (openBracket === -1) {
      const nextBracket = input.indexOf('[', i + 1);
      if (nextBracket === -1) {
        break;
      }
      i = nextBracket > 0 && input.charCodeAt(nextBracket - 1) === 33 ? nextBracket - 1 : nextBracket;
      continue;
    }
    const closeBracket = input.indexOf(']', openBracket + 1);
    if (closeBracket === -1) {
      break;
    }
    if (input.charCodeAt(closeBracket + 1) === 40 /* '(' */) {
      const closeParen = input.indexOf(')', closeBracket + 2);
      if (closeParen === -1) {
        break;
      }
      const labelLen = closeBracket - (openBracket + 1);
      if (isImage || labelLen > 0) {
        out += input.slice(lastCopied, i);
        if (labelLen > 0) {
          out += input.slice(openBracket + 1, closeBracket);
        }
        i = closeParen + 1;
        lastCopied = i;
        continue;
      }
    }
    const nextBracket = input.indexOf('[', openBracket + 1);
    if (nextBracket === -1) {
      break;
    }
    i = nextBracket > 0 && input.charCodeAt(nextBracket - 1) === 33 ? nextBracket - 1 : nextBracket;
  }
  if (lastCopied === 0) {
    return input;
  }
  return lastCopied < len ? out + input.slice(lastCopied) : out;
}

export function stripMarkdownToPlain(md: string): string {
  return typographize(
    stripMarkdownLinksAndImages(stripInlineMediaStripDirectives(md))
      .replaceAll(/\[\^[^\]]+\]/g, '')
      .replaceAll(/\[src_[A-Za-z0-9_|-]+\]/g, '')
      .replaceAll(/^#{1,6}\s+/gm, '')
      .replaceAll(/^>\s?/gm, '')
      .replaceAll(/[*_`~]/g, '')
      .replaceAll(/\r?\n{2,}/g, '\n\n')
      .trim()
  );
}

/**
 * Renders Markdown narrative prose into continuous, un-broken archival HTML paragraphs
 * (preserving bold/italic emphasis, set-off blockquotes, and unwrapping hard single-line breaks).
 */
export interface InlineProofToken {
  readonly sourceId: string;
  readonly mediaId?: string | undefined;
  readonly footnoteNum?: number | undefined;
}

export interface RenderedNarrativeBlock {
  readonly kind: 'heading' | 'paragraph' | 'blockquote';
  readonly html: string;
  readonly plainText: string;
  readonly proofRefs: readonly InlineProofToken[];
  readonly inlineMediaStrips?: readonly ParsedInlineMediaStrip[] | undefined;
}

/**
 * Formats an archival proof exhibit caption for inline print placement:
 * strips internal stitching/redaction production boilerplate and trims cleanly
 * at a natural sentence or clause boundary so captions stay crisp (2–3 lines).
 */
export function formatInlineProofCaption(caption: string, maxChars = 340): string {
  const cleaned = softWrapLongArchivalTokens(
    typographize(
      stripRawArchivalJargon(
        caption
          .replace(/\s*Stitched header[^.]*\.?/gi, '')
          .replace(/\s*Unrelated neighbor rows[^.]*\.?/gi, '')
          .replace(/\s*Names of potentially living[^.]*\.?/gi, '')
          .replace(/\s*Living children[^.]*\.?/gi, '')
          .replace(/;\s*line\s+\d+\s+redacted[^.]*\.?/gi, '.')
          .replace(/;\s*younger children[^.]*\.?/gi, '.')
          .replace(/;\s*all subjects confirmed deceased/gi, '')
          .replace(/,\s*direct NARA catalog scan\b/gi, '')
          .replace(/\s*\(Find a Grave Memorial[^)]+\)/gi, '')
          // Convert numeric page/line/year ranges to en-dashes while preserving NARA ED codes (ED 59-33, ED 21-7)
          .replace(/(?<!\bED\s)(\d+)-(\d+)/g, '$1–$2')
          .replace(/\b(ED\s+\d+)–(\d+)/g, '$1-$2')
          // Close spaced date ranges per CMOS 6.78 (FEB 25 1924 - AUG 24 2005 -> FEB 25 1924–AUG 24 2005)
          .replace(/(\d{4})\s+[-–]\s+([A-Z]{3,9}\s+\d{1,2}\s+\d{4}|\d{4})/g, '$1–$2')
          .replace(/\s{2,}/g, ' ')
          .replace(/\.+$/g, '')
          .trim()
      )
    )
  );
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) {
    return `${cleaned}.`;
  }
  // Break ONLY at a complete sentence boundary (never mid-clause, never mid-parenthesis, never after abbreviations like pp. or Wm.)
  const sentenceEndRe =
    /(?<!\b[A-Z])(?<!\b(?:St|Mt|Ft|Dr|Sr|Jr|Mr|Mrs|Ms|Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Capt|Col|Gen|Maj|Lt|Sgt|Corp|Pvt|Hon|Prof|Rev|Dea|No|Nos|Ed|Vol|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec|ca|c|pp|p|pg|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|Ch|Bk|Pt|Ser|Ln|Sh|Ave|Rd|Blvd|approx|vs|etc))\.\s+/gi;
  let bestEnd = 0;
  for (const m of cleaned.matchAll(sentenceEndRe)) {
    const endIdx = (m.index ?? 0) + 1;
    if (endIdx > maxChars) continue;
    const prefix = cleaned.slice(0, endIdx);
    const openParens = (prefix.match(/\(/g) ?? []).length;
    const closeParens = (prefix.match(/\)/g) ?? []).length;
    if (openParens > closeParens) continue;
    bestEnd = endIdx;
  }
  if (bestEnd >= 55) {
    return `${cleaned.slice(0, bestEnd).replace(/\.+$/g, '').trim()}.`;
  }
  // Fallback: close cleanly before a trailing open parenthesis or semicolon clause without raw ellipsis
  const semiIdx = cleaned.lastIndexOf(';', maxChars);
  if (semiIdx >= 65) {
    const semiPrefix = cleaned.slice(0, semiIdx).trim();
    if (hasBalancedParens(semiPrefix)) {
      return `${semiPrefix}.`;
    }
  }
  if (cleaned.length <= Math.max(maxChars, 130)) {
    return `${cleaned}.`;
  }
  const limit = Math.max(1, maxChars - 1);
  const commaIdx = cleaned.lastIndexOf(', ', limit);
  const spaceIdx = cleaned.lastIndexOf(' ', limit);
  const cutIdx = commaIdx >= Math.floor(limit * 0.55) ? commaIdx : spaceIdx > 0 ? spaceIdx : limit;
  let truncated = cleaned
    .slice(0, cutIdx)
    .replace(/[,:;\s–—-]+$/g, '')
    .trim();
  if (!hasBalancedParens(truncated)) {
    const openIdx = truncated.lastIndexOf('(');
    if (openIdx >= Math.floor(limit * 0.4)) {
      truncated = truncated
        .slice(0, openIdx)
        .replace(/[,:;\s–—-]+$/g, '')
        .trim();
    }
  }
  // Never end a truncated caption on a dangling personal-name abbreviation (e.g. "laborer Wm.")
  truncated = truncated
    .replace(
      /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i,
      ''
    )
    .replace(/[,:;\s–—-]+$/g, '')
    .trim();
  return `${truncated || cleaned.slice(0, limit)}…`;
}

const MD_BOLD_RE = /\*\*([^*]+)\*\*/g;
const MD_ITALIC_RE = /\*([^*]+)\*/g;
const MD_CODE_RE = /`([^`]+)`/g;
const MD_FOOTNOTE_CLUSTER_RE = /(?:\s*\[\^[^\]]+\]|\s*\[src_[A-Za-z0-9_|-]+\])+/g;
const MD_FOOTNOTE_TOKEN_RE = /\[(?:\^([^\]]+)|(src_[A-Za-z0-9_|-]+))\]/g;
const MD_HEADING_ISOLATE_RE = /(?:^|\n)[ \t]*(#{1,6}[ \t]+[^\n]+)(?=\n|$)/g;
const MD_MEDIA_ISOLATE_RE = /(?:^|\n)[ \t]*(\[\[media:[^\n\]]*\]\])(?=\n|$)/g;
const MD_BLANK_LINE_SPLIT_RE = /\n{2,}/;
const MD_MEDIA_DIRECTIVE_RE = /^\[\[media:[^\]]*\]\]$/;
const MD_H1_LINE_RE = /^#\s+(.+)$/;
const MD_HEADING_LINE_RE = /^#{1,6}\s+(.+)$/;
const MD_HEADING_CIRCA_RE = /\b(?:ca|CA|Ca)\.\s*/g;
const MD_HEADING_C_HTML_RE = /\bc\.\s*/g;
const MD_QUOTE_PREFIX_RE = /^>\s?/;
const MD_ENTITY_ID_PAREN_COMMA_RE = /\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\s*,\s*/gi;
const MD_ENTITY_ID_PAREN_RE = /\s*\(`(?:per|src|evt|pla|med)_[a-z0-9_]+`\)/gi;
const MD_ENTITY_ID_BARE_RE = /`(?:per|src|evt|pla|med)_[a-z0-9_]+`/gi;
const MD_FOOTNOTE_STRIP_RE = /\[\^[^\]]+\]/g;
const MD_SRC_TOKEN_STRIP_RE = /\[src_[A-Za-z0-9_|-]+\]/g;
const MD_UNDERSCORE_EM_RE = /(^|[^\p{L}\p{N}])_([^_]+)_(?=$|[^\p{L}\p{N}])/gu;
const MD_INLINE_PUNCT_STRIP_RE = /[*`~]/g;

function stripInlineEntityIds(text: string): string {
  if (!text.includes('`')) {
    return text;
  }
  return text
    .replace(MD_ENTITY_ID_PAREN_COMMA_RE, '(')
    .replace(MD_ENTITY_ID_PAREN_RE, '')
    .replace(MD_ENTITY_ID_BARE_RE, '');
}

function stripMarkdownToPlainLine(joined: string): string {
  let plain = joined;
  if (plain.includes('[')) {
    plain = plain.replaceAll(MD_FOOTNOTE_STRIP_RE, '').replaceAll(MD_SRC_TOKEN_STRIP_RE, '');
  }
  if (plain.includes('_')) {
    plain = plain.replace(MD_UNDERSCORE_EM_RE, '$1$2');
  }
  if (plain.includes('*') || plain.includes('`') || plain.includes('~')) {
    plain = plain.replaceAll(MD_INLINE_PUNCT_STRIP_RE, '');
  }
  return plain.trim();
}

function formatInlineMarkdownAndFootnotes(
  joined: string,
  proofRefs: InlineProofToken[],
  resolveFootnote?: ((sourceId: string) => number | null) | undefined
): string {
  let out = escapeHtml(joined);
  if (out.includes('*')) {
    out = out.replace(MD_BOLD_RE, '<strong>$1</strong>').replace(MD_ITALIC_RE, '<em>$1</em>');
  }
  if (out.includes('`')) {
    out = out.replace(MD_CODE_RE, '<code>$1</code>');
  }
  if (!out.includes('[')) {
    return out;
  }
  return out.replace(MD_FOOTNOTE_CLUSTER_RE, (cluster) => {
    const nums: number[] = [];
    for (const m of cluster.matchAll(MD_FOOTNOTE_TOKEN_RE)) {
      const matchedBody = m[1] ?? m[2] ?? '';
      const rawToken = matchedBody.trim();
      const pipeIdx = rawToken.indexOf('|');
      const sourceId = (pipeIdx >= 0 ? rawToken.slice(0, pipeIdx) : rawToken).trim();
      const mediaId = pipeIdx >= 0 ? rawToken.slice(pipeIdx + 1).trim() || undefined : undefined;
      const n = resolveFootnote?.(sourceId) ?? null;
      if (n && !nums.includes(n)) {
        nums.push(n);
      }
      if (sourceId) {
        proofRefs.push({
          sourceId,
          mediaId,
          footnoteNum: n ?? undefined,
        });
      }
    }
    return nums.length > 0 ? `<sup class="cite-ref">${nums.toSorted((a, b) => a - b).join(',')}</sup>` : '';
  });
}

/**
 * Renders Markdown narrative prose into structured archival HTML blocks while
 * properly parsing set-off blockquotes (`> ...`) and both `[^source_id]` and
 * `[^source_id|media_id]` inline proof citation tokens so print biographies carry
 * CMOS superscripts AND link each paragraph to its cited primary-source proof scans.
 */
export function renderMarkdownBlocksWithProofs(
  md: string,
  options?: {
    readonly dropCapFirst?: boolean | undefined;
    readonly citeSuperscript?: string | undefined;
    readonly resolveFootnote?: ((sourceId: string) => number | null) | undefined;
    readonly stripLeadingH1?: boolean | undefined;
  }
): RenderedNarrativeBlock[] {
  let cleaned = stripMarkdownLinksAndImages(md);
  if (cleaned.includes('\r')) {
    cleaned = cleaned.replaceAll(/\r\n/g, '\n');
  }
  cleaned = cleaned.trim();
  if (!cleaned) {
    return [];
  }
  if (cleaned.includes('#')) {
    cleaned = cleaned.replace(MD_HEADING_ISOLATE_RE, '\n\n$1\n\n');
  }
  if (cleaned.includes('[[media:')) {
    cleaned = cleaned.replace(MD_MEDIA_ISOLATE_RE, '\n\n$1\n\n');
  }

  const rawSegments = cleaned.split(MD_BLANK_LINE_SPLIT_RE);
  const blocks: RenderedNarrativeBlock[] = [];
  const pendingLeadingStrips: ParsedInlineMediaStrip[] = [];
  const appendBlock = (next: RenderedNarrativeBlock): void => {
    if (pendingLeadingStrips.length > 0) {
      const attached = pendingLeadingStrips.splice(0, pendingLeadingStrips.length);
      blocks.push({ ...next, inlineMediaStrips: attached });
      return;
    }
    blocks.push(next);
  };
  let appliedDropCap = false;
  let isFirstBlock = true;

  for (let sIdx = 0; sIdx < rawSegments.length; sIdx += 1) {
    const block = rawSegments[sIdx]?.trim() ?? '';
    if (!block) {
      continue;
    }
    const firstCode = block.charCodeAt(0);
    if (firstCode === 91 /* '[' */ && MD_MEDIA_DIRECTIVE_RE.test(block)) {
      const parsedStrip = parseInlineMediaStripLine(block);
      if (parsedStrip) {
        const last = blocks[blocks.length - 1];
        if (last) {
          blocks[blocks.length - 1] = {
            ...last,
            inlineMediaStrips: [...(last.inlineMediaStrips ?? []), parsedStrip],
          };
        } else {
          pendingLeadingStrips.push(parsedStrip);
        }
      }
      continue;
    }
    if (firstCode === 35 /* '#' */) {
      if (isFirstBlock && options?.stripLeadingH1 && MD_H1_LINE_RE.test(block)) {
        isFirstBlock = false;
        continue;
      }
      isFirstBlock = false;
      const headingMatch = MD_HEADING_LINE_RE.exec(block);
      if (headingMatch?.[1]) {
        const normalizedHead = typographize(headingMatch[1].trim()).replace(MD_HEADING_CIRCA_RE, 'c.\u00A0');
        // Protect lowercase scholarly "c." from CSS text-transform: uppercase on .bio-subhead
        const headHtml = escapeHtml(normalizedHead).replace(
          MD_HEADING_C_HTML_RE,
          '<span class="no-caps">c.</span> '
        );
        appendBlock({
          kind: 'heading',
          html: `<h4 class="bio-subhead">${headHtml}</h4>`,
          plainText: normalizedHead,
          proofRefs: [],
        });
        continue;
      }
    } else {
      isFirstBlock = false;
    }

    // Set-off Markdown blockquote (`> ...`) rendered as a classic indented italic block
    if (firstCode === 62 /* '>' */) {
      const blockLines = block.split('\n');
      if (blockLines.every((ln) => MD_QUOTE_PREFIX_RE.test(ln.trim()))) {
        const unwrappedQuote = typographize(
          stripInlineEntityIds(blockLines.map((ln) => ln.trim().replace(MD_QUOTE_PREFIX_RE, '')).join(' '))
            .replaceAll(/\s{2,}/g, ' ')
            .trim()
        );
        if (unwrappedQuote) {
          const quoteProofRefs: InlineProofToken[] = [];
          const quoteFormatted = formatInlineMarkdownAndFootnotes(
            unwrappedQuote,
            quoteProofRefs,
            options?.resolveFootnote
          );
          appendBlock({
            kind: 'blockquote',
            html: `<blockquote class="bio-blockquote">${quoteFormatted}</blockquote>`,
            plainText: stripMarkdownToPlainLine(unwrappedQuote),
            proofRefs: quoteProofRefs,
          });
        }
        continue;
      }
    }

    // Unwrap single newlines inside a paragraph so text flows cleanly with zero sawtooth orphans
    let normalizedPara = stripInlineEntityIds(block);
    if (normalizedPara.includes('\n')) {
      normalizedPara = normalizedPara.replaceAll(/\n+/g, ' ');
    }
    const joined = typographize(normalizedPara.replaceAll(/\s{2,}/g, ' ').trim());
    if (!joined) {
      continue;
    }

    const proofRefs: InlineProofToken[] = [];
    const formatted = formatInlineMarkdownAndFootnotes(joined, proofRefs, options?.resolveFootnote);

    const isFirstProse = !appliedDropCap && Boolean(options?.dropCapFirst);
    if (isFirstProse) {
      appliedDropCap = true;
    }
    const cls = isFirstProse ? 'bio-para bio-para-opening' : 'bio-para';
    appendBlock({
      kind: 'paragraph',
      html: `<p class="${cls}">${formatted}</p>`,
      plainText: stripMarkdownToPlainLine(joined),
      proofRefs,
    });
  }

  // Only append fallback narrative-level superscript if NO inline footnotes were already rendered
  if (
    options?.citeSuperscript &&
    blocks.length > 0 &&
    !blocks.some((b) => b.html.includes('class="cite-ref"'))
  ) {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const target = blocks[i];
      if (target && target.kind === 'paragraph' && target.html.endsWith('</p>')) {
        blocks[i] = {
          ...target,
          html: `${target.html.slice(0, -4)}<sup class="cite-ref">${escapeHtml(options.citeSuperscript)}</sup></p>`,
        };
        break;
      }
    }
  }

  return blocks;
}

const CLAUSE_ABBREV_END_RE =
  /(?:^|[\s.(])(?:(?:[A-Z]\.){1,3}[A-Z]|[A-Z]|U\.S|U\.K|D\.C|St|Mt|Ft|Ave|Rd|Blvd|Dr|Sr|Jr|Mr|Mrs|Ms|Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|No|Nos|Ed|Vol|Lib|Rev|Dea|Capt|Col|Gen|Maj|Lt|Sgt|Corp|Pvt|Hon|Prof|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec|ca|c|pp|p|pg|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|Ch|Bk|Pt|Ser|Ln|Sh|approx|vs|etc)$/i;

const CLAUSE_TRAILING_STOPWORD_RE =
  /\s+(?:a|an|the|of|in|on|at|by|for|to|from|with|and|or|his|her|their|its|as|during|before|after|who|whom|whose|which|that|where|when|while|into|onto|upon|over|under|through|across|along|beside|between|among|within|without|against|toward|towards|around|about|near|since|until|was|were|is|are|had|has|have|being|been)$/i;

/**
 * Separates YAML single-newline full paragraphs (where two consecutive >=160-char prose
 * lines end with terminal sentence punctuation + optional footnotes and begin a new
 * capitalized paragraph) while leaving short hard-wrapped Markdown lines untouched.
 */
export function normalizeSingleNewlineMarkdownParagraphs(md: string): string {
  const lines = md.split('\n');
  if (lines.length <= 1) {
    return md;
  }
  const isProseLine = (ln: string): boolean => {
    const t = ln.trim();
    return t.length > 0 && !/^#{1,6}\s/.test(t) && !/^>\s?/.test(t) && !/^[-*+]\s/.test(t);
  };
  const endsCompleteParagraph = (ln: string): boolean =>
    /[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s*$/.test(ln.trim());
  const startsNewParagraph = (ln: string): boolean => /^(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ]/.test(ln.trim());

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i] ?? '';
    out.push(cur);
    const nxt = lines[i + 1];
    if (
      nxt !== undefined &&
      isProseLine(cur) &&
      isProseLine(nxt) &&
      cur.trim().length >= 160 &&
      endsCompleteParagraph(cur) &&
      startsNewParagraph(nxt)
    ) {
      out.push('');
    }
  }
  return out.join('\n');
}

export interface TrimTextToClauseBoundaryOptions {
  /**
   * Controls clause-boundary trimming strategy:
   * - `'editorial'` (default, used by IR/Typst compiler): abbreviation-aware sentence/clause scan,
   *   trailing stopword and abbreviated-title stripping, ellipsis fallback (`…`), and trailing-period
   *   enforcement even when `raw.trim().length <= maxChars`.
   * - `'basic'` (used by HTML/EPUB compiler): separator scan (`; `, ` · `, `, `, ` — `, ` – `) with
   *   word/parenthesis fallback and no ellipsis or under-limit period insertion.
   */
  readonly mode?: 'editorial' | 'basic' | undefined;
}

/**
 * Enforces a strict maximum character length at a clean clause/word boundary while
 * keeping parentheses balanced (preventing unclosed parentheticals or uncapped run-ons).
 */
export function trimTextToClauseBoundary(
  raw: string,
  maxChars: number,
  ensureTrailingPeriod = false,
  options?: TrimTextToClauseBoundaryOptions
): string {
  const mode = options?.mode ?? 'editorial';
  const trimmed = raw.trim();

  if (mode === 'basic') {
    if (!trimmed || trimmed.length <= maxChars) {
      return trimmed;
    }
    let slice = trimmed.slice(0, maxChars);
    const clauseMatch = Math.max(
      slice.lastIndexOf('; '),
      slice.lastIndexOf(' · '),
      slice.lastIndexOf(', '),
      slice.lastIndexOf(' — '),
      slice.lastIndexOf(' – ')
    );
    if (clauseMatch >= Math.floor(maxChars * 0.55)) {
      slice = slice.slice(0, clauseMatch);
    } else {
      const spIdx = slice.lastIndexOf(' ');
      if (spIdx >= Math.floor(maxChars * 0.5)) {
        slice = slice.slice(0, spIdx);
      }
    }
    const openParens = (slice.match(/\(/g) ?? []).length;
    const closeParens = (slice.match(/\)/g) ?? []).length;
    if (openParens > closeParens) {
      const lastOpen = slice.lastIndexOf('(');
      if (lastOpen >= 24) {
        slice = slice.slice(0, lastOpen);
      }
    }
    const clean = slice
      .replace(/[,;·:\s–—-]+$/g, '')
      .replace(/\.+$/g, '')
      .trim();
    if (!clean) {
      return trimmed.slice(0, maxChars).trim();
    }
    return ensureTrailingPeriod ? `${clean}.` : clean;
  }

  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= maxChars) {
    if (!ensureTrailingPeriod) {
      return trimmed;
    }
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  }
  const limit = Math.max(24, maxChars);
  const minCut = Math.floor(limit * 0.54);
  let cutIdx = -1;
  let usedWordFallback = false;

  for (const sep of ['. ', '; ', ' — ', ' – ', ', ']) {
    let searchFrom = limit;
    while (searchFrom >= minCut) {
      const idx = trimmed.lastIndexOf(sep, searchFrom);
      if (idx < minCut) break;
      if (sep === '. ' && CLAUSE_ABBREV_END_RE.test(trimmed.slice(0, idx))) {
        searchFrom = idx - 1;
        continue;
      }
      cutIdx = idx;
      if (sep === ', ' && ensureTrailingPeriod) {
        usedWordFallback = true;
      }
      break;
    }
    if (cutIdx >= minCut) break;
  }

  if (cutIdx < minCut) {
    const spaceIdx = trimmed.lastIndexOf(' ', limit);
    if (spaceIdx >= minCut) {
      cutIdx = spaceIdx;
      usedWordFallback = true;
    }
  }

  let slice = (cutIdx > 0 ? trimmed.slice(0, cutIdx) : trimmed.slice(0, limit))
    .replace(/[,;·:\s–—-]+$/g, '')
    .trim();
  const openParens = (slice.match(/\(/g) ?? []).length;
  const closeParens = (slice.match(/\)/g) ?? []).length;
  if (openParens > closeParens) {
    const lastOpen = slice.lastIndexOf('(');
    if (lastOpen >= minCut * 0.7) {
      slice = slice
        .slice(0, lastOpen)
        .replace(/[,;·:\s–—-]+$/g, '')
        .trim();
      usedWordFallback = true;
    }
  }
  while (CLAUSE_TRAILING_STOPWORD_RE.test(slice) && slice.indexOf(' ') >= 16) {
    slice = slice
      .replace(CLAUSE_TRAILING_STOPWORD_RE, '')
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (
    /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i.test(
      slice
    ) &&
    slice.indexOf(' ') >= 16
  ) {
    slice = slice
      .replace(
        /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i,
        ''
      )
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (!usedWordFallback) {
    slice = slice.replace(/\.+$/g, '').trim();
  }
  if (!slice) {
    return trimmed.slice(0, limit).trim();
  }
  if (usedWordFallback) {
    return `${slice.replace(/\.+$/g, '')}…`;
  }
  return ensureTrailingPeriod ? `${slice}.` : slice;
}

export interface SplitOversizedOpeningMarkdownParagraphOptions {
  /**
   * Controls splitting strategy:
   * - `'raw-period'` (default, used by IR/Typst compiler): raw-character length check with
   *   abbreviation-guarded backward period scan and attached footnote preservation.
   * - `'balanced-markdown'` (used by HTML/EPUB compiler): `stripMarkdownToPlain` length measurement
   *   with balanced parenthesis, bracket, and bold/italic marker checks.
   */
  readonly mode?: 'raw-period' | 'balanced-markdown' | undefined;
}

/**
 * Splits an oversized opening Markdown prose paragraph at a clean sentence boundary
 * (keeping trailing `[^source|media]` tokens attached to their sentence).
 */
export function splitOversizedOpeningMarkdownParagraph(
  md: string,
  maxChars = 1020,
  options?: SplitOversizedOpeningMarkdownParagraphOptions
): string {
  const mode = options?.mode ?? 'raw-period';

  if (mode === 'balanced-markdown') {
    const normalized = md
      .replace(/\r\n/g, '\n')
      .replace(/(?:^|\n)[ \t]*(#{1,6}[ \t]+[^\n]+)(?=\n|$)/g, '\n\n$1\n\n')
      .trim();
    if (!normalized) {
      return md;
    }
    const blocks = normalized
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    let targetIdx = -1;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i] ?? '';
      if (/^#\s+/.test(b) && i === 0) continue;
      if (/^#{1,6}\s+/.test(b) || /^>\s?/.test(b)) continue;
      targetIdx = i;
      break;
    }
    if (targetIdx < 0) {
      return normalized;
    }
    const para = blocks[targetIdx] ?? '';
    const totalPlainLen = stripMarkdownToPlain(para).length;
    if (totalPlainLen <= maxChars) {
      return normalized;
    }

    const minPlainPart1 = Math.max(200, Math.floor(maxChars * 0.4));
    const minPlainPart2 = 120;
    const sentenceBreakRe =
      /(?<!\b[A-Z])(?<!\b(?:St|Dr|Sr|Jr|Mr|Mrs|Ms|Rev|Hon|Capt|Col|Lt|Gen|Gov|Prof|No|Nos|Ed|Vol|pp|p|ca|c|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|approx|vs|etc))[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s+(?=(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ0-9])/g;

    const isBalancedMarkdownPrefix = (prefix: string): boolean => {
      const openP = (prefix.match(/\(/g) ?? []).length;
      const closeP = (prefix.match(/\)/g) ?? []).length;
      if (openP !== closeP) return false;
      const openB = (prefix.match(/\[/g) ?? []).length;
      const closeB = (prefix.match(/\]/g) ?? []).length;
      if (openB !== closeB) return false;
      const doubleStars = (prefix.match(/\*\*/g) ?? []).length;
      if (doubleStars % 2 !== 0) return false;
      const singleStars = (prefix.replace(/\*\*/g, '').match(/\*/g) ?? []).length;
      if (singleStars % 2 !== 0) return false;
      return true;
    };

    let bestCut = -1;
    let fallbackValidCut = -1;
    for (const m of para.matchAll(sentenceBreakRe)) {
      const matchStart = m.index ?? 0;
      const matchText = m[0] ?? '';
      const trimmedMatch = matchText.trimEnd();
      const cutIdx = matchStart + trimmedMatch.length;
      const prefix = para.slice(0, cutIdx).trim();
      const suffix = para.slice(cutIdx).trim();
      if (!prefix || !suffix) continue;
      if (!isBalancedMarkdownPrefix(prefix)) continue;
      const p1Len = stripMarkdownToPlain(prefix).length;
      const p2Len = stripMarkdownToPlain(suffix).length;
      if (p2Len < minPlainPart2) continue;
      if (fallbackValidCut < 0 && p1Len >= 140) {
        fallbackValidCut = cutIdx;
      }
      if (p1Len <= maxChars && p1Len >= minPlainPart1) {
        bestCut = cutIdx;
      }
    }

    const chosenCut = bestCut > 0 ? bestCut : fallbackValidCut <= maxChars ? fallbackValidCut : -1;
    if (chosenCut <= 0) {
      return normalized;
    }

    const part1 = para.slice(0, chosenCut).trim();
    const part2 = para.slice(chosenCut).trim();
    if (!part1 || !part2) {
      return normalized;
    }
    blocks.splice(targetIdx, 1, part1, part2);
    return blocks.join('\n\n');
  }

  const blocks = md.split(/\n\s*\n/);
  const firstIdx = blocks.findIndex((b) => {
    const t = b.trim();
    return Boolean(t) && !t.startsWith('#') && !t.startsWith('>');
  });
  if (firstIdx < 0) return md;
  const first = blocks[firstIdx]?.trim() ?? '';
  if (first.length <= maxChars) return md;
  const minSplit = Math.floor(maxChars * 0.48);
  const maxSplit = Math.min(first.length - 80, maxChars);
  let splitAt = -1;
  for (let i = maxSplit; i >= minSplit; i -= 1) {
    if (first[i] === '.' && first[i + 1] === ' ' && !CLAUSE_ABBREV_END_RE.test(first.slice(0, i))) {
      // Advance past any immediately attached footnote token like `[^src_id]`
      let endPos = i + 1;
      const rest = first.slice(endPos);
      const fnMatch = /^(\[\^[^\]]+\])+/.exec(rest);
      if (fnMatch) {
        endPos += fnMatch[0].length;
      }
      splitAt = endPos;
      break;
    }
  }
  if (splitAt < 0) return md;
  const partA = first.slice(0, splitAt).trim();
  const partB = first.slice(splitAt).trim();
  if (!partA || !partB) return md;
  const nextBlocks = [...blocks];
  nextBlocks.splice(firstIdx, 1, partA, partB);
  return nextBlocks.join('\n\n');
}
