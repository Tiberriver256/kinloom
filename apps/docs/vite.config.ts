import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { fumadocsMdx } from 'fumadocs-mdx/vite';
import { defineConfig } from 'vite';

function normalizeBasePath(raw: string | undefined, command: 'build' | 'serve'): string {
  const fallback = command === 'build' ? '/kinloom/' : '/';
  const value = (raw ?? fallback).trim();
  if (!value || value === '/') {
    return '/';
  }
  const withLeading = value.startsWith('/') ? value : `/${value}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export default defineConfig(({ command }) => {
  const base = normalizeBasePath(process.env['VITE_DOCS_BASE_PATH'], command);
  return {
    base,
    plugins: [fumadocsMdx(), tailwindcss(), reactRouter()],
    ssr: {
      noExternal: ['fumadocs-core', 'fumadocs-ui'],
    },
  };
});
