import type { CompiledWeeklyDigest, DigestBullet, DigestSection, DigestSectionKind } from '@kinloom/core';
// @ts-expect-error jsdom does not ship bundled TypeScript declarations in @kinloom/server
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  renderWeeklyDigestEmail,
  UNSUBSCRIBE_URL_PLACEHOLDER,
  WEEKLY_DIGEST_HTML_MAX_BYTES,
  type WeeklyDigestEmailRenderOptions,
} from './emailTemplate.js';

interface JsdomElement {
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): JsdomElement | null;
  querySelectorAll(selector: string): Iterable<JsdomElement>;
}

interface JsdomDocument {
  readonly documentElement: JsdomElement;
  readonly body: JsdomElement;
  querySelector(selector: string): JsdomElement | null;
  querySelectorAll(selector: string): Iterable<JsdomElement>;
}

const DEFAULT_WINDOW_START = '2026-11-29T00:00:00.000Z';
const DEFAULT_WINDOW_END = '2026-12-06T00:00:00.000Z';

function makeBullet(
  overrides: Partial<DigestBullet> & { id: string; kind: DigestSectionKind }
): DigestBullet {
  return {
    title: `Update ${overrides.id}`,
    notes: null,
    attribution: 'Clara Jones',
    authorType: 'human',
    createdAt: '2026-12-03T12:00:00.000Z',
    effectiveAt: '2026-12-03T12:00:00.000Z',
    batchIds: [`batch_${overrides.id}`],
    revisionIds: [1],
    distinctPeopleCount: 1,
    linkedRecords: [
      {
        entityType: 'person',
        entityId: `person_${overrides.id}`,
        label: `Sidney Jones (${overrides.id})`,
        path: `/person/sidney-jones-${overrides.id}`,
      },
    ],
    extraLinkedRecordCount: 0,
    ...overrides,
  };
}

function makeSection(
  kind: DigestSectionKind,
  bullets: DigestBullet[],
  overrides: Partial<DigestSection> = {}
): DigestSection {
  const headings: Record<DigestSectionKind, string> = {
    addition: 'New People, Places & Photos',
    story: 'New Stories & Memories',
    research: 'New Research & Sources',
    fix: 'Corrections & Fixes',
  };
  return {
    kind,
    heading: headings[kind],
    bullets,
    totalCount: bullets.length + (overrides.overflowCount ?? 0),
    overflowCount: 0,
    overflowLabel: null,
    overflowPath: null,
    ...overrides,
  };
}

function makeDigest(
  sections: DigestSection[],
  overrides: Partial<CompiledWeeklyDigest> = {}
): CompiledWeeklyDigest {
  const totalVisibleBullets = sections.reduce((sum, s) => sum + s.bullets.length, 0);
  const totalSubstantiveItems = sections.reduce((sum, s) => sum + s.totalCount, 0);
  return {
    subject: 'The Jones Family Archive Weekly Updates — Nov 29 – Dec 6, 2026',
    subjectFallbackUsed: false,
    dateRange: 'Nov 29 – Dec 6, 2026',
    windowStart: DEFAULT_WINDOW_START,
    windowEnd: DEFAULT_WINDOW_END,
    isEmpty: totalSubstantiveItems === 0,
    totalSubstantiveItems,
    totalVisibleBullets,
    sections,
    includedBatchIds: sections.flatMap((s) => s.bullets.flatMap((b) => b.batchIds)),
    excluded_summary: {
      privacy: 0,
      system_seed: 0,
      chore: 0,
      reverted: 0,
      create_delete_cancelled: 0,
      previously_included: 0,
      unreviewed_agent: 0,
      outside_window: 0,
    },
    excluded_items: [],
    held_unreviewed_batches: [],
    duplicate_event_warnings: [],
    ...overrides,
  };
}

function makeOptions(
  overrides: Partial<WeeklyDigestEmailRenderOptions> = {}
): WeeklyDigestEmailRenderOptions {
  return {
    siteOrigin: 'https://archive.example.org',
    siteTitle: 'The Jones Family Archive',
    archiveMode: 'public',
    displayName: 'Eleanor',
    ...overrides,
  };
}

