export function getDocsBasePath(): string {
  const raw = import.meta.env.BASE_URL || '/';
  if (raw === '/') {
    return '/';
  }
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export function withBasePath(pathname: string): string {
  if (/^(?:https?:|mailto:|tel:|#)/i.test(pathname)) {
    return pathname;
  }
  const base = getDocsBasePath();
  const clean = pathname.replace(/^\/+/, '');
  return `${base}${clean}`;
}
