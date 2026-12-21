import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, StaticRouterProvider, useRouteError } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../apps/docs/app/root.tsx';

function RootErrorBoundaryAdapter() {
  const error = useRouteError();
  return React.createElement(ErrorBoundary, {
    error,
    params: { '*': 'admin/nonexistent' },
  });
}

async function renderNestedNotFoundRoute(pathname: string, basename: string): Promise<string> {
  const routes = [
    {
      path: '/',
      ErrorBoundary: RootErrorBoundaryAdapter,
      children: [
        {
          path: '*',
          loader: () => {
            throw new Response('Not found', { status: 404, statusText: 'Not Found' });
          },
          Component: () => null,
        },
      ],
    },
  ];

  const handler = createStaticHandler(routes, { basename });
  const context = await handler.query(new Request(`https://archive.example.com${pathname}`));
  if (context instanceof Response) {
    throw new Error(`Unexpected redirect response: ${context.status}`);
  }
  const router = createStaticRouter(handler.dataRoutes, context);
  return renderToStaticMarkup(React.createElement(StaticRouterProvider, { router, context }));
}

describe('apps/docs/app/root.tsx ErrorBoundary', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders a /kinloom/ Return to User Guide link on nested unknown routes when BASE_URL is /kinloom/', async () => {
    vi.stubEnv('BASE_URL', '/kinloom/');

    const html = await renderNestedNotFoundRoute('/kinloom/admin/nonexistent', '/kinloom');

    expect(html).toContain('Page not found');
    expect(html).toContain('href="/kinloom/"');
    expect(html).toContain('Return to User Guide');
    expect(html).not.toContain('href="./"');
  });

  it('renders a / Return to User Guide link on nested unknown routes when BASE_URL is /', async () => {
    vi.stubEnv('BASE_URL', '/');

    const html = await renderNestedNotFoundRoute('/admin/nonexistent', '/');

    expect(html).toContain('Page not found');
    expect(html).toContain('href="/"');
    expect(html).toContain('Return to User Guide');
    expect(html).not.toContain('href="./"');
  });

  it('normalizes BASE_URL without a trailing slash to /kinloom/', () => {
    vi.stubEnv('BASE_URL', '/kinloom');

    const html = renderToStaticMarkup(
      React.createElement(ErrorBoundary, {
        error: {
          status: 404,
          statusText: 'Not Found',
          data: null,
          internal: false,
        },
        params: {},
      })
    );

    expect(html).toContain('href="/kinloom/"');
    expect(html).not.toContain('href="./"');
  });
});
