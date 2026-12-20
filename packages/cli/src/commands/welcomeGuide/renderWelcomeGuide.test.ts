import { QR_MAX_UTF8_BYTES, renderQrCodeSvg } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { CliValidationError } from '../../errors.js';
import {
  renderWelcomeGuideHtml,
  sanitizeDisplayUrl,
  validateOfflineAndPrivacySafety,
  validateWelcomeGuideUrl,
} from './renderWelcomeGuide.js';
import type { CapturedStepArtifact } from './types.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeSampleSteps(): readonly CapturedStepArtifact[] {
  return [
    {
      stepNumber: 1,
      badgeLabel: 'Start',
      id: 'step-1-open-invite',
      title: 'Open Your Family Invitation Link',
      summary: 'Open the family invitation link sent to you.',
      screens: [
        {
          id: 'step-1-open-invite',
          caption: 'Your family invitation page',
          route: '/invite/demo-family-pass',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1680,
          imageHeight: 1240,
          callouts: [
            {
              number: 1,
              label: 'Create or sign in to your family account',
              detail: 'Use Google or any email address.',
              box: { x: 100, y: 100, width: 200, height: 40 },
            },
          ],
        },
      ],
    },
    {
      stepNumber: 4,
      badgeLabel: 'Option B · Step 2',
      id: 'step-4-email-confirm',
      title: 'Check Your Inbox & Select Continue',
      summary: 'Open the email and select Continue.',
      pageBreakBefore: true,
      screens: [
        {
          id: 'step-4a-email-sent',
          caption: '1. Sign-in link sent',
          route: '/invite/demo-family-pass',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1360,
          imageHeight: 940,
          callouts: [
            {
              number: 1,
              label: 'Check your email',
              detail: 'Open your inbox and select the link inside.',
              box: { x: 160, y: 200, width: 280, height: 90 },
            },
          ],
        },
        {
          id: 'step-4b-email-confirm',
          caption: '2. Confirmation page',
          route: '/api/auth/magic-link/verify?token=demo-token',
          imageDataUri: TINY_PNG_DATA_URI,
          imageMimeType: 'image/png',
          imageWidth: 1360,
          imageHeight: 940,
          callouts: [
            {
              number: 2,
              label: 'Continue to archive',
              detail: 'Select Continue to finish signing in.',
              box: { x: 180, y: 310, width: 260, height: 44 },
            },
          ],
        },
      ],
    },
  ];
}

