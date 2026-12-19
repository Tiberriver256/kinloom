import { describe, expect, it } from 'vitest';
import {
  buildTextQuoteAnchor,
  CompleteResearchRequestInputSchema,
  CreateDiscussionReplyInputSchema,
  CreateDiscussionThreadInputSchema,
  clampMediaRegion,
  createNormalizedTextIndex,
  DiscussionAnchorSchema,
  DiscussionCommentSchema,
  DiscussionEntityTypeSchema,
  DiscussionLinkedSourceSchema,
  DiscussionThreadSchema,
  type HighlightedTextSegment,
  type HighlightSpanInput,
  MediaRegionAnchorSchema,
  ResearchQueueItemSchema,
  reanchorTextQuote,
  resolveHighlightSegments,
  resolveMediaRegionAnchor,
  type TextQuoteAnchor,
  TextQuoteAnchorSchema,
  WholeEntityAnchorSchema,
} from './index.js';

function assertTextConservation(fullText: string, segments: readonly HighlightedTextSegment[]): void {
  expect(segments.map((segment) => segment.text).join('')).toBe(fullText);
  let cursor = 0;
  for (const segment of segments) {
    expect(segment.start).toBe(cursor);
    expect(segment.end).toBeGreaterThan(segment.start);
    expect(segment.text).toBe(fullText.slice(segment.start, segment.end));
    cursor = segment.end;
  }
  expect(cursor).toBe(fullText.length);
}

