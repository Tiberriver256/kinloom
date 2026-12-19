import { gzipSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  cleanHtmlText,
  collapseWhitespace,
  extractFormHiddenInputs,
  extractSectionGuideLinks,
  gunzipBytes,
  loadHtml,
  parseXml,
  resolveSafeUrlAgainst,
  unzipEntries,
} from './parse.js';

describe('records runtime parse helpers', () => {
  it('parses hidden ASP.NET inputs and collapses whitespace via cheerio', () => {
    const html = `
      <form id="searchForm">
        <input type="hidden" name="__VIEWSTATE" value="abc123" />
        <input type="hidden" name="__EVENTVALIDATION" value="xyz789" />
      </form>
    `;
    const $ = loadHtml(html);
    expect(extractFormHiddenInputs($, '#searchForm')).toEqual({
      __VIEWSTATE: 'abc123',
      __EVENTVALIDATION: 'xyz789',
    });
    expect(collapseWhitespace('  hello \n\t world  ')).toBe('hello world');
  });

  it('parses XML via fast-xml-parser, extracts ZIP entries via fflate, and decompresses gzip', () => {
    const xml = '<book><page leaf="4"><word>Lincoln</word></page></book>';
    const parsed = parseXml(xml);
    expect(parsed).toEqual({ book: { page: { '@_leaf': '4', word: 'Lincoln' } } });

    const zipped = zipSync({ 'hello.txt': Buffer.from('world', 'utf8') });
    const entries = unzipEntries(zipped);
    expect(Buffer.from(entries['hello.txt']!).toString('utf8')).toBe('world');

    const gz = gzipSync(Buffer.from('ocr-payload', 'utf8'));
    expect(gunzipBytes(gz).toString('utf8')).toBe('ocr-payload');
  });

  it('strips scripts with whitespace in end tags and handles adversarial inputs in linear time', () => {
    expect(
      cleanHtmlText('<script>alert(1)</script ><style>.a{color:red}</style ><b>Hello</b><p>World</p>', {
        stripScriptsAndStyles: true,
      })
    ).toBe('Hello World');
    expect(cleanHtmlText('<span>Alpha &amp; Beta</span>')).toBe('Alpha & Beta');

    const start = performance.now();
    const longScripts = '<script'.repeat(10_000);
    const longAngles = '<'.repeat(10_000);
    expect(cleanHtmlText(longScripts, { stripScriptsAndStyles: true })).toBe('');
    expect(cleanHtmlText(longAngles)).toBe(longAngles);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('resolves safe http/https URLs and rejects empty, fragment, and non-http(s) schemes', () => {
    expect(resolveSafeUrlAgainst('/records/123', 'https://archive.example.com')).toBe(
      'https://archive.example.com/records/123'
    );
    expect(resolveSafeUrlAgainst('guide.html', 'https://archive.example.com/')).toBe(
      'https://archive.example.com/guide.html'
    );
    expect(resolveSafeUrlAgainst('http://legacy.example.com/a', 'https://archive.example.com')).toBe(
      'http://legacy.example.com/a'
    );

    expect(resolveSafeUrlAgainst(undefined, 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('   ', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('#top', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('javascript:void(0)', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('JAVASCRIPT:alert(1)', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('java\tscript:alert(1)', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('mailto:steward@example.org', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('MAILTO:steward@example.org', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('tel:+15550100', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('data:text/html,hi', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('vbscript:msgbox(1)', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('VBSCRIPT:msgbox(1)', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('file:///etc/passwd', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('ftp://archive.example.com/a', 'https://archive.example.com')).toBeNull();
    expect(resolveSafeUrlAgainst('/path', 'file:///etc/')).toBeNull();
    expect(resolveSafeUrlAgainst('/path', 'not-a-valid-base')).toBeNull();
    expect(resolveSafeUrlAgainst('//external.example.org/guide', 'https://archive.example.com')).toBe(
      'https://external.example.org/guide'
    );
  });

  it('extracts deduplicated section guide links with heading tracking, filtering, and limits', () => {
    const html = `
      <html>
        <body>
          <nav><a href="/ignored-nav">Nav Link</a></nav>
          <main>
            <a href="/intro">Intro Guide</a>
            <h2>Vital Records</h2>
            <a href="/vital/births">Birth Registers</a>
            <a href="/vital/births">Birth Registers Duplicate</a>
            <a href="javascript:void(0)">Bad Script Link</a>
            <a href="mailto:steward@example.org">Email Us</a>
            <a href="/empty-text">   </a>
            <h3>   </h3>
            <h3>Probate &amp; Wills</h3>
            <a href="https://external.example.org/wills">Probate Index</a>
            <a href="/probate/estates">Estate Files</a>
          </main>
        </body>
      </html>
    `;

    expect(
      extractSectionGuideLinks(html, {
        baseUrl: 'https://archive.example.com',
        defaultSection: 'Default Guides',
      })
    ).toEqual([
      {
        section: 'Default Guides',
        title: 'Intro Guide',
        url: 'https://archive.example.com/intro',
      },
      {
        section: 'Vital Records',
        title: 'Birth Registers',
        url: 'https://archive.example.com/vital/births',
      },
      {
        section: 'Probate & Wills',
        title: 'Probate Index',
        url: 'https://external.example.org/wills',
      },
      {
        section: 'Probate & Wills',
        title: 'Estate Files',
        url: 'https://archive.example.com/probate/estates',
      },
    ]);

    expect(
      extractSectionGuideLinks(html, {
        baseUrl: 'https://archive.example.com',
        defaultSection: 'Default Guides',
        filter: 'probate',
        limit: 1,
      })
    ).toEqual([
      {
        section: 'Probate & Wills',
        title: 'Probate Index',
        url: 'https://external.example.org/wills',
      },
    ]);

    expect(
      extractSectionGuideLinks('<body><h2>Census</h2><a href="/1850">1850 Census</a></body>', {
        baseUrl: 'https://archive.example.com',
        defaultSection: 'Fallback',
        limit: 5,
      })
    ).toEqual([
      {
        section: 'Census',
        title: '1850 Census',
        url: 'https://archive.example.com/1850',
      },
    ]);
  });
});