describe('renderWelcomeGuide', () => {
  it('renders a 100% offline 2-page Account Sign-Up Guide with escaped entities, site URL, steward, and side-by-side screens', () => {
    const html = renderWelcomeGuideHtml({
      archiveTitle: 'Alder & Stone <Archive>',
      siteUrl: 'https://archive.example.com/',
      steward: 'Alex Garcia',
      accentColor: '#7A4612',
      steps: makeSampleSteps(),
    });

    expect(html).toContain('Account Sign-Up Guide');
    expect(html).toContain('Alder &amp; Stone &lt;Archive&gt;');
    expect(html).toContain(
      '<a class="wg-site-link" href="https://archive.example.com" target="_blank" rel="noopener noreferrer"><code>https://archive.example.com</code></a>'
    );
    expect(html).toContain('class="wg-qr-card"');
    expect(html).toContain(
      renderQrCodeSvg('https://archive.example.com', { darkColor: '#1C1B18', lightColor: '#FFFFFF' })
    );
    expect(html).toContain('Ask <strong>Alex Garcia</strong>');
    expect(html).toContain('--wg-accent: #7A4612;');
    expect(html).toContain('wg-page-break');
    expect(html).toContain('wg-screens-pair');
    expect(html).toContain('1. Sign-in link sent');
    expect(html).toContain('2. Confirmation page');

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

    expect(html).toContain('<title>Family Archive — Account Sign-Up Guide</title>');
    expect(html).not.toContain('<p class="wg-site-pill">');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('Ask the family member who sent your invitation');
    expect(html).toContain('--wg-accent: #C93B2B;');

    const malformedUrlHtml = renderWelcomeGuideHtml({
      archiveTitle: 'Alder Archive',
      siteUrl: 'not a valid url',
      steps: makeSampleSteps(),
    });
    expect(malformedUrlHtml).not.toContain('<p class="wg-site-pill">');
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

  it('renders a clickable private invitation link and encodes inviteUrl in the inline QR card', () => {
    const inviteUrl = 'https://archive.example.com/invite/family-pass-2026';
    const html = renderWelcomeGuideHtml({
      archiveTitle: 'Alder Family Archive',
      siteUrl: 'https://archive.example.com',
      inviteUrl,
      steps: makeSampleSteps(),
    });

    expect(html).toContain('Private invitation link:');
    expect(html).toContain(
      `<a class="wg-invite-link" href="${inviteUrl}" target="_blank" rel="noopener noreferrer"><code>${inviteUrl}</code></a>`
    );
    expect(html).toContain(renderQrCodeSvg(inviteUrl, { darkColor: '#1C1B18', lightColor: '#FFFFFF' }));
    expect(html).toContain('Scan invitation link');

    const check = validateOfflineAndPrivacySafety(html, ['Sidney Jones']);
    expect(check).toEqual({ ok: true, violations: [], livingLeaks: [] });
  });

  it('omits the QR card when includeQr is false or when neither URL is available', () => {
    const noQrHtml = renderWelcomeGuideHtml({
      archiveTitle: 'Alder Family Archive',
      siteUrl: 'https://archive.example.com',
      inviteUrl: 'https://archive.example.com/invite/pass-1',
      includeQr: false,
      steps: makeSampleSteps(),
    });
    expect(noQrHtml).not.toContain('class="wg-qr-card"');
    expect(noQrHtml).not.toContain('<svg ');
    expect(noQrHtml).toContain('href="https://archive.example.com"');
    expect(noQrHtml).toContain('href="https://archive.example.com/invite/pass-1"');

    const noUrlsHtml = renderWelcomeGuideHtml({
      archiveTitle: 'Alder Family Archive',
      steps: makeSampleSteps(),
    });
    expect(noUrlsHtml).not.toContain('class="wg-qr-card"');
    expect(noUrlsHtml).not.toContain('<svg ');
    expect(noUrlsHtml).not.toContain('class="wg-invite-row"');
  });

  it('sanitizes and validates http/https schemes, embedded credentials, and QR_MAX_UTF8_BYTES capacity', () => {
    expect(sanitizeDisplayUrl('https://archive.example.com/')).toBe('https://archive.example.com');
    expect(sanitizeDisplayUrl('http://archive.example.com/invite/a')).toBe(
      'http://archive.example.com/invite/a'
    );
    expect(sanitizeDisplayUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeDisplayUrl('https://user:pass@archive.example.com')).toBeNull();
    const overLimitUrl = `https://archive.example.com/${'x'.repeat(QR_MAX_UTF8_BYTES)}`;
    expect(sanitizeDisplayUrl(overLimitUrl)).toBeNull();

    expect(validateWelcomeGuideUrl(undefined, '--invite-url')).toBeNull();
    expect(validateWelcomeGuideUrl(null, '--invite-url')).toBeNull();
    expect(validateWelcomeGuideUrl('https://archive.example.com/invite/abc/', '--invite-url')).toBe(
      'https://archive.example.com/invite/abc'
    );
    expect(() => validateWelcomeGuideUrl('   ', '--invite-url')).toThrow(CliValidationError);
    expect(() => validateWelcomeGuideUrl('not a url', '--invite-url')).toThrow(CliValidationError);
    expect(() => validateWelcomeGuideUrl('javascript:alert(1)', '--invite-url')).toThrow(
      /must use the http:\/\/ or https:\/\/ scheme/
    );
    expect(() => validateWelcomeGuideUrl('https://user:pass@archive.example.com', '--site-url')).toThrow(
      /embedded credentials/
    );
    expect(() => validateWelcomeGuideUrl(overLimitUrl, '--invite-url')).toThrow(
      /exceeds the maximum supported QR URL length/
    );
  });
});
