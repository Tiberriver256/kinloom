import { describe, expect, it } from 'vitest';
import { base64UrlDecodeBytes, base64UrlDecodeBytesStrict, base64UrlEncodeBytes } from '../crypto.js';
import {
  ARCHIVAL_EMAIL_STYLES,
  escapeHtml,
  isValidBareEmailAddress,
  renderArchivalCtaButtonHtml,
  renderArchivalEmailDocument,
  renderArchivalNoticeBoxHtml,
} from './archivalEmailPrimitives.js';

describe('archivalEmailPrimitives', () => {
  it('escapes HTML metacharacters consistently', () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
    );
  });

  it('validates bare email addresses with length and control-character guards', () => {
    expect(isValidBareEmailAddress('alex@example.com')).toBe(true);
    expect(isValidBareEmailAddress('steward+updates@archive.example.org')).toBe(true);

    expect(isValidBareEmailAddress('')).toBe(false);
    expect(isValidBareEmailAddress('Alex <alex@example.com>')).toBe(false);
    expect(isValidBareEmailAddress('"alex"@example.com')).toBe(false);
    expect(isValidBareEmailAddress('alex @example.com')).toBe(false);
    expect(isValidBareEmailAddress('alex\r\n@example.com')).toBe(false);
    expect(isValidBareEmailAddress('alex\x07@example.com')).toBe(false);
    expect(isValidBareEmailAddress('alex\x7f@example.com')).toBe(false);

    const overLongEmail = `${'a'.repeat(64)}@${'b'.repeat(61)}.${'c'.repeat(61)}.${'d'.repeat(61)}.example`;
    expect(overLongEmail.length).toBeGreaterThan(254);
    expect(isValidBareEmailAddress(overLongEmail)).toBe(false);
  });

  it('renders notice boxes with default and custom styling and filters non-data attributes', () => {
    const defaultBox = renderArchivalNoticeBoxHtml({
      message: 'Private <archive> note',
      dataAttributes: {
        'data-private-archive-note': 'true',
        onclick: 'alert(1)',
      },
    });
    expect(defaultBox).toContain('margin:4px 0 18px 0;');
    expect(defaultBox).toContain('font-size:16px;line-height:1.65;');
    expect(defaultBox).toContain('data-private-archive-note="true"');
    expect(defaultBox).not.toContain('onclick');
    expect(defaultBox).toContain('Private &lt;archive&gt; note');

    const customBox = renderArchivalNoticeBoxHtml({
      message: 'Expires in 15 minutes.',
      margin: '0 0 20px 0',
      fontSizePx: 14,
      lineHeight: '1.6',
    });
    expect(customBox).toContain('margin:0 0 20px 0;');
    expect(customBox).toContain('font-size:14px;line-height:1.6;');
  });

  it('renders MSO VML CTA buttons with default and custom geometry', () => {
    const defaultCta = renderArchivalCtaButtonHtml({
      url: 'https://archive.example.org/?a=1&b=2',
      label: 'Open & Explore',
    });
    expect(defaultCta).toContain('margin:8px 0 24px 0;');
    expect(defaultCta).toContain('width:280px;');
    expect(defaultCta).toContain('font-size:17px;');
    expect(defaultCta).toContain('https://archive.example.org/?a=1&amp;b=2');
    expect(defaultCta).toContain('Open &amp; Explore');

    const customCta = renderArchivalCtaButtonHtml({
      url: 'https://archive.example.org/sign-in',
      label: 'Sign in',
      vmlWidthPx: 300,
      fontSizePx: 16,
      marginTopPx: 16,
    });
    expect(customCta).toContain('margin:16px 0 24px 0;');
    expect(customCta).toContain('width:300px;');
    expect(customCta).toContain('font-size:16px;');
  });

  it('renders the 580px archival document shell with Outlook 96 DPI guard and -webkit-text-size-adjust:100%', () => {
    const doc = renderArchivalEmailDocument({
      title: 'Archive <Update>',
      preheader: 'Summary & notes',
      preheaderDataAttributes: { 'data-digest-preheader': 'true' },
      bodyHtml: '<p>Body</p>',
      footerHtml: '<p>Footer</p>',
      footerDataAttributes: { 'data-digest-footer': 'true' },
      cardBodyPadding: '32px 28px 24px 28px',
      footerPadding: '20px 28px 24px 28px',
      footerFontSizePx: 13,
      footerLineHeight: '1.6',
    });

    expect(doc).toContain('<title>Archive &lt;Update&gt;</title>');
    expect(doc).toContain('<o:PixelsPerInch>96</o:PixelsPerInch>');
    expect(doc).toContain(`<style>${ARCHIVAL_EMAIL_STYLES}</style>`);
    expect(doc).toContain('-webkit-text-size-adjust:100%;');
    expect(doc).toContain('data-digest-preheader="true"');
    expect(doc).toContain('data-digest-footer="true"');
    expect(doc).toContain('padding:32px 28px 24px 28px;');
    expect(doc).toContain(
      'padding:20px 28px 24px 28px;border-top:1px solid #EAE1CE;font-size:13px;line-height:1.6;'
    );
  });
});

describe('base64UrlDecodeBytesStrict', () => {
  it('decodes canonical base64url strings and rejects padded, invalid-alphabet, and non-canonical inputs', () => {
    const sample = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    const encoded = base64UrlEncodeBytes(sample);
    expect(base64UrlDecodeBytesStrict(encoded)).toEqual(sample);

    // Non-canonical trailing bits: 'AB' decodes to [0] under loose decoder, whose canonical encoding is 'AA'
    expect(base64UrlDecodeBytes('AB')).toEqual(new Uint8Array([0]));
    expect(base64UrlDecodeBytesStrict('AB')).toBeNull();
    expect(base64UrlDecodeBytesStrict('AA')).toEqual(new Uint8Array([0]));

    // Rejects empty, padded, standard base64 alphabet, whitespace, and invalid 4k+1 length
    expect(base64UrlDecodeBytesStrict('')).toBeNull();
    expect(base64UrlDecodeBytesStrict('AA==')).toBeNull();
    expect(base64UrlDecodeBytesStrict('ab+c')).toBeNull();
    expect(base64UrlDecodeBytesStrict('ab/c')).toBeNull();
    expect(base64UrlDecodeBytesStrict('AA ')).toBeNull();
    expect(base64UrlDecodeBytesStrict('A')).toBeNull();
  });
});
