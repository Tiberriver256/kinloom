import type * as PageTree from 'fumadocs-core/page-tree';
import { useFumadocsLoader } from 'fumadocs-core/source/client';
import { useSearchContext } from 'fumadocs-ui/contexts/search';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsPage } from 'fumadocs-ui/layouts/docs/page';
import { ChevronRight, Download, ExternalLink, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { withBasePath } from '../lib/basePath.js';
import { getGuideLayoutOptions } from '../lib/layout.shared.js';
import { buildDocsMeta } from '../lib/seo.js';
import { source } from '../lib/source.js';
import type { Route } from './+types/home';

interface GuideTopicItem {
  readonly url: string;
  readonly title: string;
  readonly audience: string;
  readonly optionalFeature: boolean;
}

interface GuidePartSection {
  readonly id: string;
  readonly title: string;
  readonly isAdmin: boolean;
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

function isAdminPart(topics: readonly GuideTopicItem[]): boolean {
  return (
    topics.length > 0 &&
    topics.every((topic) => topic.url.startsWith('/admin/') || topic.audience === 'Administrators')
  );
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
          isAdmin: isAdminPart(topics),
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
      isAdmin: false,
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

  const hasHotKey = hotKey.length > 0;

  return (
    <button
      type="button"
      onClick={() => setOpenSearch(true)}
      className="kl-home-search-trigger"
      aria-label="Search the Kinloom User Guide"
    >
      <Search className="kl-home-search-icon" strokeWidth={2.2} aria-hidden="true" />
      <span className="kl-home-search-placeholder">Search topics (sign in, tree, print…)</span>
      <span
        className={hasHotKey ? 'kl-home-search-action kl-home-search-action-mobile' : 'kl-home-search-action'}
        aria-hidden="true"
      >
        Search
      </span>
      {hasHotKey ? (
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
  const accordionRef = useRef<HTMLElement | null>(null);
  const [allExpanded, setAllExpanded] = useState(false);

  const syncAllExpanded = useCallback(() => {
    const container = accordionRef.current;
    if (!container) {
      return;
    }
    const items = container.querySelectorAll<HTMLDetailsElement>('details.kl-toc-part');
    setAllExpanded(items.length > 0 && Array.from(items).every((item) => item.open));
  }, []);

  const handleToggleAll = useCallback(() => {
    const container = accordionRef.current;
    if (!container) {
      return;
    }
    const nextOpen = !allExpanded;
    for (const item of container.querySelectorAll<HTMLDetailsElement>('details.kl-toc-part')) {
      item.open = nextOpen;
    }
    setAllExpanded(nextOpen);
  }, [allExpanded]);

  useEffect(() => {
    const openedForPrint = new Set<HTMLDetailsElement>();

    const handleBeforePrint = () => {
      const container = accordionRef.current;
      if (!container) {
        return;
      }
      for (const item of container.querySelectorAll<HTMLDetailsElement>('details.kl-toc-part')) {
        if (!item.open) {
          openedForPrint.add(item);
          item.open = true;
        }
      }
    };

    const handleAfterPrint = () => {
      for (const item of openedForPrint) {
        item.open = false;
      }
      openedForPrint.clear();
      syncAllExpanded();
    };

    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [syncAllExpanded]);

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
          <HomeSearchButton />
        </header>

        <section ref={accordionRef} className="kl-toc-accordion" aria-labelledby="guide-parts-heading">
          <div className="kl-toc-toolbar">
            <h2 id="guide-parts-heading" className="kl-toc-section-label">
              Browse by part
            </h2>
            <button
              type="button"
              className="kl-toc-toggle-all"
              aria-expanded={allExpanded}
              onClick={handleToggleAll}
            >
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </button>
          </div>

          <div className="kl-toc-parts">
            {sections.map((section) => (
              <details key={section.id} id={section.id} className="kl-toc-part" onToggle={syncAllExpanded}>
                <summary className="kl-toc-part-summary">
                  <ChevronRight className="kl-toc-part-chevron" strokeWidth={2.2} aria-hidden="true" />
                  <span className="kl-toc-part-label">
                    <span className="kl-toc-part-title">{section.title}</span>
                    {section.isAdmin ? <span className="kl-toc-admin-pill">Admin</span> : null}
                  </span>
                  <span className="kl-toc-part-count">
                    {section.topics.length} {section.topics.length === 1 ? 'guide' : 'guides'}
                  </span>
                </summary>
                <div className="kl-toc-part-body">
                  <ul className="kl-toc-list">
                    {section.topics.map((topic) => (
                      <li key={topic.url} className="kl-toc-item">
                        <Link to={topic.url} className="kl-toc-row">
                          <span className="kl-toc-row-title">{topic.title}</span>
                          <ChevronRight className="kl-toc-row-chevron" aria-hidden="true" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            ))}
          </div>
        </section>

        <footer className="kl-home-footer">
          <h2 id="guide-resources-heading" className="kl-home-footer-label">
            Printable guides &amp; live demo
          </h2>
          <nav className="kl-home-utility-links" aria-labelledby="guide-resources-heading">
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
        </footer>
      </DocsPage>
    </DocsLayout>
  );
}
