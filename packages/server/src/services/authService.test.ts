import { describe, expect, it } from 'vitest';
import { sanitizeNextPath } from './authService.js';

const REFERENCE_STRIPPED_PARAMS = [
  'auth_error',
  'auth_provider',
  'code',
  'state',
  'token',
  'email',
  'error',
  'error_description',
  'og',
] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: parity reference mirrors production control-char guard
const REFERENCE_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const REFERENCE_SAFE_RELATIVE_RE = /^\/(?!\/)/;

function referenceSanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || REFERENCE_CONTROL_CHAR_RE.test(rawNext)) {
    return '/';
  }
  const trimmed = rawNext.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 256 ||
    !REFERENCE_SAFE_RELATIVE_RE.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    return '/';
  }
  try {
    const parsed = new URL(trimmed, 'https://kinloom.local');
    if (parsed.origin !== 'https://kinloom.local') {
      return '/';
    }
    if (
      parsed.pathname === '/api' ||
      parsed.pathname.startsWith('/api/') ||
      parsed.pathname === '/invite' ||
      parsed.pathname.startsWith('/invite/')
    ) {
      return '/';
    }
    for (const key of REFERENCE_STRIPPED_PARAMS) {
      parsed.searchParams.delete(key);
    }
    const sanitized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (
      sanitized.length > 256 ||
      !REFERENCE_SAFE_RELATIVE_RE.test(sanitized) ||
      REFERENCE_CONTROL_CHAR_RE.test(sanitized) ||
      sanitized.includes('\\')
    ) {
      return '/';
    }
    return sanitized;
  } catch {
    return '/';
  }
}

describe('sanitizeNextPath fast-path security and WHATWG URL parity', () => {
  it('matches reference URL parser output across clean, reserved, query, fragment, and adversarial inputs', () => {
    const exact256 = `/person/${'a'.repeat(256 - '/person/'.length)}`;
    const over256 = `/person/${'a'.repeat(257 - '/person/'.length)}`;

    const cases: ReadonlyArray<string | null | undefined> = [
      // Null/empty/whitespace
      null,
      undefined,
      '',
      ' ',
      '   ',
      '\t',
      '\n',
      '\r\n',

      // Clean ASCII relative paths (fast path)
      '/',
      '/tree',
      '/map',
      '/places/sangamon-county',
      '/person/sidney-jones',
      '/person/j.r.smith',
      '/stories/1920_harvest~v2',
      '/person/@archivist',
      '/time/1920:1930',
      '/c:/windows/system32',
      '/:colon-start',
      '/user:pass@evil.com',
      '/https:evil.com',
      '/api2',
      '/invites',
      '/API',
      '/INVITE/public',
      exact256,
      over256,
      ' /places/sangamon-county ',
      `  ${exact256}  `,

      // Open-redirect and scheme attacks
      '//evil.com',
      '//evil.com/person/sidney-jones',
      '///evil.com',
      '////evil.com',
      ' //evil.com',
      '/\\evil.com',
      '\\/evil.com',
      '\\\\evil.com',
      '/person\\evil',
      '/%2f/evil.com',
      '/%2F%2Fevil.com',
      '/%5cevil.com',
      '/%5Cevil.com',
      'https://evil.com',
      'https://evil.com/person/sidney-jones',
      'http://evil.com/places',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'mailto:steward@example.org',
      'ftp://evil.com/file',
      '/https://evil.com',
      '/a//b',
      '/a///b',

      // Dot-segment normalization and reserved-route traversal attempts
      '/.',
      '/..',
      '/./person/sidney-jones',
      '/../person/sidney-jones',
      '/person/../places',
      '/person/./sidney-jones',
      '/foo/..',
      '/foo/.',
      '/foo/.hidden',
      '/foo/../api',
      '/foo/../api/auth/me',
      '/foo/../invite',
      '/foo/../invite/secret',
      '/%2e%2e/api/auth/me',
      '/api',
      '/api/',
      '/api/auth/me',
      '/api/admin/system',
      '/invite',
      '/invite/',
      '/invite/secret-token',

      // Control characters (raw, pre-trim, mid-string, post-trim)
      '\n/places/sangamon-county',
      '\r/places/sangamon-county',
      '\t/places/sangamon-county',
      '\u0000/places/sangamon-county',
      '\u001f/places/sangamon-county',
      '\u007f/places/sangamon-county',
      '/places/sangamon\nSet-Cookie: a=1',
      '/places/sangamon\r\nLocation: https://evil.com',
      '/places/sangamon\u0000county',
      '/places/sangamon\u007fcounty',
      '/places/sangamon\tcounty',
      '/places/sangamon-county\n',

      // Query params, auth param stripping, fragments, and Unicode
      '/path?',
      '/path#section',
      '/path?#section',
      '/path?token=1&code=2',
      '/person/sidney-jones?tab=timeline&token=abc&code=xyz&state=s&auth_error=e&auth_provider=g&email=alex@example.com&error=x&error_description=y&og=1#bio',
      '/stories/1920-farm?tab=notes#chapter-2',
      '/places/café',
      '/places/北京',
      '/places/sangamon county',
      '/places/a<b',
      '/places/a"b',
      '/places/a`b',
      '/places/a{b}',
      '/places/a^b',
      '/person/%20hello?keep=1&token=drop#frag',
      // Expansion over 256 bytes after percent-encoding Unicode
      `/person/${'é'.repeat(90)}`,
    ];

    for (const input of cases) {
      expect(sanitizeNextPath(input), `Mismatch for input: ${JSON.stringify(input)}`).toBe(
        referenceSanitizeNextPath(input)
      );
    }
  });

  it('explicitly blocks open-redirect, dot-traversal, reserved-route, and auth-param-leak payloads', () => {
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('/\\evil.com')).toBe('/');
    expect(sanitizeNextPath('https://evil.com')).toBe('/');
    expect(sanitizeNextPath('/foo/../api/auth/me')).toBe('/');
    expect(sanitizeNextPath('/foo/../invite/tok')).toBe('/');
    expect(sanitizeNextPath('/api/admin/users')).toBe('/');
    expect(sanitizeNextPath('/invite/abc123')).toBe('/');
    expect(sanitizeNextPath('/path?token=1&code=2')).toBe('/path');
    expect(sanitizeNextPath('/path?tab=bio&token=1&code=2#notes')).toBe('/path?tab=bio#notes');
    expect(sanitizeNextPath('/places/sangamon-county')).toBe('/places/sangamon-county');
  });
});
