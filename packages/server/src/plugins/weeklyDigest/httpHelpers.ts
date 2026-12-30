export const UNSUB_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export const MAX_PUBLIC_DIGEST_BODY_BYTES = 8 * 1024;

export function jsonResp(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...(extraHeaders ?? {}) },
  });
}

export function htmlResp(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...UNSUB_SECURITY_HEADERS,
    },
  });
}

export function acceptsHtml(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('text/html');
}

export function prefersJson(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function resolveSafeArchiveHref(siteOrigin: string | undefined, requestUrl: URL): string {
  const candidate = siteOrigin ?? requestUrl.origin;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return `${parsed.origin}/`;
    }
  } catch {
    // Fall back to root-relative archive path.
  }
  return '/';
}

export type ExtractDigestTokenResult =
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly status: 413 };

export async function readRequestBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const rawContentLength = request.headers.get('content-length')?.trim();
  if (rawContentLength) {
    const declared = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

export async function extractDigestToken(request: Request, url: URL): Promise<ExtractDigestTokenResult> {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken) {
    return { ok: true, token: queryToken };
  }
  if (request.method.toUpperCase() !== 'POST') {
    return { ok: true, token: '' };
  }
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_DIGEST_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const body = JSON.parse(text) as { token?: unknown };
      return { ok: true, token: typeof body.token === 'string' ? body.token.trim() : '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_DIGEST_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const params = new URLSearchParams(text);
      return { ok: true, token: params.get('token')?.trim() ?? '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  return { ok: true, token: '' };
}

export function renderDigestActionHtml(params: {
  readonly title: string;
  readonly heading: string;
  readonly message: string;
  readonly archiveTitle: string;
  readonly archiveHref: string;
  readonly status: number;
  readonly form?: {
    readonly action: string;
    readonly submitLabel: string;
    readonly hiddenToken?: string | undefined;
    readonly buttonVariant?: 'primary' | 'secondary' | undefined;
  };
}): Response {
  const safeTitle = escapeHtml(params.title);
  const safeHeading = escapeHtml(params.heading);
  const safeMessage = escapeHtml(params.message);
  const safeArchiveTitle = escapeHtml(params.archiveTitle);
  const safeArchiveHref = escapeHtml(params.archiveHref);

  const formHtml = params.form
    ? [
        `<form method="POST" action="${escapeHtml(params.form.action)}" class="actions">`,
        params.form.hiddenToken
          ? `<input type="hidden" name="token" value="${escapeHtml(params.form.hiddenToken)}">`
          : '',
        `<button type="submit" class="btn ${params.form.buttonVariant === 'secondary' ? 'btn-secondary' : 'btn-primary'}">${escapeHtml(params.form.submitLabel)}</button>`,
        '</form>',
      ].join('')
    : '';

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${safeTitle} | ${safeArchiveTitle}</title>`,
    '<style>',
    'body{margin:0;padding:40px 16px;background:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.6}',
    'main{max-width:540px;margin:0 auto;padding:32px 28px;background:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px}',
    '.eyebrow{margin:0 0 8px 0;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5D534A}',
    'h1{margin:0 0 12px 0;font-family:Georgia,"Times New Roman",serif;font-size:26px;line-height:1.25;color:#1B2A41}',
    'p{margin:0 0 18px 0;font-size:16px;color:#23272E}',
    '.actions{margin:20px 0 0 0}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border-radius:6px;font-size:15px;font-weight:600;cursor:pointer;border:1px solid transparent}',
    '.btn-primary{background:#42240D;color:#FFFFFF;border-color:#42240D}',
    '.btn-primary:hover{background:#5C3A21}',
    '.btn-secondary{background:#F5EFE2;color:#23272E;border-color:#C7B8A5}',
    '.btn-secondary:hover{background:#EAE1CE}',
    '.footer-link{margin:24px 0 0 0;padding-top:16px;border-top:1px solid #EAE1CE;font-size:14px}',
    '.footer-link a{color:#42240D;font-weight:600;text-decoration:underline;display:inline-flex;align-items:center;min-height:44px}',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    `<p class="eyebrow">${safeArchiveTitle}</p>`,
    `<h1>${safeHeading}</h1>`,
    `<p>${safeMessage}</p>`,
    formHtml,
    `<p class="footer-link"><a href="${safeArchiveHref}">Return to ${safeArchiveTitle}</a></p>`,
    '</main>',
    '</body>',
    '</html>',
  ].join('');

  return htmlResp(html, params.status);
}
