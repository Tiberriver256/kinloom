import type * as PageTree from 'fumadocs-core/page-tree';
import { useFumadocsLoader } from 'fumadocs-core/source/client';
import { useSearchContext } from 'fumadocs-ui/contexts/search';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsPage } from 'fumadocs-ui/layouts/docs/page';
import { ChevronRight, Download, ExternalLink, Search } from 'lucide-react';
import { Link } from 'react-router';
import { withBasePath } from '../lib/basePath.js';
import { getGuideLayoutOptions } from '../lib/layout.shared.js';
import { buildDocsMeta } from '../lib/seo.js';
import { source } from '../lib/source.js';
import type { Route } from './+types/home';

interface GuideTopicItem {
  readonly url: string;
  readonly title: string;
  readonly description: string;
  readonly audience: string;
  readonly optionalFeature: boolean;
}

interface GuidePartSection {
  readonly id: string;
  readonly title: string;
  readonly topics: readonly GuideTopicItem[];
}

function extractNodeText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join('');
  }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: unknown } }).props;
    return extractNodeText(props?.children);
  }
  return '';
}

function slugifyHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function collectFolderTopics(
  nodes: readonly PageTree.Node[],
  pagesByUrl: ReadonlyMap<string, GuideTopicItem>
): GuideTopicItem[] {
  const topics: GuideTopicItem[] = [];

  for (const node of nodes) {
    if (node.type === 'page') {
      const page = pagesByUrl.get(node.url);
      if (page) {
        topics.push(page);
      } else {
        const fallbackTitle = extractNodeText(node.name).trim();
        if (fallbackTitle) {
          topics.push({
            url: node.url,
            title: fallbackTitle,
            description: '',
            audience: 'Everyone',
            optionalFeature: false,
          });
        }
      }
    } else if (node.type === 'folder') {
      if (node.index) {
        const indexPage = pagesByUrl.get(node.index.url);
        if (indexPage) {
          topics.push(indexPage);
        }
      }
      topics.push(...collectFolderTopics(node.children, pagesByUrl));
    }
  }

  return topics;
}

function buildOrderedSections(
  tree: PageTree.Root,
  pagesByUrl: ReadonlyMap<string, GuideTopicItem>
): readonly GuidePartSection[] {
  const sections: GuidePartSection[] = [];
  const rootTopics: GuideTopicItem[] = [];

  for (const node of tree.children) {
    if (node.type === 'folder') {
      const title = extractNodeText(node.name).trim();
      const topics = collectFolderTopics(node.children, pagesByUrl);
      if (node.index) {
        const indexPage = pagesByUrl.get(node.index.url);
        if (indexPage) {
          topics.unshift(indexPage);
        }
      }
      if (topics.length > 0) {
        sections.push({
          id: slugifyHeading(title) || `part-${sections.length + 1}`,
          title: title || `Part ${sections.length + 1}`,
          topics,
        });
      }
    } else if (node.type === 'page') {
      const page = pagesByUrl.get(node.url);
      if (page) {
        rootTopics.push(page);
      }
    }
  }

  if (rootTopics.length > 0) {
    sections.unshift({
      id: 'guide-overview',
      title: 'Guide overview',
      topics: rootTopics,
    });
  }

  return sections;
}

const HOME_DESCRIPTION =
  'Calm, step-by-step instructions for browsing family records, exploring the tree, collaborating with relatives, and managing your archive.';

export function meta() {
  return buildDocsMeta({
    title: 'Kinloom User Guide',
    description: HOME_DESCRIPTION,
    pathname: '/',
    type: 'website',
  });
}

export async function loader() {
  const rawTree = source.getPageTree();
  const pagesByUrl = new Map<string, GuideTopicItem>();

  for (const page of source.getPages()) {
    pagesByUrl.set(page.url, {
      url: page.url,
      title: page.data.title,
      description: page.data.description,
      audience: page.data.audience,
      optionalFeature: page.data.optionalFeature,
    });
  }

  const sections = buildOrderedSections(rawTree, pagesByUrl);

  return {
    pageTree: await source.serializePageTree(rawTree),
    sections,
  };
}

function HomeSearchButton() {
  const { enabled, hotKey, setOpenSearch } = useSearchContext();
  if (!enabled) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => setOpenSearch(true)}
      className="kl-home-search-trigger"
      aria-label="Search the Kinloom User Guide"
    >
      <Search className="kl-home-search-icon" aria-hidden="true" />
      <span className="kl-home-search-placeholder">Search this guide…</span>
      {hotKey.length > 0 ? (
        <span className="kl-home-search-keys" aria-hidden="true">
          {hotKey.map((item) => (
            <kbd key={String(item.key ?? item.display)} className="kl-home-kbd">
              {item.display}
            </kbd>
          ))}
        </span>
      ) : null}
    </button>
  );
}

export default function GuideHome({ loaderData }: Route.ComponentProps) {
  const { pageTree, sections } = useFumadocsLoader(loaderData);

  return (
    <DocsLayout {...getGuideLayoutOptions()} tree={pageTree}>
      <DocsPage
        full
        toc={[]}
        breadcrumb={{ enabled: false }}
        footer={{ enabled: false }}
        tableOfContent={{ enabled: false }}
        tableOfContentPopover={{ enabled: false }}
        className="kl-home-page"
      >
        <header className="kl-home-header">
          <h1 className="kl-home-title">Kinloom User Guide</h1>
          <p className="kl-home-subtitle">
            Step-by-step instructions for browsing family records, exploring the tree, collaborating with
            relatives, and managing your archive.
          </p>

          <div className="kl-home-toolbar">
            <HomeSearchButton />
            <nav className="kl-home-utility-links" aria-label="Guide downloads and demo">
              <a href={withBasePath('/kinloom-family-guide.pdf')} className="kl-home-utility-link">
                <Download className="size-3.5" aria-hidden="true" />
                <span>Family Guide (PDF)</span>
              </a>
              <a href={withBasePath('/kinloom-admin-guide.pdf')} className="kl-home-utility-link">
                <Download className="size-3.5" aria-hidden="true" />
                <span>Admin Guide (PDF)</span>
              </a>
              <a href={withBasePath('/demo/')} className="kl-home-utility-link">
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span>Live Demo</span>
              </a>
            </nav>
          </div>

          <p className="kl-home-start-note">
            Parts 1–4 cover family members and editors. Part 5 covers site administrators.
          </p>
        </header>

        <nav className="kl-toc-sections" aria-label="Table of contents">
          {sections.map((section) => (
            <section key={section.id} className="kl-toc-part" aria-labelledby={section.id}>
              <h2 id={section.id} className="kl-toc-part-heading">
                {section.title}
              </h2>
              <ul className="kl-toc-list">
                {section.topics.map((topic) => (
                  <li key={topic.url} className="kl-toc-item">
                    <Link to={topic.url} className="kl-toc-row">
                      <span className="kl-toc-row-text">
                        <span className="kl-toc-row-title">{topic.title}</span>
                        {topic.description ? (
                          <span className="kl-toc-row-desc">{topic.description}</span>
                        ) : null}
                      </span>
                      <ChevronRight className="kl-toc-row-chevron" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </DocsPage>
    </DocsLayout>
  );
}
