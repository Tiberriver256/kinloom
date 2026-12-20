import { useFumadocsLoader } from 'fumadocs-core/source/client';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsBody, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import { getGuideMdxComponents } from '../components/mdx-components.js';
import { getGuideLayoutOptions } from '../lib/layout.shared.js';
import { docsClient, source } from '../lib/source.js';
import type { Route } from './+types/docs-page';

const PART_LABELS: Readonly<Record<number, string>> = {
  1: 'Part 1: Getting started',
  2: 'Part 2: Exploring your family history',
  3: 'Part 3: Discussing, researching, and editing together',
  4: 'Part 4: Optional archive features',
  5: 'Part 5: Managing your archive',
};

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

export function meta({ data }: Route.MetaArgs) {
  if (!data) {
    return [{ title: 'Kinloom User Guide' }];
  }
  return [
    { title: `${data.title} — Kinloom User Guide` },
    { name: 'description', content: data.description },
  ];
}

export default function GuideDocPage({ loaderData }: Route.ComponentProps) {
  const { path, title, part, audience, optionalFeature, toc, pageTree } = useFumadocsLoader(loaderData);
  const clientDoc = docsClient.getPage(path);
  const Content = clientDoc?.body;
  const partLabel = PART_LABELS[part] ?? `Part ${part}`;

  return (
    <DocsLayout {...getGuideLayoutOptions()} tree={pageTree}>
      <DocsPage toc={toc} className="kl-guide-article">
        <DocsTitle>{title}</DocsTitle>
        <div className="kl-guide-meta-row">
          <span className="kl-guide-pill">{partLabel}</span>
          <span className="kl-guide-pill">For: {audience}</span>
          {optionalFeature && (
            <span className="kl-guide-pill kl-guide-pill-optional">Optional archive feature</span>
          )}
        </div>
        <DocsBody className="kl-guide-body">
          {Content ? <Content components={getGuideMdxComponents()} /> : null}
        </DocsBody>
      </DocsPage>
    </DocsLayout>
  );
}
