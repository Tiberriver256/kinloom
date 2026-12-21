import { RootProvider } from 'fumadocs-ui/provider/react-router';
import type React from 'react';
import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';
import type { Route } from './+types/root';
import appCss from './app.css?url';
import GuideSearchDialog from './components/GuideSearchDialog.js';
import { withBasePath } from './lib/basePath.js';

export const links: Route.LinksFunction = () => [
  { rel: 'stylesheet', href: appCss },
  { rel: 'icon', href: withBasePath('/favicon.ico'), sizes: '48x48' },
  {
    rel: 'icon',
    type: 'image/svg+xml',
    media: '(prefers-color-scheme: light)',
    href: withBasePath('/favicon-light.svg'),
  },
  {
    rel: 'icon',
    type: 'image/svg+xml',
    media: '(prefers-color-scheme: dark)',
    href: withBasePath('/favicon-dark.svg'),
  },
  { rel: 'icon', type: 'image/svg+xml', href: withBasePath('/favicon.svg') },
  { rel: 'apple-touch-icon', sizes: '180x180', href: withBasePath('/apple-touch-icon.png') },
];

export function Layout({ children }: { readonly children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#F5EFE2" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#1B2A41" media="(prefers-color-scheme: dark)" />
        <Meta />
        <Links />
      </head>
      <body className="flex flex-col min-h-screen">
        <RootProvider
          search={{
            SearchDialog: GuideSearchDialog,
          }}
        >
          {children}
        </RootProvider>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let heading = 'Page not found';
  let detail = 'This guide page could not be found.';

  if (isRouteErrorResponse(error)) {
    heading = error.status === 404 ? 'Page not found' : `Error ${error.status}`;
    detail = error.status === 404 ? 'This guide page could not be found.' : error.statusText || detail;
  } else if (error instanceof Error) {
    detail = error.message;
  }

  return (
    <main className="kl-home-shell">
      <h1 className="kl-home-title">{heading}</h1>
      <p className="kl-home-lead">{detail}</p>
      <a className="kl-home-btn-secondary" href={withBasePath('/')}>
        Return to User Guide
      </a>
    </main>
  );
}
