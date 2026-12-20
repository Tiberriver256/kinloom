import { glob } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@react-router/dev/config';
import { createGetUrl, getSlugs } from 'fumadocs-core/source';

function normalizeBasename(raw: string | undefined): string {
  const fallback = process.env['NODE_ENV'] === 'development' ? '/' : '/kinloom/';
  const value = (raw ?? fallback).trim();
  if (!value || value === '/') {
    return '/';
  }
  const withLeading = value.startsWith('/') ? value : `/${value}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

const getUrl = createGetUrl('/');

export default {
  ssr: false,
  basename: normalizeBasename(process.env['VITE_DOCS_BASE_PATH']),
  async prerender({ getStaticPaths }) {
    const paths = new Set<string>([...getStaticPaths(), '/', '/api/search.json']);
    const docsDir = path.resolve(import.meta.dirname, 'content/docs');

    for await (const entry of glob('**/*.mdx', { cwd: docsDir })) {
      const normalizedEntry = entry.replaceAll(path.sep, '/');
      const slugs = getSlugs(normalizedEntry);
      paths.add(getUrl(slugs));
    }

    return [...paths];
  },
} satisfies Config;
