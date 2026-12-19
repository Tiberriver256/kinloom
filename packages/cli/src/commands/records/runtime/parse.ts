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
