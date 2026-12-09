const MAX_UI_NEXT_PATH_LENGTH = 256;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control chars in post-login redirect paths
const UI_NEXT_PATH_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UI_SAFE_RELATIVE_NEXT_PATH_RE = /^\/(?!\/)/;

export function stripAuthErrorParams(pathname: string, search: string, hash = ''): string {
  const safePath = pathname.startsWith('/') ? pathname : '/';
  const params = new URLSearchParams(search);
  params.delete('auth_error');
  params.delete('auth_provider');
  const qs = params.toString();
  return `${safePath}${qs ? `?${qs}` : ''}${hash}`;
}

export function hasUrlAuthErrorParam(search: string): boolean {
  if (!search) {
    return false;
  }
  const params = new URLSearchParams(search);
  return Boolean(params.get('auth_error')?.trim());
}

export function sanitizeUiNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || UI_NEXT_PATH_CONTROL_CHAR_RE.test(rawNext)) {
    return '/';
  }
  const trimmed = rawNext.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_UI_NEXT_PATH_LENGTH ||
    !UI_SAFE_RELATIVE_NEXT_PATH_RE.test(trimmed) ||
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
    const cleaned = stripAuthErrorParams(parsed.pathname, parsed.search, parsed.hash);
    if (
      cleaned.length > MAX_UI_NEXT_PATH_LENGTH ||
      !UI_SAFE_RELATIVE_NEXT_PATH_RE.test(cleaned) ||
      UI_NEXT_PATH_CONTROL_CHAR_RE.test(cleaned) ||
      cleaned.includes('\\')
    ) {
      return '/';
    }
    return cleaned;
  } catch {
    return '/';
  }
}

export function parseInviteRoutePath(
  pathname: string,
  search = ''
): { readonly token: string; readonly nextPath: string } | null {
  const segments = pathname.split('/').filter(Boolean);
  const rawToken = segments[1];
  if (segments.length !== 2 || segments[0] !== 'invite' || !rawToken) {
    return null;
  }
  let token: string;
  try {
    token = decodeURIComponent(rawToken).trim();
  } catch {
    return null;
  }
  if (!token) {
    return null;
  }
  const params = new URLSearchParams(search);
  return {
    token,
    nextPath: sanitizeUiNextPath(params.get('next')),
  };
}
