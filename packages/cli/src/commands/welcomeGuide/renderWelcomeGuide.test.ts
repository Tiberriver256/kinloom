import { describe, expect, it } from 'vitest';
import { renderWelcomeGuideHtml, validateOfflineAndPrivacySafety } from './renderWelcomeGuide.js';
import type { CapturedStepArtifact } from './types.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeSampleSteps(): readonly CapturedStepArtifact[] {
  return [
    {
      stepNumber: 1,
      id: 'open-link',
      title: 'Open Your Family Link',
      summary: 'Open the link sent to you and select the top button.',
      screens: [
        {
          id: 'step-1-invite',
          caption: 'Invitation page',
          route: '/invite/demo-family-pass',
          authState: 'invite-gate',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1080,
          imageHeight: 720,
          callouts: [
            {
              number: 1,
              label: 'Open family archive',
              detail: 'Read immediately as a guest.',
              box: { x: 100, y: 100, width: 200, height: 40 },
            },
          ],
        },
      ],
    },
    {
      stepNumber: 5,
      id: 'tree-and-book',
      title: 'Explore the Tree & Book',
      summary: 'Use Tree and Books to explore together.',
      screens: [
        {
          id: 'step-5a-tree',
          caption: 'Family Tree',
          route: '/tree?surface=diagram',
          authState: 'authenticated',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1080,
          imageHeight: 720,
          callouts: [
            {
              number: 1,
              label: 'Tree',
              detail: 'Explore generations.',
              box: { x: 200, y: 20, width: 50, height: 28 },
            },
          ],
        },
        {
          id: 'step-5b-books',
          caption: 'Family Book',
          route: '/books',
          authState: 'authenticated',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1080,
          imageHeight: 820,
          callouts: [
            {
              number: 1,
              label: 'Read in browser',
              detail: 'Open the book reader.',
              box: { x: 220, y: 500, width: 140, height: 38 },
            },
          ],
        },
      ],
    },
  ];
}

describe('renderWelcomeGuide', () => {
  it('renders a 100% offline HTML document with escaped entities, site URL, steward, and legend items', () => {
    const html = renderWelcomeGuideHtml({
      archiveTitle: 'Alder & Stone <Archive>',
      siteUrl: 'https://archive.example.com/',
      steward: 'Alex Garcia',
      accentColor: '#7A4612',
      steps: makeSampleSteps(),
    });

    expect(html).toContain('Alder &amp; Stone &lt;Archive&gt;');
    expect(html).toContain('https://archive.example.com');
    expect(html).toContain('Ask <strong>Alex Garcia</strong>');
    expect(html).toContain('--wg-accent: #7A4612;');
    expect(html).toContain('wg-step-multi');
    expect(html).toContain('Family Tree');
    expect(html).toContain('Family Book');

    const check = validateOfflineAndPrivacySafety(html, ['Sidney Jones', 'Zhang Wei']);
    expect(check).toEqual({ ok: true, violations: [], livingLeaks: [] });
  });

  it('handles empty title, missing steward, invalid display URLs, and invalid accent color safely', () => {
    const html = renderWelcomeGuideHtml({
      archiveTitle: '   ',
      siteUrl: 'javascript:alert(1)',
      steward: '  ',
      accentColor: 'red',
      steps: makeSampleSteps(),
    });

    expect(html).toContain('<title>Family Archive — Family Welcome Guide</title>');
    expect(html).not.toContain('Archive address:');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('Ask the family member who sent your invitation');
    expect(html).toContain('--wg-accent: #C93B2B;');

    const malformedUrlHtml = renderWelcomeGuideHtml({
      archiveTitle: 'Alder Archive',
      siteUrl: 'not a valid url',
      steps: makeSampleSteps(),
    });
    expect(malformedUrlHtml).not.toContain('Archive address:');
  });

  it('rejects scripts, external assets, missing/non-data-URI images, and living-person name leaks', () => {
    const dirtyHtml = `<!doctype html><html><head><style>@import url(https://cdn.example.com/a.css);</style></head>
      <body>
        <script>alert(1)</script>
        <img src="https://archive.example.com/photo.png" />
        <p>Welcome Sidney Jones to the archive.</p>
      </body></html>`;

    const result = validateOfflineAndPrivacySafety(dirtyHtml, ['Sidney Jones', 'Al', 'Zhang Wei']);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.includes('<script>'))).toBe(true);
    expect(result.violations.some((v) => v.includes('external src/poster'))).toBe(true);
    expect(result.violations.some((v) => v.includes('@import'))).toBe(true);
    expect(result.violations.some((v) => v.includes('base64 data URI'))).toBe(true);
    expect(result.livingLeaks).toEqual(['Sidney Jones']);

    const noImages = validateOfflineAndPrivacySafety('<html><body><p>Hello</p></body></html>', []);
    expect(noImages.ok).toBe(false);
    expect(noImages.violations).toContain('Rendered welcome guide contains zero embedded <img> screenshots.');
  });
});