describe('discussion Zod v4 schemas', () => {
  it('validates entity types and discriminated anchor union variants', () => {
    expect(DiscussionEntityTypeSchema.parse('person')).toBe('person');
    expect(DiscussionEntityTypeSchema.parse('narrative')).toBe('narrative');
    expect(DiscussionEntityTypeSchema.safeParse('unknown').success).toBe(false);

    const textAnchor = DiscussionAnchorSchema.parse({
      kind: 'text_quote',
      field: '  biography  ',
      exact: 'oak  bookcases',
      revision_id: 12,
    });
    expect(textAnchor).toEqual({
      kind: 'text_quote',
      field: 'biography',
      exact: 'oak  bookcases',
      prefix: '',
      suffix: '',
      revision_id: 12,
    });

    const mediaAnchor = DiscussionAnchorSchema.parse({
      kind: 'media_region',
      media_id: '  med_alder_1908  ',
      x: 0.25,
      y: 0.3,
      w: 0.5,
      h: 0.7001,
      revision_id: 7,
    });
    expect(mediaAnchor).toEqual({
      kind: 'media_region',
      media_id: 'med_alder_1908',
      x: 0.25,
      y: 0.3,
      w: 0.5,
      h: 0.7001,
      revision_id: 7,
    });

    const wholeAnchor = DiscussionAnchorSchema.parse({
      kind: 'whole_entity',
      revision_id: 3,
    });
    expect(wholeAnchor).toEqual({
      kind: 'whole_entity',
      revision_id: 3,
    });
  });

  it('rejects malformed text_quote, media_region, and whole_entity anchors', () => {
    expect(
      TextQuoteAnchorSchema.safeParse({
        kind: 'text_quote',
        field: '   ',
        exact: 'Clara Mercer',
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      TextQuoteAnchorSchema.safeParse({
        kind: 'text_quote',
        field: 'biography',
        exact: '',
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      TextQuoteAnchorSchema.safeParse({
        kind: 'text_quote',
        field: 'biography',
        exact: '   \t\n  ',
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      TextQuoteAnchorSchema.safeParse({
        kind: 'text_quote',
        field: 'biography',
        exact: 'a'.repeat(601),
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      TextQuoteAnchorSchema.safeParse({
        kind: 'text_quote',
        field: 'biography',
        exact: 'Alder',
        prefix: 'p'.repeat(65),
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      MediaRegionAnchorSchema.safeParse({
        kind: 'media_region',
        media_id: 'med_1',
        x: 0.6,
        y: 0.2,
        w: 0.45,
        h: 0.3,
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      MediaRegionAnchorSchema.safeParse({
        kind: 'media_region',
        media_id: 'med_1',
        x: 0.1,
        y: 0.7,
        w: 0.2,
        h: 0.35,
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      MediaRegionAnchorSchema.safeParse({
        kind: 'media_region',
        media_id: 'med_1',
        x: 0.1,
        y: 0.1,
        w: 0,
        h: 0.2,
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      MediaRegionAnchorSchema.safeParse({
        kind: 'media_region',
        media_id: 'med_1',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0,
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      MediaRegionAnchorSchema.safeParse({
        kind: 'media_region',
        media_id: 'med_1',
        x: Number.NaN,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      }).success
    ).toBe(false);

    expect(
      WholeEntityAnchorSchema.safeParse({
        kind: 'whole_entity',
        revision_id: 0,
      }).success
    ).toBe(false);

    expect(
      WholeEntityAnchorSchema.safeParse({
        kind: 'whole_entity',
        revision_id: -4,
      }).success
    ).toBe(false);

    expect(
      WholeEntityAnchorSchema.safeParse({
        kind: 'whole_entity',
        revision_id: 2.5,
      }).success
    ).toBe(false);
  });

  it('strips undeclared PII fields from public comment, thread, and queue DTOs', () => {
    const comment = DiscussionCommentSchema.parse({
      comment_id: 'cmt_01',
      thread_id: 'thr_01',
      author_id: 'private-email@example.com',
      author_key: 'usr_a1b2c3d4e5f6',
      author_name: 'Hannah Alder',
      author_role: 'viewer',
      body_md: 'Does the 1910 census list the Alder sawmill?',
      is_resolution: false,
      created_at: '2026-06-01T10:00:00Z',
      edited_at: null,
      deleted_at: null,
    });
    expect('author_id' in comment).toBe(false);
    expect(comment.author_key).toBe('usr_a1b2c3d4e5f6');

    const threadInput = {
      thread_id: 'thr_01',
      entity_type: 'person',
      entity_id: 'p_clara_mercer',
      revision_id: 42,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'biography',
        exact: 'built the oak bookcases',
        prefix: 'Clara Mercer ',
        suffix: ' in 1906.',
        revision_id: 42,
      },
      thread_kind: 'research_request',
      status: 'in_progress',
      author_id: 'should-be-stripped@example.org',
      author_key: 'usr_a1b2c3d4e5f6',
      author_name: 'Hannah Alder',
      notify_on_complete: true,
      claimed_by_email: 'researcher@example.org',
      claimed_by_name: 'Owen Vance',
      resolution_summary: null,
      linked_sources: [{ id: 'src_1910', title: '1910 Census Schedule', kind: 'source' }],
      completion_email_sent_at: null,
      created_at: '2026-06-01T10:00:00Z',
      updated_at: '2026-06-01T11:00:00Z',
      completed_at: null,
      comments: [comment],
    };

    const thread = DiscussionThreadSchema.parse(threadInput);
    expect('author_id' in thread).toBe(false);
    expect('claimed_by_email' in thread).toBe(false);
    expect(thread.claimed_by_name).toBe('Owen Vance');

    const queueItem = ResearchQueueItemSchema.parse({
      ...threadInput,
      entity_title: 'Clara Mercer',
      entity_slug: 'clara-mercer',
      is_living_linked: false,
      opening_comment_preview: 'Does the 1910 census list the Alder sawmill?',
      reply_count: 1,
    });
    expect('author_id' in queueItem).toBe(false);
    expect('claimed_by_email' in queueItem).toBe(false);
    expect(queueItem.entity_slug).toBe('clara-mercer');
    expect(queueItem.reply_count).toBe(1);
  });

  it('rejects mismatched anchor_kind on DiscussionThreadSchema and ResearchQueueItemSchema', () => {
    const mismatched = {
      thread_id: 'thr_bad',
      entity_type: 'media',
      entity_id: 'med_thorne_01',
      revision_id: 5,
      anchor_kind: 'media_region',
      anchor: { kind: 'whole_entity', revision_id: 5 },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_998877',
      author_name: 'Nora Thorne',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-02T10:00:00Z',
      updated_at: '2026-06-02T10:00:00Z',
      completed_at: null,
      comments: [],
    };

    expect(DiscussionThreadSchema.safeParse(mismatched).success).toBe(false);
    expect(
      ResearchQueueItemSchema.safeParse({
        ...mismatched,
        entity_title: 'Thorne Barn Portrait',
        entity_slug: 'med_thorne_01',
        is_living_linked: false,
        opening_comment_preview: 'Check date on reverse.',
        reply_count: 0,
      }).success
    ).toBe(false);
  });

  it('validates input DTOs with defaults and length caps', () => {
    const createThread = CreateDiscussionThreadInputSchema.parse({
      anchor: { kind: 'whole_entity', revision_id: 9 },
      thread_kind: 'research_request',
      body_md: '  Verify marriage county for Julian Vance.  ',
    });
    expect(createThread).toEqual({
      anchor: { kind: 'whole_entity', revision_id: 9 },
      thread_kind: 'research_request',
      body_md: 'Verify marriage county for Julian Vance.',
      notify_on_complete: true,
    });

    expect(
      CreateDiscussionThreadInputSchema.safeParse({
        anchor: { kind: 'whole_entity', revision_id: 9 },
        thread_kind: 'comment',
        body_md: '   ',
      }).success
    ).toBe(false);

    expect(
      CreateDiscussionReplyInputSchema.safeParse({
        body_md: 'x'.repeat(4001),
      }).success
    ).toBe(false);

    expect(
      CreateDiscussionReplyInputSchema.parse({
        body_md: 'Confirmed in parish register.',
      })
    ).toEqual({ body_md: 'Confirmed in parish register.' });

    const completeDefault = CompleteResearchRequestInputSchema.parse({
      resolution_summary: 'Found original county marriage return dated 1894.',
    });
    expect(completeDefault).toEqual({
      resolution_summary: 'Found original county marriage return dated 1894.',
      linked_sources: [],
      send_email: true,
    });

    expect(
      DiscussionLinkedSourceSchema.parse({
        id: 'src_1894',
        title: 'County Marriage Return 1894',
      })
    ).toEqual({
      id: 'src_1894',
      title: 'County Marriage Return 1894',
    });

    const tooManySources = Array.from({ length: 26 }, (_, i) => ({
      id: `src_${i}`,
      title: `Source ${i}`,
    }));
    expect(
      CompleteResearchRequestInputSchema.safeParse({
        resolution_summary: 'Compiled all citations.',
        linked_sources: tooManySources,
      }).success
    ).toBe(false);
  });
});

describe('buildTextQuoteAnchor', () => {
  it('builds a trimmed anchor from the middle of a paragraph with surrounding context', () => {
    const fullText = 'In autumn 1906, Clara Mercer built the oak bookcases for the Alder library.';
    const startOffset = fullText.indexOf(' built the oak bookcases ');
    const endOffset = startOffset + ' built the oak bookcases '.length;

    const anchor = buildTextQuoteAnchor({
      field: '  biography  ',
      fullText,
      startOffset,
      endOffset,
      revisionId: 14,
      contextLength: 16,
    });

    expect(anchor).toEqual({
      kind: 'text_quote',
      field: 'biography',
      exact: 'built the oak bookcases',
      prefix: '6, Clara Mercer ',
      suffix: ' for the Alder l',
      revision_id: 14,
    });
  });

  it('handles start-of-text, end-of-text, default context length, and context clamping', () => {
    const fullText = 'Clara Mercer moved to Alder Creek.';

    const atStart = buildTextQuoteAnchor({
      field: 'biography',
      fullText,
      startOffset: 0,
      endOffset: 12,
      revisionId: 1,
    });
    expect(atStart).toEqual({
      kind: 'text_quote',
      field: 'biography',
      exact: 'Clara Mercer',
      prefix: '',
      suffix: ' moved to Alder Creek.',
      revision_id: 1,
    });

    const atEnd = buildTextQuoteAnchor({
      field: 'biography',
      fullText,
      startOffset: 22,
      endOffset: fullText.length,
      revisionId: 2,
      contextLength: 0,
    });
    expect(atEnd).toEqual({
      kind: 'text_quote',
      field: 'biography',
      exact: 'Alder Creek.',
      prefix: '',
      suffix: '',
      revision_id: 2,
    });

    const longText = `${'A'.repeat(90)}target${'Z'.repeat(90)}`;
    const capped = buildTextQuoteAnchor({
      field: 'biography',
      fullText: longText,
      startOffset: 90,
      endOffset: 96,
      revisionId: 3,
      contextLength: 200,
    });
    expect(capped?.prefix.length).toBe(64);
    expect(capped?.suffix.length).toBe(64);

    const negContext = buildTextQuoteAnchor({
      field: 'biography',
      fullText,
      startOffset: 6,
      endOffset: 12,
      revisionId: 3,
      contextLength: -10,
    });
    expect(negContext?.prefix).toBe('');
    expect(negContext?.suffix).toBe('');
  });

  it('returns null for invalid offsets, empty/whitespace selections, >600 chars, or invalid metadata', () => {
    const text = '   Alder   Mercer   ';
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: 0,
        endOffset: 3,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: -1,
        endOffset: 5,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: 5,
        endOffset: text.length + 1,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: 6,
        endOffset: 6,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: 1.5,
        endOffset: 5,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({ field: '   ', fullText: text, startOffset: 3, endOffset: 8, revisionId: 1 })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'f'.repeat(81),
        fullText: text,
        startOffset: 3,
        endOffset: 8,
        revisionId: 1,
      })
    ).toBeNull();
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: text,
        startOffset: 3,
        endOffset: 8,
        revisionId: 0,
      })
    ).toBeNull();

    const oversized = 'w'.repeat(601);
    expect(
      buildTextQuoteAnchor({
        field: 'biography',
        fullText: oversized,
        startOffset: 0,
        endOffset: 601,
        revisionId: 1,
      })
    ).toBeNull();
  });

  it('preserves Unicode and avoids splitting UTF-16 surrogate pairs in prefix or suffix', () => {
    const fullText = '🪵🏡 Clara Mercer 📜✒️';
    const startOffset = fullText.indexOf('Clara');
    const endOffset = startOffset + 'Clara Mercer'.length;

    const anchor = buildTextQuoteAnchor({
      field: 'biography',
      fullText,
      startOffset,
      endOffset,
      revisionId: 4,
      contextLength: 2,
    });
    expect(anchor).toEqual({
      kind: 'text_quote',
      field: 'biography',
      exact: 'Clara Mercer',
      prefix: ' ',
      suffix: ' ',
      revision_id: 4,
    });
  });
});

describe('reanchorTextQuote', () => {
  it('resolves exact_unique matches across current, omitted, and moved-paragraph revisions', () => {
    const original = 'Clara Mercer built the oak bookcases in 1906.';
    const anchor = buildTextQuoteAnchor({
      field: 'biography',
      fullText: original,
      startOffset: 13,
      endOffset: 36,
      revisionId: 10,
    });
    expect(anchor).not.toBeNull();

    expect(reanchorTextQuote(original, anchor!, 10)).toEqual({
      status: 'anchored',
      strategy: 'exact_unique',
      start: 13,
      end: 36,
      revisionState: 'current',
      originRevisionId: 10,
    });

    expect(reanchorTextQuote(original, anchor!)).toEqual({
      status: 'anchored',
      strategy: 'exact_unique',
      start: 13,
      end: 36,
      revisionState: 'current',
      originRevisionId: 10,
    });

    const moved = `Opening archival note on the Thorne estate.\n\n${original}`;
    const reanchored = reanchorTextQuote(moved, anchor!, 15);
    expect(reanchored).toEqual({
      status: 'anchored',
      strategy: 'exact_unique',
      start: moved.indexOf('built the oak bookcases'),
      end: moved.indexOf('built the oak bookcases') + 'built the oak bookcases'.length,
      revisionState: 'reanchored',
      originRevisionId: 10,
    });
  });

  it('disambiguates duplicate exact matches by prefix, suffix, both, and earliest tie-break', () => {
    const text = 'Alder orchard in spring; Mercer orchard in autumn; Vance orchard in winter.';

    const byPrefix: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'orchard',
      prefix: 'Mercer ',
      suffix: '',
      revision_id: 4,
    };
    const resPrefix = reanchorTextQuote(text, byPrefix, 4);
    expect(resPrefix).toEqual({
      status: 'anchored',
      strategy: 'exact_prefix_suffix',
      start: text.indexOf('Mercer orchard') + 'Mercer '.length,
      end: text.indexOf('Mercer orchard') + 'Mercer orchard'.length,
      revisionState: 'current',
      originRevisionId: 4,
    });

    const bySuffix: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'orchard',
      prefix: '',
      suffix: ' in winter.',
      revision_id: 4,
    };
    const resSuffix = reanchorTextQuote(text, bySuffix, 6);
    expect(resSuffix).toEqual({
      status: 'anchored',
      strategy: 'exact_prefix_suffix',
      start: text.indexOf('Vance orchard') + 'Vance '.length,
      end: text.indexOf('Vance orchard') + 'Vance orchard'.length,
      revisionState: 'reanchored',
      originRevisionId: 4,
    });

    const tieAnchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'orchard',
      prefix: '',
      suffix: '',
      revision_id: 4,
    };
    expect(reanchorTextQuote(text, tieAnchor, 4)).toEqual({
      status: 'anchored',
      strategy: 'exact_prefix_suffix',
      start: text.indexOf('orchard'),
      end: text.indexOf('orchard') + 'orchard'.length,
      revisionState: 'current',
      originRevisionId: 4,
    });

    const combinedText = 'Thorne mill closed; Alder mill opened; Alder mill closed.';
    const byBoth: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'mill',
      prefix: 'Alder ',
      suffix: ' closed.',
      revision_id: 8,
    };
    const lastMill = combinedText.lastIndexOf('mill');
    expect(reanchorTextQuote(combinedText, byBoth, 8)).toEqual({
      status: 'anchored',
      strategy: 'exact_prefix_suffix',
      start: lastMill,
      end: lastMill + 4,
      revisionState: 'current',
      originRevisionId: 8,
    });
  });

  it('re-anchors across whitespace, newline, and case edits via normalized_fallback', () => {
    const edited = 'Clara Mercer spent autumn building  the\noak bookcases in Alder Creek.';
    const anchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'Building the oak bookcases',
      prefix: 'autumn ',
      suffix: ' in Alder',
      revision_id: 7,
    };

    const resolved = reanchorTextQuote(edited, anchor, 9);
    expect(resolved).toEqual({
      status: 'anchored',
      strategy: 'normalized_fallback',
      start: edited.indexOf('building'),
      end: edited.indexOf('bookcases') + 'bookcases'.length,
      revisionState: 'reanchored',
      originRevisionId: 7,
    });
    if (resolved.status === 'anchored') {
      expect(edited.slice(resolved.start, resolved.end)).toBe('building  the\noak bookcases');
    }

    const multiNorm = 'Alder\n\nMILL near river and Mercer   MILL near bridge.';
    const multiNormAnchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'mill near',
      prefix: 'Mercer  ',
      suffix: ' bridge',
      revision_id: 3,
    };
    const resolvedMulti = reanchorTextQuote(multiNorm, multiNormAnchor, 5);
    expect(resolvedMulti).toEqual({
      status: 'anchored',
      strategy: 'normalized_fallback',
      start: multiNorm.lastIndexOf('MILL'),
      end: multiNorm.lastIndexOf('near') + 4,
      revisionState: 'reanchored',
      originRevisionId: 3,
    });
  });

  it('returns graceful outdated resolution when quote was deleted or rewritten', () => {
    const anchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'built the oak bookcases',
      prefix: 'Clara Mercer ',
      suffix: ' in 1906.',
      revision_id: 11,
    };

    expect(reanchorTextQuote('Clara Mercer taught piano lessons in 1908.', anchor, 12)).toEqual({
      status: 'outdated',
      originRevisionId: 11,
      exact: 'built the oak bookcases',
      prefix: 'Clara Mercer ',
      suffix: ' in 1906.',
    });

    expect(reanchorTextQuote('', anchor, 12)).toEqual({
      status: 'outdated',
      originRevisionId: 11,
      exact: 'built the oak bookcases',
      prefix: 'Clara Mercer ',
      suffix: ' in 1906.',
    });
  });

  it('reuses precomputed or lazily created NormalizedTextIndex without altering results', () => {
    const edited = 'Clara Mercer spent autumn building  the\noak bookcases in Alder Creek.';
    const exactAnchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'Clara Mercer',
      prefix: '',
      suffix: ' spent autumn',
      revision_id: 7,
    };
    const fallbackAnchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'Building the oak bookcases',
      prefix: 'autumn ',
      suffix: ' in Alder',
      revision_id: 7,
    };
    const outdatedAnchor: TextQuoteAnchor = {
      kind: 'text_quote',
      field: 'biography',
      exact: 'completely removed sentence',
      prefix: '',
      suffix: '',
      revision_id: 7,
    };

    const precomputed = createNormalizedTextIndex(edited);
    expect(reanchorTextQuote(edited, fallbackAnchor, 9, precomputed)).toEqual(
      reanchorTextQuote(edited, fallbackAnchor, 9)
    );
    expect(reanchorTextQuote(edited, outdatedAnchor, 9, precomputed)).toEqual(
      reanchorTextQuote(edited, outdatedAnchor, 9)
    );

    let computeCount = 0;
    let cached: ReturnType<typeof createNormalizedTextIndex> | undefined;
    const getLazyIndex = () => {
      if (!cached) {
        computeCount += 1;
        cached = createNormalizedTextIndex(edited);
      }
      return cached;
    };

    // Exact match does not invoke lazy normalizer
    expect(reanchorTextQuote(edited, exactAnchor, 9, getLazyIndex).status).toBe('anchored');
    expect(computeCount).toBe(0);

    // First fallback thread computes once; subsequent fallback and outdated threads reuse it
    const firstFallback = reanchorTextQuote(edited, fallbackAnchor, 9, getLazyIndex);
    const secondFallback = reanchorTextQuote(edited, fallbackAnchor, 9, getLazyIndex);
    const outdated = reanchorTextQuote(edited, outdatedAnchor, 9, getLazyIndex);
    expect(firstFallback).toEqual(reanchorTextQuote(edited, fallbackAnchor, 9));
    expect(secondFallback).toEqual(firstFallback);
    expect(outdated.status).toBe('outdated');
    expect(computeCount).toBe(1);
  });
});

describe('resolveHighlightSegments', () => {
  it('handles empty text and empty span lists while conserving text', () => {
    expect(resolveHighlightSegments('', [])).toEqual([]);

    const text = 'Alder farmhouse, 1898.';
    const plain = resolveHighlightSegments(text, []);
    expect(plain).toEqual([
      {
        start: 0,
        end: text.length,
        text,
        threadIds: [],
        primaryThreadId: null,
        hasResearchRequest: false,
        hasOpenRequest: false,
      },
    ]);
    assertTextConservation(text, plain);
  });

  it('partitions single, adjacent, overlapping, nested, and duplicate spans deterministically', () => {
    const text = '0123456789012345678901234';

    const single = resolveHighlightSegments(text, [
      { threadId: 't_c1', start: 5, end: 10, threadKind: 'comment', status: 'open' },
    ]);
    assertTextConservation(text, single);
    expect(single).toEqual([
      {
        start: 0,
        end: 5,
        text: '01234',
        threadIds: [],
        primaryThreadId: null,
        hasResearchRequest: false,
        hasOpenRequest: false,
      },
      {
        start: 5,
        end: 10,
        text: '56789',
        threadIds: ['t_c1'],
        primaryThreadId: 't_c1',
        hasResearchRequest: false,
        hasOpenRequest: false,
      },
      {
        start: 10,
        end: 25,
        text: '012345678901234',
        threadIds: [],
        primaryThreadId: null,
        hasResearchRequest: false,
        hasOpenRequest: false,
      },
    ]);

    const adjacent = resolveHighlightSegments(text, [
      { threadId: 't_a', start: 0, end: 5, threadKind: 'comment', status: 'resolved' },
      { threadId: 't_b', start: 5, end: 10, threadKind: 'research_request', status: 'in_progress' },
    ]);
    assertTextConservation(text, adjacent);
    expect(adjacent[0]?.threadIds).toEqual(['t_a']);
    expect(adjacent[1]?.threadIds).toEqual(['t_b']);
    expect(adjacent[1]?.hasResearchRequest).toBe(true);
    expect(adjacent[1]?.hasOpenRequest).toBe(true);

    const overlapping = resolveHighlightSegments(text, [
      { threadId: 't_comment', start: 5, end: 15, threadKind: 'comment', status: 'open' },
      { threadId: 't_req', start: 10, end: 20, threadKind: 'research_request', status: 'open' },
    ]);
    assertTextConservation(text, overlapping);
    expect(overlapping.map((s) => [s.start, s.end, s.primaryThreadId, s.threadIds])).toEqual([
      [0, 5, null, []],
      [5, 10, 't_comment', ['t_comment']],
      [10, 15, 't_req', ['t_req', 't_comment']],
      [15, 20, 't_req', ['t_req']],
      [20, 25, null, []],
    ]);

    const nestedAndDuplicates: HighlightSpanInput[] = [
      { threadId: 't_outer', start: 2, end: 20, threadKind: 'comment', status: 'open' },
      { threadId: 't_inner', start: 6, end: 12, threadKind: 'comment', status: 'open' },
      { threadId: 't_inner', start: 6, end: 12, threadKind: 'comment', status: 'open' },
      { threadId: 't_answered_req', start: 8, end: 12, threadKind: 'research_request', status: 'answered' },
      { threadId: 't_declined_comment', start: 8, end: 12, threadKind: 'comment', status: 'declined' },
      { threadId: 't_same_a', start: 14, end: 18, threadKind: 'comment', status: 'open' },
      { threadId: 't_same_b', start: 14, end: 18, threadKind: 'comment', status: 'open' },
    ];
    const nested = resolveHighlightSegments(text, nestedAndDuplicates);
    assertTextConservation(text, nested);

    const seg6to8 = nested.find((s) => s.start === 6 && s.end === 8);
    expect(seg6to8).toEqual({
      start: 6,
      end: 8,
      text: '67',
      threadIds: ['t_inner', 't_outer'],
      primaryThreadId: 't_inner',
      hasResearchRequest: false,
      hasOpenRequest: false,
    });

    const seg8to12 = nested.find((s) => s.start === 8 && s.end === 12);
    expect(seg8to12).toEqual({
      start: 8,
      end: 12,
      text: '8901',
      threadIds: ['t_answered_req', 't_inner', 't_outer', 't_declined_comment'],
      primaryThreadId: 't_answered_req',
      hasResearchRequest: true,
      hasOpenRequest: false,
    });

    const seg14to18 = nested.find((s) => s.start === 14 && s.end === 18);
    expect(seg14to18?.threadIds).toEqual(['t_same_a', 't_same_b', 't_outer']);
  });

  it('clamps out-of-bounds spans and ignores non-finite or empty spans', () => {
    const text = 'Mercer Mill';
    const segments = resolveHighlightSegments(text, [
      { threadId: 't_clamped', start: -5, end: 99, threadKind: 'comment', status: 'open' },
      { threadId: 't_nan', start: Number.NaN, end: 4, threadKind: 'comment', status: 'open' },
      { threadId: 't_empty', start: 4, end: 4, threadKind: 'comment', status: 'open' },
      { threadId: 't_rev', start: 8, end: 3, threadKind: 'comment', status: 'open' },
    ]);
    assertTextConservation(text, segments);
    expect(segments).toEqual([
      {
        start: 0,
        end: text.length,
        text,
        threadIds: ['t_clamped'],
        primaryThreadId: 't_clamped',
        hasResearchRequest: false,
        hasOpenRequest: false,
      },
    ]);
  });
});

describe('clampMediaRegion and resolveMediaRegionAnchor', () => {
  it('normalizes reversed drags, out-of-bounds drags, tiny clicks, and non-finite inputs', () => {
    expect(clampMediaRegion({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })).toEqual({
      x: 0.1,
      y: 0.2,
      w: 0.3,
      h: 0.4,
    });

    const reversed = clampMediaRegion({ x: 0.6, y: 0.7, w: -0.2, h: -0.3 });
    expect(reversed.x).toBeCloseTo(0.4, 10);
    expect(reversed.y).toBeCloseTo(0.4, 10);
    expect(reversed.w).toBeCloseTo(0.2, 10);
    expect(reversed.h).toBeCloseTo(0.3, 10);

    const outOfBounds = clampMediaRegion({ x: -0.2, y: 0.8, w: 0.5, h: 0.5 });
    expect(outOfBounds.x).toBeCloseTo(0, 10);
    expect(outOfBounds.y).toBeCloseTo(0.8, 10);
    expect(outOfBounds.w).toBeCloseTo(0.3, 10);
    expect(outOfBounds.h).toBeCloseTo(0.2, 10);

    const tinyCorner = clampMediaRegion({ x: 0.998, y: 0.999, w: 0.0005, h: 0.0005 });
    expect(tinyCorner.x).toBeCloseTo(0.99, 10);
    expect(tinyCorner.y).toBeCloseTo(0.99, 10);
    expect(tinyCorner.w).toBeCloseTo(0.01, 10);
    expect(tinyCorner.h).toBeCloseTo(0.01, 10);

    const tinyCenter = clampMediaRegion({ x: 0.5, y: 0.5, w: 0, h: 0 }, Number.NaN);
    expect(tinyCenter).toEqual({ x: 0.5, y: 0.5, w: 0.01, h: 0.01 });

    const nonFinite = clampMediaRegion({
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      w: Number.NaN,
      h: Number.NEGATIVE_INFINITY,
    });
    expect(nonFinite).toEqual({ x: 0, y: 0, w: 0.01, h: 0.01 });
  });

  it('resolves anchored current/reanchored states and outdated state when media file changed', () => {
    const anchor = MediaRegionAnchorSchema.parse({
      kind: 'media_region',
      media_id: 'med_vance_1902',
      x: 0.2,
      y: 0.15,
      w: 0.25,
      h: 0.3,
      revision_id: 6,
    });

    expect(resolveMediaRegionAnchor(anchor)).toEqual({
      status: 'anchored',
      mediaId: 'med_vance_1902',
      region: { x: 0.2, y: 0.15, w: 0.25, h: 0.3 },
      revisionState: 'current',
      originRevisionId: 6,
    });

    expect(resolveMediaRegionAnchor(anchor, { currentRevisionId: 9 })).toEqual({
      status: 'anchored',
      mediaId: 'med_vance_1902',
      region: { x: 0.2, y: 0.15, w: 0.25, h: 0.3 },
      revisionState: 'reanchored',
      originRevisionId: 6,
    });

    expect(
      resolveMediaRegionAnchor(anchor, {
        currentRevisionId: 10,
        mediaFileChanged: true,
      })
    ).toEqual({
      status: 'outdated',
      mediaId: 'med_vance_1902',
      region: { x: 0.2, y: 0.15, w: 0.25, h: 0.3 },
      originRevisionId: 6,
    });
  });
});
