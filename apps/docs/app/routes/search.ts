import { createSearchAPI, type Index } from 'fumadocs-core/search/server';
import { source } from '../lib/source.js';

const PART_LABELS: Readonly<Record<number, string>> = {
  1: 'Part 1: Getting started',
  2: 'Part 2: Exploring your family history',
  3: 'Part 3: Discussing, researching, and editing together',
  4: 'Part 4: Optional archive features',
  5: 'Part 5: Managing your archive',
};

const RELATED_HEADING_ID = 'related-tasks';

function stripInlineMarkdown(text: string): string {
  return text.replaceAll('**', '').replaceAll('`', '').replace(/\s+/g, ' ').trim();
}

async function buildSimpleIndexes(): Promise<Index[]> {
  return Promise.all(
    source.getPages().map(async (page) => {
      const structuredData =
        typeof page.data.structuredData === 'function'
          ? await page.data.structuredData()
          : page.data.structuredData;

      const headings = structuredData.headings
        .filter((heading) => heading.id !== RELATED_HEADING_ID)
        .map((heading) => stripInlineMarkdown(heading.content));

      const bodySegments = structuredData.contents
        .filter((item) => item.heading !== RELATED_HEADING_ID)
        .map((item) => stripInlineMarkdown(item.content))
        .filter((text) => text.length > 0 && text !== page.data.description);

      const partLabel = PART_LABELS[page.data.part] ?? `Part ${page.data.part}`;

      return {
        title: page.data.title,
        description: page.data.description,
        breadcrumbs: ['Kinloom User Guide', partLabel],
        url: page.url,
        content: [...headings, ...bodySegments].join(' '),
      };
    })
  );
}

const server = createSearchAPI('simple', {
  language: 'english',
  indexes: buildSimpleIndexes,
});

export async function loader() {
  return server.staticGET();
}
