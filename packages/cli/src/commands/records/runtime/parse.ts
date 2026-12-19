import { gunzipSync } from 'node:zlib';
import * as cheerio from 'cheerio';
import { type X2jOptions, XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';

export type CheerioDocument = cheerio.CheerioAPI;

export function loadHtml(html: string): CheerioDocument {
  return cheerio.load(html);
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function cleanHtmlText(
  html: string,
  options: { readonly stripScriptsAndStyles?: boolean } = {}
): string {
  const $ = loadHtml(`<body>${html}</body>`);
  if (options.stripScriptsAndStyles) {
    $('script, style').remove();
  }
  const chunks: string[] = [];
  const rootContents = $('body').contents();
  const collectText = (nodes: typeof rootContents): void => {
    nodes.each((_idx, node) => {
      if (node.type === 'text') {
        if (node.data) {
          chunks.push(node.data);
        }
        return;
      }
      if ('children' in node && node.children.length > 0) {
        collectText($(node).contents());
      }
    });
  };
  collectText(rootContents);
  return collapseWhitespace(chunks.join(' '));
}

export function extractFormHiddenInputs($: CheerioDocument, formSelector = 'form'): Record<string, string> {
  const result: Record<string, string> = {};
  const scope = $(formSelector);
  const inputs = scope.length > 0 ? scope.find('input[type="hidden"]') : $('input[type="hidden"]');
  inputs.each((_idx, el) => {
    const name = $(el).attr('name');
    if (name) {
      result[name] = $(el).attr('value') ?? '';
    }
  });
  return result;
}

export interface SectionGuideLink {
  readonly section: string;
  readonly title: string;
  readonly url: string;
}

export interface ExtractSectionGuideLinksOptions {
  readonly baseUrl: string;
  readonly defaultSection: string;
  readonly filter?: string | undefined;
  readonly limit?: number | undefined;
}

export function resolveSafeUrlAgainst(href: string | undefined, base: string): string | null {
  const trimmed = href?.trim() ?? '';
  if (!trimmed || trimmed.startsWith('#')) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('mailto:') || lower.startsWith('tel:')) {
    return null;
  }
  try {
    const normalizedBase = base.endsWith('/') ? base : `${base}/`;
    const resolved = new URL(trimmed, normalizedBase);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

export function extractSectionGuideLinks(
  html: string,
  options: ExtractSectionGuideLinksOptions
): readonly SectionGuideLink[] {
  const $ = loadHtml(html);
  const scope = $('main').length > 0 ? $('main').first() : $('body');
  const filterLower = options.filter?.trim().toLowerCase() ?? '';
  const results: SectionGuideLink[] = [];
  const seen = new Set<string>();
  let currentSection = options.defaultSection;

  scope.find('h2, h3, a[href]').each((_idx, el) => {
    if (options.limit !== undefined && results.length >= options.limit) {
      return;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'h2' || tag === 'h3') {
      const heading = collapseWhitespace($(el).text());
      if (heading) {
        currentSection = heading;
      }
      return;
    }
    const anchor = $(el);
    const title = collapseWhitespace(anchor.text());
    const url = resolveSafeUrlAgainst(anchor.attr('href'), options.baseUrl);
    if (!title || !url || seen.has(url)) {
      return;
    }
    if (
      filterLower &&
      !title.toLowerCase().includes(filterLower) &&
      !currentSection.toLowerCase().includes(filterLower)
    ) {
      return;
    }
    seen.add(url);
    results.push({
      section: currentSection,
      title,
      url,
    });
  });

  return results;
}

export function parseXml(xml: string, options: Partial<X2jOptions> = {}): unknown {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    ...options,
  });
  return parser.parse(xml);
}

export function unzipEntries(zipBytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(zipBytes);
}

export function gunzipBytes(gzipBytes: Uint8Array): Buffer {
  return gunzipSync(gzipBytes);
}