function parseDocument(html: string): JsdomDocument {
  return new JSDOM(html).window.document as JsdomDocument;
}

describe('renderWeeklyDigestEmail', () => {
  it('renders canonical section order, accessibility structure, dark-mode tokens, VML CTA, related links, and matching text/plain URLs', () => {
    // Intentionally supply sections out of canonical order to verify renderer enforces order
    const digest = makeDigest([
      makeSection('fix', [
        makeBullet({
          id: 'fix-1',
          kind: 'fix',
          title: 'Corrected 1880 census birth year for Sidney Jones',
          attribution: 'Archive Research Assistant (reviewed by Clara)',
          authorType: 'agent',
        }),
      ]),
      makeSection('research', [
        makeBullet({
          id: 'res-1',
          kind: 'research',
          title: 'Added 1880 US Federal Census transcription',
          notes: 'Confirms household residence in Hudsonville, Michigan.',
          linkedRecords: [
            {
              entityType: 'person',
              entityId: 'p1',
              label: 'Sidney Jones',
              path: '/person/sidney-jones',
            },
            {
              entityType: 'source',
              entityId: 's1',
              label: '1880 Census',
              path: '/sources/1880-census',
            },
          ],
          extraLinkedRecordCount: 2,
        }),
      ]),
      makeSection('addition', [
        makeBullet({
          id: 'add-1',
          kind: 'addition',
          title: 'Added 1912 farmhouse portrait',
        }),
      ]),
      makeSection('story', [
        makeBullet({
          id: 'story-1',
          kind: 'story',
          title: 'Published Granddad’s Orchard Harvest memory',
        }),
      ]),
    ]);

    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        archiveMode: 'private',
        displayName: 'Eleanor',
        unsubscribeUrl: 'https://archive.example.org/api/plugins/weekly-digest/unsubscribe?token=abc123',
      })
    );

    expect(rendered.subject).toBe(digest.subject);
    expect(rendered.trimmedCount).toBe(0);
    expect(rendered.htmlBytes).toBe(Buffer.byteLength(rendered.html, 'utf8'));
    expect(rendered.htmlBytes).toBeLessThan(WEEKLY_DIGEST_HTML_MAX_BYTES);

    const doc = parseDocument(rendered.html);

    // Language & color-scheme meta tags
    expect(doc.documentElement.getAttribute('lang')).toBe('en');
    expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light dark');
    expect(doc.querySelector('meta[name="supported-color-schemes"]')?.getAttribute('content')).toBe(
      'light dark'
    );

    // Dark-mode CSS tokens, Outlook overrides, .kl-link dark override, Apple data-detector reset
    const styleText = doc.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('@media (prefers-color-scheme: dark)');
    expect(styleText).toContain('[data-ogsc]');
    expect(styleText).toContain('[data-ogsb]');
    expect(styleText).toContain('#171614');
    expect(styleText).toContain('#1F1D1A');
    expect(styleText).toContain('#E4DDD0');
    expect(styleText).toContain('#D7CEC0');
    expect(styleText).toContain('.kl-link{color:#F6D191 !important;}');
    expect(styleText).toContain('[data-ogsc] .kl-link{color:#F6D191 !important;}');
    expect(styleText).toContain('a[x-apple-data-detectors]');
    expect(styleText).toContain('-webkit-text-size-adjust:100%');

    // Light-mode tokens & body typography
    const bodyStyle = doc.body.getAttribute('style') ?? '';
    expect(bodyStyle).toContain('font-size:17px');
    expect(bodyStyle).toContain('line-height:1.65');
    expect(bodyStyle).toContain('mso-line-height-rule:exactly');
    expect(bodyStyle).toContain('#23272E');
    expect(rendered.html).toContain('max-width:580px');
    expect(rendered.html).toContain('#FCF9F2');
    expect(rendered.html).toContain('#1B2A41');

    // Hidden preheader summarizing week's count
    const preheader = doc.querySelector('[data-digest-preheader="true"]');
    expect(preheader?.textContent).toContain('4 family archive updates');
    expect(preheader?.getAttribute('style')).toContain('display:none');

    // Salutation rendered when displayName is provided
    expect(doc.querySelector('[data-digest-salutation="true"]')?.textContent).toBe('Hi Eleanor,');
    expect(rendered.text).toContain('Hi Eleanor,');

    // Canonical section order: addition -> story -> research -> fix
    const renderedSectionKinds = [...doc.querySelectorAll('[data-digest-section]')].map((el) =>
      el.getAttribute('data-digest-section')
    );
    expect(renderedSectionKinds).toEqual(['addition', 'story', 'research', 'fix']);

    // Every layout <table> has role="presentation"
    const tables = [...doc.querySelectorAll('table')];
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      expect(table.getAttribute('role')).toBe('presentation');
    }

    // Related records line uses underlined links with line-height: 1.8 and +N more
    const researchSection = doc.querySelector('[data-digest-section="research"]');
    expect(researchSection?.textContent).toContain('Related: Sidney Jones');
    expect(researchSection?.textContent).toContain('1880 Census');
    expect(researchSection?.textContent).toContain('+2 more');
    const relatedParagraph = [...(researchSection?.querySelectorAll('p') ?? [])].find((p) =>
      p.textContent?.includes('Related:')
    );
    expect(relatedParagraph?.getAttribute('style')).toContain('line-height:1.8');

    // Private-archive sign-in expectation note
    const privateNote = doc.querySelector('[data-private-archive-note="true"]');
    expect(privateNote?.textContent).toContain(
      'Because this is a private family archive, you may be asked to sign in with your email to read full records.'
    );
    expect(rendered.text).toContain(
      'Because this is a private family archive, you may be asked to sign in with your email to read full records.'
    );

    // Bulletproof table + Outlook MSO VML 48px primary CTA
    expect(rendered.html).toContain('<!--[if mso]>');
    expect(rendered.html).toContain('<v:roundrect');
    expect(rendered.html).toContain('height:48px');
    const ctaLink = doc.querySelector('a.kl-cta');
    expect(ctaLink?.textContent).toBe('Open the Family Archive');
    expect(ctaLink?.getAttribute('href')).toBe('https://archive.example.org/');
    expect(ctaLink?.getAttribute('style')).toContain('min-height:48px');

    // Warm reply footer and >= 14px font-size floor across the entire document
    const footer = doc.querySelector('[data-digest-footer="true"]');
    expect(footer?.textContent).toContain('Have a memory or correction to share? Reply to this email.');
    expect(rendered.text).toContain('Have a memory or correction to share? Reply to this email.');

    const fontSizeMatches = [...rendered.html.matchAll(/font-size:\s*(\d+)px/gi)];
    expect(fontSizeMatches.length).toBeGreaterThan(0);
    for (const match of fontSizeMatches) {
      expect(Number(match[1])).toBeGreaterThanOrEqual(14);
    }

    // All HTML links are canonical HTTPS and appear on standalone lines in text/plain
    const htmlLinks = [...doc.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? '');
    expect(htmlLinks.length).toBeGreaterThanOrEqual(5);
    const plainLines = new Set(rendered.text.split('\n').map((line) => line.trim()));
    for (const href of htmlLinks) {
      expect(href.startsWith('https://')).toBe(true);
      expect(plainLines.has(href)).toBe(true);
    }
  });

  it('omits salutation when displayName is null/empty, omits private note for public archives, skips empty sections, and preserves {{UNSUBSCRIBE_URL}} placeholder', () => {
    const digest = makeDigest([
      makeSection(
        'addition',
        [
          makeBullet({
            id: 'add-1',
            kind: 'addition',
            linkedRecords: [],
          }),
        ],
        { heading: '' }
      ),
      makeSection('story', []),
      makeSection('research', [], {
        overflowCount: 1,
        overflowLabel: '+1 more research update — View all in Recent Changes',
        overflowPath: `/changes?from=${encodeURIComponent(DEFAULT_WINDOW_START)}&to=${encodeURIComponent(DEFAULT_WINDOW_END)}&change_kind=research`,
      }),
    ]);

    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        siteTitle: '   ',
        archiveMode: 'public',
        displayName: null,
        unsubscribeUrl: undefined,
      })
    );

    const doc = parseDocument(rendered.html);
    expect(doc.querySelector('h1')?.textContent).toBe('Family Archive');
    expect(doc.querySelector('[data-digest-salutation="true"]')).toBeNull();
    expect(rendered.html).not.toContain('Hi ,');
    expect(rendered.text).not.toContain('Hi ,');

    expect(doc.querySelector('[data-private-archive-note="true"]')).toBeNull();
    expect(rendered.text).not.toContain('private family archive');

    // Empty story section is omitted; addition uses default heading; research renders overflow link
    const sectionKinds = [...doc.querySelectorAll('[data-digest-section]')].map((el) =>
      el.getAttribute('data-digest-section')
    );
    expect(sectionKinds).toEqual(['addition', 'research']);
    expect(doc.querySelector('[data-digest-section="addition"] h2')?.textContent).toBe(
      'New People, Places & Photos'
    );
    expect(rendered.html).not.toContain('Related:');

    const unsubLink = [...doc.querySelectorAll('a[href]')].find((a) =>
      a.textContent?.includes('Unsubscribe')
    );
    expect(unsubLink?.getAttribute('href')).toBe(UNSUBSCRIBE_URL_PLACEHOLDER);
    expect(rendered.text.split('\n')).toContain(UNSUBSCRIBE_URL_PLACEHOLDER);
  });

  it('uses singular update phrasing in preheader and cleanly handles an artificially tight byte budget when all bullets trim out', () => {
    const digest = makeDigest([
      makeSection('fix', [
        makeBullet({
          id: 'single-1',
          kind: 'fix',
          linkedRecords: [],
        }),
      ]),
    ]);

    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        maxHtmlBytes: 256,
      })
    );

    const doc = parseDocument(rendered.html);
    expect(doc.querySelector('[data-digest-preheader="true"]')?.textContent).toContain(
      '1 family archive update'
    );
    expect(rendered.trimmedCount).toBe(1);
    expect([...doc.querySelectorAll('[data-digest-bullet]')]).toHaveLength(0);
    expect(rendered.html).toContain('+1 more correction — View all in Recent Changes');
  });

  it('enforces <= 5 bullets per section and <= 15 total bullets by moving excess items into per-section overflow links', () => {
    // 4 sections * 6 bullets each = 24 bullets -> capped to <= 5/section and <= 15 total
    const kinds: DigestSectionKind[] = ['addition', 'story', 'research', 'fix'];
    const sections = kinds.map((kind, kindIdx) =>
      makeSection(
        kind,
        Array.from({ length: 6 }, (_, i) =>
          makeBullet({
            id: `${kind}-${i + 1}`,
            kind,
            authorType: i < 4 ? 'human' : 'agent',
            distinctPeopleCount: i === 0 ? 5 : 2,
            createdAt: `2026-12-0${Math.min(6, kindIdx + 1)}T12:00:00.000Z`,
          })
        )
      )
    );

    const digest = makeDigest(sections);
    const rendered = renderWeeklyDigestEmail(digest, makeOptions());
    const doc = parseDocument(rendered.html);

    const renderedSections = [...doc.querySelectorAll('[data-digest-section]')];
    expect(renderedSections.length).toBe(4);

    let totalBullets = 0;
    for (const sec of renderedSections) {
      const count = [...sec.querySelectorAll('[data-digest-bullet]')].length;
      expect(count).toBeLessThanOrEqual(5);
      totalBullets += count;
    }
    expect(totalBullets).toBeLessThanOrEqual(15);
    expect(rendered.trimmedCount).toBe(9);
    expect(rendered.html).toContain('View all in Recent Changes');
    expect(rendered.text).toContain('View all in Recent Changes');
  });

  it('enforces the hard < 80 KB UTF-8 HTML ceiling on a large 15-item verbose payload and keeps text/plain in sync', () => {
    const verboseParagraph =
      'Transcribed original archival ledger entry with detailed geographic coordinates, witness signatures, and parish register cross-references. '.repeat(
        60
      );

    const kinds: DigestSectionKind[] = ['addition', 'story', 'research', 'fix'];
    const counts = [4, 4, 4, 3]; // 15 items total
    const sections = kinds.map((kind, sIdx) =>
      makeSection(
        kind,
        Array.from({ length: counts[sIdx] ?? 0 }, (_, i) =>
          makeBullet({
            id: `${kind}-verbose-${i + 1}`,
            kind,
            title: `Verbose archival entry ${kind} #${i + 1} with comprehensive family lineage details`,
            notes: verboseParagraph,
            authorType: sIdx === 0 && i === 0 ? 'human' : 'agent',
            distinctPeopleCount: sIdx === 0 && i === 0 ? 5 : 1,
            createdAt: `2026-12-0${sIdx + 1}T0${i}:00:00.000Z`,
          })
        )
      )
    );

    const digest = makeDigest(sections);
    const rendered = renderWeeklyDigestEmail(digest, makeOptions());

    expect(rendered.htmlBytes).toBe(Buffer.byteLength(rendered.html, 'utf8'));
    expect(rendered.htmlBytes).toBeLessThan(WEEKLY_DIGEST_HTML_MAX_BYTES);
    expect(rendered.trimmedCount).toBeGreaterThan(0);

    const doc = parseDocument(rendered.html);
    // Highest-ranked human bullet survives while lower-ranked verbose items trim to overflow
    expect(doc.querySelector('[data-digest-bullet="addition-verbose-1"]')).not.toBeNull();
    expect(rendered.html).toContain('View all in Recent Changes');

    // Verify all links in trimmed HTML appear verbatim on standalone lines in text/plain
    const htmlLinks = [...doc.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? '');
    const plainLines = new Set(rendered.text.split('\n').map((line) => line.trim()));
    for (const href of htmlLinks) {
      expect(plainLines.has(href)).toBe(true);
    }
  });

  it('strictly escapes all dynamic HTML text and URLs with zero unescaped injection', () => {
    const xssTitle = '<script>alert("xss")</script> & <img src=x onerror=alert(1)>';
    const xssNotes = 'Notes with "quotes" & \'apostrophes\' <iframe src="javascript:alert(1)"></iframe>';
    const xssLabel = '<b>Sidney & "Mary"</b>';

    const digest = makeDigest(
      [
        makeSection('story', [
          makeBullet({
            id: 'xss-1',
            kind: 'story',
            title: xssTitle,
            notes: xssNotes,
            attribution: '<svg onload=alert(1)>Clara',
            linkedRecords: [
              {
                entityType: 'person',
                entityId: 'p-xss',
                label: xssLabel,
                path: '/person/sidney-jones?ref=a&b="c"',
              },
            ],
          }),
        ]),
      ],
      {
        subject: 'Weekly Updates <script>evil()</script>',
        dateRange: 'Nov 29 < Dec 6, 2026',
      }
    );

    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        siteTitle: 'Jones <script>bad()</script> Archive',
        displayName: '<b>Eleanor</b>',
      })
    );

    const doc = parseDocument(rendered.html);
    expect([...doc.querySelectorAll('script')]).toHaveLength(0);
    expect([...doc.querySelectorAll('img')]).toHaveLength(0);
    expect([...doc.querySelectorAll('iframe')]).toHaveLength(0);
    expect([...doc.querySelectorAll('svg')]).toHaveLength(0);
    expect([...doc.querySelectorAll('b')]).toHaveLength(0);

    // Escaped literal text renders safely as textContent
    expect(doc.body.textContent).toContain(xssTitle);
    expect(doc.body.textContent).toContain(xssLabel);
    expect(doc.querySelector('[data-digest-salutation="true"]')?.textContent).toBe('Hi <b>Eleanor</b>,');
  });

  it('rejects non-HTTPS origins, invalid unsubscribe URLs, and protocol-relative paths', () => {
    const digest = makeDigest([makeSection('addition', [makeBullet({ id: 'add-1', kind: 'addition' })])]);

    expect(() =>
      renderWeeklyDigestEmail(digest, makeOptions({ siteOrigin: 'http://archive.example.org' }))
    ).toThrow(/HTTPS/i);

    expect(() => renderWeeklyDigestEmail(digest, makeOptions({ siteOrigin: 'not-a-url' }))).toThrow(
      /Invalid siteOrigin/i
    );

    expect(() =>
      renderWeeklyDigestEmail(
        digest,
        makeOptions({ unsubscribeUrl: 'http://archive.example.org/unsubscribe' })
      )
    ).toThrow(/HTTPS/i);

    expect(() => renderWeeklyDigestEmail(digest, makeOptions({ unsubscribeUrl: 'not-a-valid-url' }))).toThrow(
      /Invalid unsubscribeUrl/i
    );

    const badPathDigest = makeDigest([
      makeSection('addition', [
        makeBullet({
          id: 'bad-path',
          kind: 'addition',
          linkedRecords: [
            {
              entityType: 'person',
              entityId: 'p1',
              label: 'Evil',
              path: '//evil.example/phish',
            },
          ],
        }),
      ]),
    ]);

    expect(() => renderWeeklyDigestEmail(badPathDigest, makeOptions())).toThrow(
      /Invalid relative archive path/i
    );
  });

  it('renders two-column framed 76px thumbnails with signed HTTPS URLs, descriptive alt text, dark-mode CSS, clean plain text, and graceful text-only fallback', () => {
    const digest = makeDigest([
      makeSection('addition', [
        makeBullet({
          id: 'photo-1',
          kind: 'addition',
          title: 'Added 1924 Homestead Photograph',
          notes: 'Front porch gathering after the barn raising in October 1924.',
          previewMedia: {
            mediaId: 'm_homestead',
            path: '/media/homestead-1924-thumb.jpg',
            alt: '1924 Homestead Photograph',
            targetPath: '/person/arthur-jones',
          },
        }),
        makeBullet({
          id: 'text-only-1',
          kind: 'addition',
          title: 'Added Census Record for 1930',
          notes: 'Transcribed household listing for Maple Creek township.',
        }),
      ]),
    ]);

    const signedUrl =
      'https://archive.example.org/api/plugins/weekly-digest/media-preview?token=signed-homestead-token';
    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        archiveMode: 'private',
        resolvePreviewMediaUrl: (preview) =>
          preview.path === '/media/homestead-1924-thumb.jpg' ? signedUrl : null,
      })
    );

    expect(rendered.htmlBytes).toBeLessThan(WEEKLY_DIGEST_HTML_MAX_BYTES);
    expect(rendered.html).toContain(
      '.kl-thumb-frame{background-color:#2A2723 !important;border-color:#3A3630 !important;}'
    );

    const doc = parseDocument(rendered.html);
    const photoRow = doc.querySelector('tr[data-digest-bullet="photo-1"]');
    expect(photoRow?.getAttribute('data-digest-has-thumbnail')).toBe('true');

    const img = photoRow?.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(signedUrl);
    expect(img?.getAttribute('alt')).toBe('1924 Homestead Photograph');
    expect(img?.getAttribute('width')).toBe('76');
    expect(img?.getAttribute('height')).toBe('76');

    const thumbLink = photoRow?.querySelector('td.kl-thumb-frame a');
    expect(thumbLink?.getAttribute('href')).toBe('https://archive.example.org/person/arthur-jones');

    const textOnlyRow = doc.querySelector('tr[data-digest-bullet="text-only-1"]');
    expect(textOnlyRow?.getAttribute('data-digest-has-thumbnail')).toBeNull();
    expect(textOnlyRow?.querySelector('img')).toBeNull();

    // Plain-text output stays clean with no raw image URLs or HTML markup
    expect(rendered.text).not.toContain('media-preview');
    expect(rendered.text).not.toContain('homestead-1924-thumb.jpg');
    expect(rendered.text).not.toContain('<img');
  });

  it('caps inline thumbnails at 6 per digest prioritizing human additions and stories, and fails closed on private archives without a signed resolver', () => {
    const makeThumbBullet = (
      id: string,
      kind: DigestSectionKind,
      authorType: 'human' | 'agent' = 'human',
      createdAt = '2026-12-03T12:00:00.000Z'
    ) =>
      makeBullet({
        id,
        kind,
        authorType,
        createdAt,
        previewMedia: {
          mediaId: `m_${id}`,
          path: `/media/${id}.jpg`,
          alt: `Photo ${id}`,
          targetPath: `/person/sidney-jones-${id}`,
        },
      });

    const digest = makeDigest([
      makeSection('addition', [
        makeThumbBullet('add-h1', 'addition', 'human', '2026-12-05T12:00:00.000Z'),
        makeThumbBullet('add-h2', 'addition', 'human', '2026-12-04T12:00:00.000Z'),
        makeThumbBullet('add-h3', 'addition', 'human', '2026-12-03T12:00:00.000Z'),
        makeThumbBullet('add-a1', 'addition', 'agent', '2026-12-06T12:00:00.000Z'),
      ]),
      makeSection('story', [
        makeThumbBullet('story-h1', 'story', 'human', '2026-12-05T12:00:00.000Z'),
        makeThumbBullet('story-h2', 'story', 'human', '2026-12-04T12:00:00.000Z'),
        makeThumbBullet('story-h3', 'story', 'human', '2026-12-03T12:00:00.000Z'),
      ]),
      makeSection('research', [makeThumbBullet('res-h1', 'research', 'human', '2026-12-06T12:00:00.000Z')]),
      makeSection('fix', [makeThumbBullet('fix-h1', 'fix', 'human', '2026-12-06T12:00:00.000Z')]),
    ]);

    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        archiveMode: 'private',
        resolvePreviewMediaUrl: (p) =>
          `https://archive.example.org/api/plugins/weekly-digest/media-preview?token=${encodeURIComponent(p.mediaId)}`,
      })
    );

    const doc = parseDocument(rendered.html);
    const thumbRows = [...doc.querySelectorAll('tr[data-digest-has-thumbnail="true"]')];
    expect(thumbRows).toHaveLength(6);
    const selectedIds = thumbRows.map((row) => row.getAttribute('data-digest-bullet'));
    expect(selectedIds).toEqual(['add-h1', 'add-h2', 'add-h3', 'story-h1', 'story-h2', 'story-h3']);

    // Private archive without resolvePreviewMediaUrl fails closed (emits zero <img> tags)
    const privateNoResolver = renderWeeklyDigestEmail(digest, makeOptions({ archiveMode: 'private' }));
    const privateDoc = parseDocument(privateNoResolver.html);
    expect([...privateDoc.querySelectorAll('img')]).toHaveLength(0);

    // Cross-origin or non-HTTPS resolver URLs are rejected fail-closed
    const badResolver = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        archiveMode: 'private',
        resolvePreviewMediaUrl: () => 'https://evil.example.net/steal.jpg',
      })
    );
    expect([...parseDocument(badResolver.html).querySelectorAll('img')]).toHaveLength(0);
  });

  it('stays under the HTML byte ceiling when trimming bullets with thumbnails', () => {
    const bullets = Array.from({ length: 5 }, (_, i) =>
      makeBullet({
        id: `trim-thumb-${i + 1}`,
        kind: 'addition',
        notes: 'A'.repeat(1200),
        previewMedia: {
          mediaId: `m_trim_${i + 1}`,
          path: `/media/trim-${i + 1}.jpg`,
          alt: `Trimmed photo ${i + 1}`,
          targetPath: `/person/sidney-jones-${i + 1}`,
        },
      })
    );
    const digest = makeDigest([makeSection('addition', bullets)]);
    const maxBytes = 10_000;
    const rendered = renderWeeklyDigestEmail(
      digest,
      makeOptions({
        archiveMode: 'private',
        maxHtmlBytes: maxBytes,
        resolvePreviewMediaUrl: (p) =>
          `https://archive.example.org/api/plugins/weekly-digest/media-preview?token=${encodeURIComponent(p.mediaId)}`,
      })
    );

    expect(rendered.htmlBytes).toBeLessThan(maxBytes);
    expect(rendered.trimmedCount).toBeGreaterThan(0);
  });
});
