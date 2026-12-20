import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { BookOpen, Download, ExternalLink } from 'lucide-react';
import { withBasePath } from './basePath.js';

export function getGuideLayoutOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="kl-docs-brand">
          <BookOpen className="kl-docs-brand-icon" aria-hidden="true" />
          <span className="kl-docs-brand-name">Kinloom User Guide</span>
        </span>
      ),
      url: '/',
    },
    links: [
      {
        text: 'Open Live Demo',
        url: withBasePath('/demo/'),
        external: true,
        icon: <ExternalLink className="size-3.5" aria-hidden="true" />,
      },
      {
        type: 'menu',
        text: 'Download PDFs',
        icon: <Download className="size-3.5" aria-hidden="true" />,
        items: [
          {
            text: 'Family Member Guide (PDF)',
            description: 'Parts 1–4 for readers, family members, and editors.',
            url: withBasePath('/kinloom-family-guide.pdf'),
            external: true,
          },
          {
            text: 'Site Administrator Guide (PDF)',
            description: 'Part 5 supplement for archive administrators.',
            url: withBasePath('/kinloom-admin-guide.pdf'),
            external: true,
          },
        ],
      },
    ],
  };
}
