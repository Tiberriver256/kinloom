import { useFumadocsLoader } from 'fumadocs-core/source/client';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { BookOpen, Download, ExternalLink } from 'lucide-react';
import { Link } from 'react-router';
import { withBasePath } from '../lib/basePath.js';
import { getGuideLayoutOptions } from '../lib/layout.shared.js';
import { source } from '../lib/source.js';
import type { Route } from './+types/home';

export function meta() {
  return [
    { title: 'Kinloom User Guide' },
    {
      name: 'description',
      content:
        'Calm, step-by-step instructions for reading, exploring, editing, and managing a Kinloom family archive.',
    },
  ];
}

export async function loader() {
  const pages = source
    .getPages()
    .map((page) => ({
      url: page.url,
      title: page.data.title,
      description: page.data.description,
      part: page.data.part,
      audience: page.data.audience,
    }))
    .toSorted((a, b) => a.part - b.part || a.title.localeCompare(b.title));

  return {
    pageTree: await source.serializePageTree(source.getPageTree()),
    pages,
  };
}

export default function GuideHome({ loaderData }: Route.ComponentProps) {
  const { pageTree, pages } = useFumadocsLoader(loaderData);
  const partLabels: Readonly<Record<number, string>> = {
    1: 'Part 1 · Getting started',
    2: 'Part 2 · Exploring your family history',
    3: 'Part 3 · Discussing, researching, and editing',
    4: 'Part 4 · Optional archive features',
    5: 'Part 5 · Managing your archive',
  };

  return (
    <DocsLayout {...getGuideLayoutOptions()} tree={pageTree}>
      <main className="kl-home-shell">
        <header className="kl-home-header">
          <p className="kl-home-kicker">Kinloom End-User Guide</p>
          <h1 className="kl-home-title">Use your family archive with confidence</h1>
          <p className="kl-home-lead">
            Find clear, step-by-step instructions for browsing family profiles, exploring the Family Tree,
            collaborating with relatives, and managing archive settings.
          </p>
          <div className="kl-home-actions">
            <Link to="/getting-started/welcome" className="kl-home-btn-primary">
              <BookOpen className="size-4" aria-hidden="true" />
              Start reading
            </Link>
            <a href={withBasePath('/demo/')} className="kl-home-btn-secondary">
              <ExternalLink className="size-4" aria-hidden="true" />
              Open Live Demo
            </a>
          </div>
        </header>

        <section aria-label="Featured guide topics">
          <div className="kl-home-grid">
            {pages.map((page) => (
              <Link key={page.url} to={page.url} className="kl-home-card">
                <span className="kl-home-card-kicker">{partLabels[page.part] ?? `Part ${page.part}`}</span>
                <h2 className="kl-home-card-title">{page.title}</h2>
                <p className="kl-home-card-desc">{page.description}</p>
              </Link>
            ))}
          </div>
        </section>

        <section className="kl-home-pdf-strip" aria-labelledby="download-pdfs-heading">
          <h2 id="download-pdfs-heading" className="kl-home-pdf-heading">
            Download printable PDF guides
          </h2>
          <p className="kl-home-pdf-copy">
            Save or print a calm US Letter copy for offline reading or family reunions.
          </p>
          <div className="kl-home-pdf-links">
            <a href={withBasePath('/kinloom-family-guide.pdf')} className="kl-home-btn-secondary">
              <Download className="size-4" aria-hidden="true" />
              Family Member Guide (PDF)
            </a>
            <a href={withBasePath('/kinloom-admin-guide.pdf')} className="kl-home-btn-secondary">
              <Download className="size-4" aria-hidden="true" />
              Site Administrator Supplement (PDF)
            </a>
          </div>
        </section>
      </main>
    </DocsLayout>
  );
}
