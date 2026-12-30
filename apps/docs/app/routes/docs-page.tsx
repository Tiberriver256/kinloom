import { useFumadocsLoader } from 'fumadocs-core/source/client';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsBody, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import { getGuideMdxComponents } from '../components/mdx-components.js';
import { getGuideLayoutOptions } from '../lib/layout.shared.js';
import { buildDocsMeta } from '../lib/seo.js';
import { docsClient, source } from '../lib/source.js';
import type { Route } from './+types/docs-page';

function extractPlainText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join('');
  }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: unknown } }).props;
    return extractPlainText(props?.children);
  }
  return '';
}

export async function loader({ params }: Route.LoaderArgs) {
  const slugs = (params['*'] ?? '').split('/').filter((segment) => segment.length > 0);
  const page = source.getPage(slugs);
  if (!page) {
    throw new Response('Not found', { status: 404 });
  }

  const compiled = await page.data.load();
  const toc = compiled.toc
    .filter((item) => item.depth >= 2)
    .map((item) => ({
      title: extractPlainText(item.title),
      url: item.url,
      depth: item.depth,
    }));

  return {
    path: page.path,
    url: page.url,
    title: page.data.title,
    description: page.data.description,
    part: page.data.part,
    audience: page.data.audience,
    optionalFeature: page.data.optionalFeature,
    toc,
    pageTree: await source.serializePageTree(source.getPageTree()),
  };
}

export async function clientLoader({ serverLoader }: Route.ClientLoaderArgs) {
  const data = await serverLoader();
  const clientDoc = docsClient.getPage(data.path);
  if (clientDoc) {
    await clientDoc.preload();
  }
  return data;
}
clientLoader.hydrate = true as const;

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) {
    return buildDocsMeta({
      title: 'Kinloom User Guide',
      description:
        'Calm, step-by-step instructions for browsing family records, exploring the tree, collaborating with relatives, and managing your archive.',
      pathname: '/',
      type: 'website',
    });
  }
  return buildDocsMeta({
    title: `${loaderData.title} — Kinloom User Guide`,
    description: loaderData.description,
    pathname: loaderData.url,
    type: 'article',
  });
}

export default function GuideDocPage({ loaderData }: Route.ComponentProps) {
  const { path, title, audience, optionalFeature, toc, pageTree } = useFumadocsLoader(loaderData);
  const clientDoc = docsClient.getPage(path);
  const Content = clientDoc?.body;

  return (
    <DocsLayout {...getGuideLayoutOptions()} tree={pageTree}>
      <DocsPage toc={toc} className="kl-guide-article">
        <DocsTitle>{title}</DocsTitle>
        <p className="kl-guide-meta">
          <span>For: {audience}</span>
          {optionalFeature ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Optional archive feature</span>
            </>
          ) : null}
        </p>
        <DocsBody className="kl-guide-body">
          {Content ? <Content components={getGuideMdxComponents()} /> : null}
        </DocsBody>
      </DocsPage>
    </DocsLayout>
  );
}
