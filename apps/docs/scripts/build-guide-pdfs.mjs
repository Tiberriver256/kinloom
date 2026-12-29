#!/usr/bin/env node
/**
 * Single-source MDX -> Dual Typst PDF compiler for the Kinloom End-User Documentation Guide.
 * Parses constrained MDX pages under `apps/docs/content/docs/**\/*.mdx` via remark + remark-mdx +
 * remark-gfm + gray-matter and compiles two publication-grade US Letter PDFs via Typst:
 *   1. `apps/docs/public/kinloom-family-guide.pdf` (Parts 1-4)
 *   2. `apps/docs/public/kinloom-admin-guide.pdf` (Part 5 - Site Administrator Supplement)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import {
  ADMIN_COVER_TABLE_ROWS,
  DEFAULT_OPTIONAL_FEATURE_LABEL,
  PART_METADATA,
} from '../app/lib/guideChrome.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(THIS_DIR, '..');
const CONTENT_DIR = path.join(DOCS_DIR, 'content', 'docs');
const PUBLIC_DIR = path.join(DOCS_DIR, 'public');
const ONLINE_BASE_URL = 'https://tiberriver256.github.io/kinloom';

export const GUIDE_LAYOUT_SPEC = Object.freeze({
  paperWidthIn: 8.5,
  paperHeightIn: 11.0,
  marginTopIn: 0.95,
  marginBottomIn: 1.0,
  marginLeftIn: 0.9,
  marginRightIn: 0.9,
  bodySizePt: 10.0,
  parLeadingEm: 0.96,
  parSpacingEm: 1.2,
  enumTight: false,
  enumSpacingPt: 13.0,
  listTight: false,
  listSpacingPt: 11.5,
  calloutLeadingEm: 0.94,
  calloutTitleBelowPt: 9.0,
  tableLeadingEm: 0.88,
  tocPartBelowPt: 14.5,
  tocTopicBelowPt: 15.8,
  inlineCodeBaselinePt: 0.0,
});

const mdxProcessor = remark().use(remarkGfm).use(remarkMdx);

export function escapeTypstText(raw) {
  return String(raw)
    .replaceAll('↪', '→')
    .replaceAll('↩', '←')
    .replaceAll('\\', '\\\\')
    .replaceAll('#', '\\#')
    .replaceAll('$', '\\$')
    .replaceAll('@', '\\@')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('`', '\\`')
    .replaceAll('~', '\\~')
    .replaceAll('+', '\\+')
    .replaceAll(';', '\\;')
    .replace(/(^|\s)(\d+)\.(?=\s)/g, '$1$2\\.');
}

export function escapeTypstString(raw) {
  return String(raw).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

export function routeToTypstLabel(route) {
  const clean = route.replace(/^\/+|\/+$/g, '') || 'home';
  return `page-${clean.replace(/[^a-zA-Z0-9-]+/g, '-')}`;
}

function getJsxAttr(node, name) {
  for (const attr of node.attributes ?? []) {
    if (attr.type === 'mdxJsxAttribute' && attr.name === name && typeof attr.value === 'string') {
      return attr.value;
    }
  }
  return undefined;
}

function extractPlainText(node) {
  if (!node || typeof node !== 'object') {
    return '';
  }
  if (typeof node.value === 'string') {
    return node.value;
  }
  if (Array.isArray(node.children)) {
    return node.children.map(extractPlainText).join('');
  }
  return '';
}

export function resolveGuideFonts(typstBin = 'typst') {
  const probe = spawnSync(typstBin, ['fonts'], { encoding: 'utf8' });
  const installed = new Set(
    (probe.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  );
  const pick = (candidates, fallback) => candidates.find((c) => installed.has(c)) ?? fallback;
  return {
    serif: pick(['Noto Serif', 'Caladea', 'Libertinus Serif', 'Liberation Serif'], 'Libertinus Serif'),
    sans: pick(
      ['Noto Sans', 'Inter', 'Adwaita Sans', 'DejaVu Sans', 'Liberation Sans', 'Caladea'],
      'Caladea'
    ),
    mono: pick(['Noto Sans Mono', 'DejaVu Sans Mono', 'Liberation Mono'], 'DejaVu Sans Mono'),
  };
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Collects all guide MDX pages in canonical sidebar order derived from `meta.json`.
 */
export function loadOrderedGuidePages(contentDir = CONTENT_DIR) {
  const rootMeta = readJsonIfExists(path.join(contentDir, 'meta.json'));
  const orderedRelPaths = [];
  const seen = new Set();

  function addMdx(relPath) {
    const normalized = relPath.replaceAll(path.sep, '/');
    const abs = path.join(contentDir, normalized);
    if (!fs.existsSync(abs) || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    orderedRelPaths.push(normalized);
  }

  function walkFolder(folderRel) {
    const folderAbs = path.join(contentDir, folderRel);
    if (!fs.existsSync(folderAbs)) {
      return;
    }
    const folderMeta = readJsonIfExists(path.join(folderAbs, 'meta.json'));
    const entries = Array.isArray(folderMeta?.pages) ? folderMeta.pages : [];
    for (const item of entries) {
      if (typeof item !== 'string' || item.startsWith('---')) {
        continue;
      }
      const candidateMdx = path.join(folderRel, `${item}.mdx`);
      const candidateSub = path.join(folderRel, item);
      if (fs.existsSync(path.join(contentDir, candidateMdx))) {
        addMdx(candidateMdx);
      } else if (
        fs.existsSync(path.join(contentDir, candidateSub)) &&
        fs.statSync(path.join(contentDir, candidateSub)).isDirectory()
      ) {
        walkFolder(candidateSub);
      }
    }
    for (const dirent of fs
      .readdirSync(folderAbs, { withFileTypes: true })
      .toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (dirent.isFile() && dirent.name.endsWith('.mdx')) {
        addMdx(path.join(folderRel, dirent.name));
      } else if (dirent.isDirectory()) {
        walkFolder(path.join(folderRel, dirent.name));
      }
    }
  }

  if (Array.isArray(rootMeta?.pages)) {
    for (const item of rootMeta.pages) {
      if (typeof item !== 'string' || item.startsWith('---')) {
        continue;
      }
      const asMdx = `${item}.mdx`;
      if (fs.existsSync(path.join(contentDir, asMdx))) {
        addMdx(asMdx);
      } else if (
        fs.existsSync(path.join(contentDir, item)) &&
        fs.statSync(path.join(contentDir, item)).isDirectory()
      ) {
        walkFolder(item);
      }
    }
  }
  walkFolder('');

  return orderedRelPaths.map((relPath) => {
    const absPath = path.join(contentDir, relPath);
    const raw = fs.readFileSync(absPath, 'utf8');
    const parsed = matter(raw);
    const fm = parsed.data ?? {};
    const noExt = relPath.replace(/\.mdx$/i, '');
    const route = noExt === 'index' ? '/' : `/${noExt.replace(/\/index$/, '')}`;
    const ast = mdxProcessor.parse(parsed.content);
    return {
      relPath,
      route,
      label: routeToTypstLabel(route),
      title: String(fm.title ?? ''),
      description: String(fm.description ?? ''),
      part: Number(fm.part ?? 1),
      audience: String(fm.audience ?? 'Everyone'),
      optionalFeature: Boolean(fm.optionalFeature),
      screenshot: typeof fm.screenshot === 'string' ? fm.screenshot : null,
      ast,
    };
  });
}

function renderStyledLink(targetExpr, labelContent) {
  return `#link(${targetExpr})[#text(fill: rgb("#562e07"))[#underline(offset: 2.4pt, stroke: 0.5pt + rgb("#9c7852"), evade: true)[${labelContent}]]]`;
}

function renderInlineNodes(nodes, context) {
  return (nodes ?? []).map((node) => renderInlineNode(node, context)).join('');
}

function renderInlineNode(node, context) {
  switch (node.type) {
    case 'text':
      return escapeTypstText(node.value ?? '');
    case 'strong':
      return `#strong[${renderInlineNodes(node.children, context)}]`;
    case 'emphasis':
      return `#emph[${renderInlineNodes(node.children, context)}]`;
    case 'inlineCode':
      return `#box(fill: rgb("#f2ece0"), stroke: 0.45pt + rgb("#dcd2be"), inset: (x: 3.5pt, y: 1.4pt), outset: (y: 0.8pt), baseline: ${GUIDE_LAYOUT_SPEC.inlineCodeBaselinePt}pt, radius: 2.5pt)[#text(font: "${escapeTypstString(context.fonts.mono)}", size: 8.6pt, fill: rgb("#23272e"))[${escapeTypstText(node.value ?? '')}]]`;
    case 'break':
      return ' \\\n';
    case 'link': {
      const label = renderInlineNodes(node.children, context);
      const href = String(node.url ?? '').trim();
      if (/^https?:\/\//i.test(href)) {
        return renderStyledLink(`"${escapeTypstString(href)}"`, label);
      }
      const cleanPath = href.split('#')[0].split('?')[0].replace(/\/+$/, '') || '/';
      if (context.localRouteToLabel.has(cleanPath)) {
        const targetLabel = context.localRouteToLabel.get(cleanPath);
        return renderStyledLink(`<${targetLabel}>`, label);
      }
      const externalUrl = href.startsWith('/') ? `${ONLINE_BASE_URL}${href}` : `${ONLINE_BASE_URL}/${href}`;
      return renderStyledLink(`"${escapeTypstString(externalUrl)}"`, label);
    }
    case 'image':
      return renderFigureBlock(node, context);
    default:
      if (Array.isArray(node.children)) {
        return renderInlineNodes(node.children, context);
      }
      return '';
  }
}

function renderProbe(fields) {
  const entries = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => {
      if (typeof v === 'number' || typeof v === 'boolean') {
        return `${k}: ${v}`;
      }
      return `${k}: "${escapeTypstString(String(v))}"`;
    });
  return `#metadata((${entries.join(', ')})) <kinloom-guide-probe>`;
}

function renderFigureBlock(imageNode, context) {
  const rawSrc = String(imageNode.url ?? '').trim();
  const filename = path.basename(rawSrc);
  const publicImgPath = path.join(context.publicDir, 'images', filename);
  if (!fs.existsSync(publicImgPath)) {
    throw new Error(`Typst PDF build: referenced image '${rawSrc}' not found at ${publicImgPath}`);
  }
  // Typst resolves leading-slash paths relative to `--root` (`apps/docs`).
  const typstImgPath = `/public/images/${filename}`;
  const alt = escapeTypstText(String(imageNode.alt ?? '').trim());

  const widthExpr = context.compactFigure ? '84%' : context.hasOptionalFeature ? '90%' : '100%';

  return [
    '#block(breakable: false, above: 8pt, below: 16pt)[',
    `  ${renderProbe({ kind: 'figure', route: context.route ?? '', src: filename })}`,
    `  #align(center)[#box(width: ${widthExpr})[`,
    '    #box(width: 100%, fill: rgb("#fcf9f2"), stroke: 0.55pt + rgb("#d8cfc0"), radius: 5pt, inset: 4pt)[',
    `      #image("${escapeTypstString(typstImgPath)}", width: 100%)`,
    '    ]',
    alt
      ? `    #v(6.5pt)\n    #align(left)[#par(leading: 0.72em)[#text(size: 8.4pt, fill: rgb("#555046"), style: "italic")[${alt}]]]`
      : '',
    '  ]]',
    ']',
  ]
    .filter(Boolean)
    .join('\n');
}

function renderTableBlock(tableNode, context) {
  const rows = tableNode.children ?? [];
  if (rows.length === 0) {
    return '';
  }
  const colCount = rows[0].children?.length ?? 1;
  const colSpec =
    colCount === 2
      ? context.compactFigure
        ? '(2.05in, 1fr)'
        : '(1.65in, 1fr)'
      : colCount === 3
        ? '(1.15fr, 1.45fr, 1.15fr)'
        : `(${Array.from({ length: colCount }, () => '1fr').join(', ')})`;

  const insetExpr = colCount >= 4 ? '(x: 8pt, y: 6.5pt)' : '(x: 10pt, y: 8pt)';
  const lines = [
    '#block(breakable: false, above: 8pt, below: 15pt)[',
    `  ${renderProbe({ kind: 'table', route: context.route ?? '', rows: rows.length })}`,
    `  #set par(leading: ${GUIDE_LAYOUT_SPEC.tableLeadingEm}em, spacing: 0.65em)`,
    `  #set text(size: ${colCount >= 4 ? '8.9pt' : '9.3pt'})`,
    '  #table(',
    `    columns: ${colSpec},`,
    `    inset: ${insetExpr},`,
    '    stroke: 0.5pt + rgb("#ded5c3"),',
    '    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },',
  ];

  rows.forEach((row, rowIdx) => {
    const cells = row.children ?? [];
    const renderedCells = cells.map((cell) => {
      const content = renderInlineNodes(cell.children, context);
      return rowIdx === 0 ? `[#strong[${content}]]` : `[${content}]`;
    });
    if (rowIdx === 0) {
      lines.push(`    table.header(${renderedCells.join(', ')}),`);
    } else {
      lines.push(`    ${renderedCells.join(', ')},`);
    }
  });

  lines.push('  )');
  lines.push(']');
  return lines.join('\n');
}

function renderCalloutBodyNodes(nodes, context) {
  const parts = [];
  for (const child of nodes ?? []) {
    if (child.type === 'paragraph') {
      parts.push(renderInlineNodes(child.children, context));
    } else if (child.type === 'list') {
      const marker = child.ordered ? '+' : '-';
      const items = (child.children ?? []).map((item) => {
        const itemText = (item.children ?? [])
          .map((c) => (c.type === 'paragraph' ? renderInlineNodes(c.children, context) : ''))
          .filter(Boolean)
          .join(' ');
        return `${marker} ${itemText}`;
      });
      parts.push(items.join('\n'));
    } else {
      const fallback = renderBlockNodes([child], context, { skipLeadStyle: true });
      if (fallback) {
        parts.push(fallback);
      }
    }
  }
  return parts.join('\n\n');
}

function renderListNode(listNode, context, { startIndex = 1 } = {}) {
  const items = listNode.children ?? [];
  if (listNode.ordered && startIndex > 1) {
    const contentBlocks = items
      .map((item) => {
        const parts = (item.children ?? []).map((child) =>
          child.type === 'paragraph'
            ? renderInlineNodes(child.children, context)
            : renderBlockNodes([child], context, { skipLeadStyle: true })
        );
        return `[${parts.join('\n  ')}]`;
      })
      .join('');
    return `#block(above: 0pt, below: 13pt)[#enum(tight: false, start: ${startIndex})${contentBlocks}]`;
  }
  const marker = listNode.ordered ? '+' : '-';
  const renderedItems = items.map((item) => {
    const parts = (item.children ?? []).map((child) =>
      child.type === 'paragraph'
        ? renderInlineNodes(child.children, context)
        : renderBlockNodes([child], context, { skipLeadStyle: true })
    );
    return `${marker} ${parts.join('\n  ')}`;
  });
  return `#block(above: 4pt, below: 13pt)[\n${renderedItems.join('\n\n')}\n]`;
}

function renderCalloutGroup(calloutNodes, context) {
  const renderedGroup = calloutNodes.map((calloutNode, idx) => {
    const type = getJsxAttr(calloutNode, 'type') === 'tip' ? 'tip' : 'note';
    const title = getJsxAttr(calloutNode, 'title') ?? (type === 'tip' ? 'TIP' : 'NOTE');
    const accentHex = type === 'tip' ? '#244a3c' : '#562e07';
    const tintHex = type === 'tip' ? '#f4f8f5' : '#faf6ee';
    const borderHex = type === 'tip' ? '#cad8cf' : '#ded5c3';
    const innerBody = renderCalloutBodyNodes(calloutNode.children, context);
    const abovePt = idx === 0 ? '0pt' : '13pt';
    return [
      `  #block(breakable: false, above: ${abovePt}, below: 0pt)[`,
      `    ${renderProbe({ kind: 'callout', calloutType: type, route: context.route ?? '' })}`,
      `    #block(width: 100%, fill: rgb("${tintHex}"), stroke: (left: 2.75pt + rgb("${accentHex}"), rest: 0.5pt + rgb("${borderHex}")), radius: (right: 4pt, left: 1.5pt), inset: (x: 13.5pt, y: 11.5pt))[`,
      `      #set par(leading: ${GUIDE_LAYOUT_SPEC.calloutLeadingEm}em, spacing: 0.85em)`,
      `      #block(above: 0pt, below: ${GUIDE_LAYOUT_SPEC.calloutTitleBelowPt}pt)[#text(size: 7.8pt, weight: "bold", tracking: 0.06em, fill: rgb("${accentHex}"))[${escapeTypstText(title.toUpperCase())}]]`,
      `      #block(above: 0pt, below: 0pt)[#text(size: 9.4pt, fill: rgb("#35312b"))[${innerBody}]]`,
      '    ]',
      '  ]',
    ].join('\n');
  });

  return ['#block(breakable: false, above: 13pt, below: 14pt)[', ...renderedGroup, ']'].join('\n');
}

function renderBlockNodes(nodes, context, options = {}) {
  const blocks = [];
  let sawLead = Boolean(options.skipLeadStyle);
  let sawPreProcedureSection = false;
  let sawPreProcedureList = false;
  let sawTable = false;
  let emittedProcedurePageBreak = false;
  const list = nodes ?? [];

  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];

    if (node.type === 'heading') {
      if (node.depth === 1) {
        // Page H1 is rendered by the structured task page header.
        continue;
      }
      const plainHeading = extractPlainText(node).trim();
      const headingText = renderInlineNodes(node.children, context);

      // Keep "Related tasks" heading coupled with its bullet list so it never orphans.
      if (
        node.depth === 2 &&
        plainHeading.toLowerCase() === 'related tasks' &&
        list[i + 1]?.type === 'list'
      ) {
        const relatedList = renderListNode(list[i + 1], context);
        blocks.push(
          [
            '#block(breakable: false, above: 18pt, below: 6pt)[',
            `  ${renderProbe({ kind: 'heading', level: 3, text: plainHeading, route: context.route ?? '' })}`,
            `  #heading(level: 3, outlined: false)[${headingText}]`,
            `  ${relatedList}`,
            ']',
          ].join('\n')
        );
        i += 1;
        continue;
      }

      if (node.depth === 2) {
        // On screenshot + table/summary-list pages, or no-screenshot pages with both a table
        // and summary bullets, start the numbered procedure cleanly on Page 2.
        const startsPostSectionProcedure =
          ((context.compactFigure && sawPreProcedureSection) ||
            (!context.hasScreenshot && sawTable && sawPreProcedureList)) &&
          list[i + 1]?.type === 'list' &&
          list[i + 1]?.ordered;
        if (startsPostSectionProcedure) {
          emittedProcedurePageBreak = true;
        }
        blocks.push(
          [
            startsPostSectionProcedure ? '#pagebreak(weak: true)' : '',
            renderProbe({ kind: 'heading', level: 3, text: plainHeading, route: context.route ?? '' }),
            `#heading(level: 3, outlined: false)[${headingText}]`,
          ]
            .filter(Boolean)
            .join('\n')
        );
      } else if (node.depth === 3 && list[i + 1]?.type === 'list' && !list[i + 1]?.ordered) {
        const subSections = [];
        let cursor = i;
        while (
          list[cursor]?.type === 'heading' &&
          list[cursor].depth === 3 &&
          list[cursor + 1]?.type === 'list' &&
          !list[cursor + 1].ordered
        ) {
          const subPlain = extractPlainText(list[cursor]).trim();
          const subText = renderInlineNodes(list[cursor].children, context);
          const subList = renderListNode(list[cursor + 1], context);
          const topGap = subSections.length === 0 ? '0pt' : '12pt';
          subSections.push(
            [
              `  ${renderProbe({ kind: 'heading', level: 4, text: subPlain, route: context.route ?? '' })}`,
              `  #block(above: ${topGap}, below: 8pt)[#text(weight: "semibold", size: 10.4pt, fill: rgb("#23272e"))[${subText}]]`,
              `  ${subList}`,
            ].join('\n')
          );
          cursor += 2;
        }
        const leadBreak = context.hasScreenshot && subSections.length >= 2 ? '#pagebreak(weak: true)\n' : '';
        blocks.push(
          `${leadBreak}${['#block(breakable: false, above: 14pt, below: 8pt)[', ...subSections, ']'].join('\n')}`
        );
        i = cursor - 1;
      } else {
        blocks.push(
          [
            renderProbe({ kind: 'heading', level: 4, text: plainHeading, route: context.route ?? '' }),
            `#block(sticky: true, above: 14pt, below: 8pt)[#text(weight: "semibold", size: 10.4pt, fill: rgb("#23272e"))[${headingText}]]`,
          ].join('\n')
        );
      }
      continue;
    }

    if (node.type === 'paragraph') {
      if (node.children?.length === 1 && node.children[0].type === 'image') {
        blocks.push(renderFigureBlock(node.children[0], context));
        continue;
      }
      const content = renderInlineNodes(node.children, context);
      if (!sawLead) {
        sawLead = true;
        blocks.push(
          `#block(above: 0pt, below: 15pt)[#par(leading: ${GUIDE_LAYOUT_SPEC.parLeadingEm}em)[#text(size: 10.5pt, fill: rgb("#444038"))[${content}]]]`
        );
      } else {
        blocks.push(`#par[${content}]`);
      }
      continue;
    }

    if (node.type === 'list') {
      // On single-screenshot tasks without a pre-procedure section, balance the 2-page spread by
      // keeping the trailing steps coupled with the Callout pair so Page 1 stays calm (<= 90% fill)
      // and Page 2 opens with actionable steps rather than bare callout boxes.
      const items = node.children ?? [];
      if (!node.ordered) {
        sawPreProcedureSection = true;
        sawPreProcedureList = true;
      }
      const nextIsCallout = list[i + 1]?.type === 'mdxJsxFlowElement' && list[i + 1].name === 'Callout';
      const nextIsPostProcedureHeading =
        list[i + 1]?.type === 'heading' &&
        !emittedProcedurePageBreak &&
        extractPlainText(list[i + 1])
          .trim()
          .toLowerCase() !== 'related tasks';
      if (node.ordered && context.hasScreenshot && items.length >= 6 && nextIsPostProcedureHeading) {
        const splitAt = context.compactFigure
          ? context.hasOptionalFeature
            ? Math.min(2, items.length - 2)
            : items.length - 1
          : Math.min(4, items.length - 2);
        const headList = { ...node, children: items.slice(0, splitAt) };
        const tailList = { ...node, children: items.slice(splitAt) };
        blocks.push(renderListNode(headList, context));
        blocks.push('#pagebreak(weak: true)');
        blocks.push(renderListNode(tailList, context, { startIndex: splitAt + 1 }));
        continue;
      }
      if (
        node.ordered &&
        context.hasScreenshot &&
        !context.compactFigure &&
        items.length >= 5 &&
        nextIsCallout
      ) {
        const firstThreeChars = items
          .slice(0, 3)
          .map((item) => extractPlainText(item))
          .join(' ').length;
        const maxHeadSteps = context.hasOptionalFeature || firstThreeChars > 340 ? 2 : 3;
        const splitAt = Math.min(maxHeadSteps, items.length - 2);
        const headList = { ...node, children: items.slice(0, splitAt) };
        const tailList = { ...node, children: items.slice(splitAt) };
        const calloutGroup = [];
        while (list[i + 1]?.type === 'mdxJsxFlowElement' && list[i + 1].name === 'Callout') {
          i += 1;
          calloutGroup.push(list[i]);
        }
        blocks.push(renderListNode(headList, context));
        blocks.push(
          [
            '#block(breakable: false, above: 0pt, below: 12pt)[',
            renderListNode(tailList, context, { startIndex: splitAt + 1 }),
            renderCalloutGroup(calloutGroup, context),
            ']',
          ].join('\n')
        );
        continue;
      }
      if (
        node.ordered &&
        !context.hasScreenshot &&
        !sawTable &&
        context.hasOptionalFeature &&
        items.length >= 6 &&
        nextIsCallout
      ) {
        const splitAt = items.length - 2;
        const headList = { ...node, children: items.slice(0, splitAt) };
        const tailList = { ...node, children: items.slice(splitAt) };
        const calloutGroup = [];
        while (list[i + 1]?.type === 'mdxJsxFlowElement' && list[i + 1].name === 'Callout') {
          i += 1;
          calloutGroup.push(list[i]);
        }
        blocks.push(renderListNode(headList, context));
        blocks.push(
          [
            '#pagebreak(weak: true)',
            '#block(breakable: false, above: 0pt, below: 12pt)[',
            renderListNode(tailList, context, { startIndex: splitAt + 1 }),
            renderCalloutGroup(calloutGroup, context),
            ']',
          ].join('\n')
        );
        continue;
      }
      blocks.push(renderListNode(node, context));
      continue;
    }

    if (node.type === 'table') {
      sawTable = true;
      sawPreProcedureSection = true;
      blocks.push(renderTableBlock(node, context));
      continue;
    }

    if (node.type === 'mdxJsxFlowElement') {
      if (node.name === 'OptionalFeature') {
        const label = getJsxAttr(node, 'label') ?? DEFAULT_OPTIONAL_FEATURE_LABEL;
        blocks.push(
          [
            '#block(breakable: false, above: 4pt, below: 14pt)[',
            `  ${renderProbe({ kind: 'optional-feature', route: context.route ?? '' })}`,
            '  #block(width: 100%, fill: rgb("#faf6ee"), stroke: (left: 2.5pt + rgb("#8c6239"), rest: 0.5pt + rgb("#ded5c3")), radius: (right: 4pt, left: 1.5pt), inset: (x: 12.5pt, y: 10pt))[',
            '    #set par(leading: 0.90em, spacing: 0.7em)',
            `    #text(size: 9.2pt, fill: rgb("#4e4a42"))[${escapeTypstText(label)}]`,
            '  ]',
            ']',
          ].join('\n')
        );
        continue;
      }

      if (node.name === 'Callout') {
        const group = [node];
        while (list[i + 1]?.type === 'mdxJsxFlowElement' && list[i + 1].name === 'Callout') {
          i += 1;
          group.push(list[i]);
        }
        const nextNode = list[i + 1];
        const nextIsRelated =
          nextNode?.type === 'heading' &&
          nextNode.depth === 2 &&
          extractPlainText(nextNode).trim().toLowerCase() === 'related tasks' &&
          list[i + 2]?.type === 'list';

        if (!context.hasScreenshot && sawTable && nextIsRelated && !emittedProcedurePageBreak) {
          const relatedHeadingText = renderInlineNodes(nextNode.children, context);
          const relatedList = renderListNode(list[i + 2], context);
          const relatedBlock = [
            '#block(breakable: false, above: 18pt, below: 6pt)[',
            `  ${renderProbe({ kind: 'heading', level: 3, text: extractPlainText(nextNode).trim(), route: context.route ?? '' })}`,
            `  #heading(level: 3, outlined: false)[${relatedHeadingText}]`,
            `  ${relatedList}`,
            ']',
          ].join('\n');
          i += 2;

          if (group.length >= 2) {
            blocks.push(renderCalloutGroup([group[0]], context));
            blocks.push(
              [
                '#pagebreak(weak: true)',
                '#block(breakable: false, above: 0pt, below: 6pt)[',
                renderCalloutGroup(group.slice(1), context),
                relatedBlock,
                ']',
              ].join('\n')
            );
          } else {
            blocks.push(
              [
                '#block(breakable: false, above: 13pt, below: 6pt)[',
                renderCalloutGroup(group, context),
                relatedBlock,
                ']',
              ].join('\n')
            );
          }
          continue;
        }

        blocks.push(renderCalloutGroup(group, context));
      }
    }
  }

  return blocks.join('\n\n');
}

function renderPartOpener(partNum, partPages, fonts) {
  const meta = PART_METADATA[partNum] ?? {
    kicker: `Part ${partNum}`,
    title: `Part ${partNum}`,
    fullTitle: `Part ${partNum}`,
    summary: 'Step-by-step instructions for this section of your Kinloom family archive.',
  };

  const topicRows = partPages
    .map((p) => {
      const titleEsc = escapeTypstText(p.title);
      return `    grid(columns: (auto, 1fr, auto), gutter: 6pt, align: (left + bottom, left + bottom, right + bottom), link(<${p.label}>)[#text(size: 9.8pt, fill: rgb("#2d2a25"))[${titleEsc}]], box(width: 1fr, repeat(gap: 3.5pt)[#text(fill: rgb("#c8bfb0"))[.]]), context { let pg = query(<${p.label}>).first().location().page(); text(size: 9.4pt, fill: rgb("#6a6459"), number-width: "tabular")[#pg] }),`;
    })
    .join('\n');

  return [
    '#pagebreak(weak: true)',
    '#metadata((kind: "part-opener-page")) <kinloom-guide-part-opener>',
    renderProbe({ kind: 'part-opener', part: partNum, title: meta.fullTitle }),
    '#v(28pt)',
    `#text(font: "${escapeTypstString(fonts.sans)}", size: 8.8pt, weight: "bold", tracking: 0.1em, fill: rgb("#562e07"))[${escapeTypstText(meta.kicker.toUpperCase())}]`,
    '#v(7pt)',
    '#line(length: 44pt, stroke: 2pt + rgb("#562e07"))',
    '#v(10pt)',
    `#heading(level: 1)[${escapeTypstText(meta.fullTitle)}]`,
    '#v(11pt)',
    `#par(leading: 0.94em)[#text(size: 11pt, fill: rgb("#4e4a42"))[${escapeTypstText(meta.summary)}]]`,
    '#v(24pt)',
    '#line(length: 100%, stroke: 0.6pt + rgb("#ded5c3"))',
    '#v(14pt)',
    `#text(font: "${escapeTypstString(fonts.sans)}", size: 8.2pt, weight: "bold", tracking: 0.07em, fill: rgb("#6a6459"))[TOPICS IN THIS PART]`,
    '#v(13pt)',
    '#stack(',
    '  spacing: 12.5pt,',
    topicRows,
    ')',
    '#pagebreak()',
  ].join('\n');
}

export function generateGuideTypstSource({
  bookTitle,
  shortTitle,
  subtitle,
  editionLabel,
  pages,
  fonts,
  publicDir = PUBLIC_DIR,
  isAdminSupplement = false,
}) {
  const localRouteToLabel = new Map(pages.map((p) => [p.route, p.label]));
  const context = { fonts, localRouteToLabel, publicDir };

  const partsMap = new Map();
  for (const page of pages) {
    if (!partsMap.has(page.part)) {
      partsMap.set(page.part, []);
    }
    partsMap.get(page.part).push(page);
  }
  const orderedParts = [...partsMap.keys()].toSorted((a, b) => a - b);

  const roleRoutingTable = isAdminSupplement
    ? [
        '#block(breakable: false)[',
        '  #text(font: "' +
          escapeTypstString(fonts.serif) +
          '", size: 12.5pt, weight: "bold", fill: rgb("#23272e"))[Who this supplement is for]',
        '  #v(10pt)',
        `  #set par(leading: ${GUIDE_LAYOUT_SPEC.tableLeadingEm}em, spacing: 0.65em)`,
        '  #set text(size: 9.5pt)',
        '  #table(',
        '    columns: (1.55in, 1fr),',
        '    inset: (x: 10pt, y: 8.5pt),',
        '    stroke: 0.5pt + rgb("#ded5c3"),',
        '    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },',
        '    table.header([#strong[Section]], [#strong[What you manage]]),',
        ...ADMIN_COVER_TABLE_ROWS.map(
          (row) => `    [#strong[${escapeTypstText(row.section)}]], [${escapeTypstText(row.description)}],`
        ),
        '  )',
        ']',
      ].join('\n')
    : [
        '#block(breakable: false)[',
        '  #text(font: "' +
          escapeTypstString(fonts.serif) +
          '", size: 12.5pt, weight: "bold", fill: rgb("#23272e"))[Where to start based on your role]',
        '  #v(10pt)',
        `  #set par(leading: ${GUIDE_LAYOUT_SPEC.tableLeadingEm}em, spacing: 0.65em)`,
        '  #set text(size: 9.5pt)',
        '  #table(',
        '    columns: (1.35in, 1fr),',
        '    inset: (x: 10pt, y: 8.5pt),',
        '    stroke: 0.5pt + rgb("#ded5c3"),',
        '    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },',
        '    table.header([#strong[Your role]], [#strong[Start with]]),',
        '    [#strong[Guest]], [Part 1 (Getting started) and Part 2 (Exploring your family history).],',
        '    [#strong[Viewer]], [Parts 1, 2, and 4, plus commenting and research requests in Part 3.],',
        '    [#strong[Editor]], [Parts 1–4, especially adding records, dates, photos, and reviewing changes in Part~3.],',
        '    [#strong[Administrator]], [Use this guide alongside the companion Site Administrator Supplement (Part 5).],',
        '  )',
        ']',
      ].join('\n');

  const bodySections = [];

  for (const partNum of orderedParts) {
    const partPages = partsMap.get(partNum);
    bodySections.push(renderPartOpener(partNum, partPages, fonts));

    partPages.forEach((page, pageIdx) => {
      if (pageIdx > 0) {
        bodySections.push('#pagebreak(weak: true)');
      }

      const pills = [`For: ${page.audience}`];
      if (page.optionalFeature) {
        pills.push('Optional archive feature');
      }
      const pillsTypst = pills
        .map(
          (pill) =>
            `#box(fill: rgb("#f2ece0"), stroke: 0.5pt + rgb("#d8cfc0"), radius: 99pt, inset: (x: 8.5pt, y: 3.5pt))[#text(size: 8.2pt, weight: "medium", fill: rgb("#4e4a42"))[${escapeTypstText(pill)}]]`
        )
        .join(' #h(6pt) ');

      const children = page.ast.children ?? [];
      const hasTable = children.some((n) => n.type === 'table');
      const firstOrderedIdx = children.findIndex((n) => n.type === 'list' && n.ordered === true);
      const hasPreProcedureList =
        firstOrderedIdx > 0 &&
        children.slice(0, firstOrderedIdx).some((n) => n.type === 'list' && n.ordered !== true);
      const hasOptionalFeature = Boolean(
        page.optionalFeature ||
          children.some((n) => n.type === 'mdxJsxFlowElement' && n.name === 'OptionalFeature')
      );
      const pageContext = {
        ...context,
        route: page.route,
        hasScreenshot: Boolean(page.screenshot),
        hasOptionalFeature,
        compactFigure: Boolean(page.screenshot && (hasTable || hasPreProcedureList)),
      };

      bodySections.push(
        [
          renderProbe({
            kind: 'task-start',
            route: page.route,
            title: page.title,
            part: page.part,
            hasScreenshot: Boolean(page.screenshot),
            hasTable,
          }),
          `== ${escapeTypstText(page.title)} <${page.label}>`,
          `#block(sticky: true, above: 0pt, below: 14pt)[${pillsTypst}]`,
          renderBlockNodes(page.ast.children, pageContext),
          renderProbe({ kind: 'task-end', route: page.route }),
        ].join('\n')
      );
    });
  }

  return `// Auto-generated from apps/docs/content/docs/**/*.mdx — do not edit by hand.
#set document(
  title: "${escapeTypstString(bookTitle)}",
  author: "Kinloom",
)

#set page(
  paper: "us-letter",
  margin: (
    top: ${GUIDE_LAYOUT_SPEC.marginTopIn}in,
    bottom: ${GUIDE_LAYOUT_SPEC.marginBottomIn}in,
    left: ${GUIDE_LAYOUT_SPEC.marginLeftIn}in,
    right: ${GUIDE_LAYOUT_SPEC.marginRightIn}in,
  ),
  header-ascent: 30%,
  footer-descent: 30%,
  fill: white,
  header: context {
    let currentPage = counter(page).get().first()
    if currentPage <= 1 {
      return
    }
    if query(<kinloom-guide-part-opener>).any(el => el.location().page() == currentPage) {
      return
    }
    let partHeadings = query(heading.where(level: 1)).filter(h => h.location().page() <= currentPage)
    let activePart = if partHeadings.len() > 0 { partHeadings.last().body } else { [Contents] }
    set text(font: "${escapeTypstString(fonts.sans)}", size: 8.2pt, fill: rgb("#6a6459"))
    grid(
      columns: (1fr, auto),
      align: (left, right),
      activePart,
      [${escapeTypstText(shortTitle)}],
    )
    v(4pt)
    line(length: 100%, stroke: 0.45pt + rgb("#ded5c3"))
  },
  footer: context {
    if counter(page).get().first() <= 1 {
      return
    }
    set text(font: "${escapeTypstString(fonts.sans)}", size: 8.4pt, fill: rgb("#6a6459"), number-width: "tabular")
    align(center)[Page #counter(page).display("1 of 1", both: true)]
  },
)

#set text(
  font: "${escapeTypstString(fonts.sans)}",
  size: ${GUIDE_LAYOUT_SPEC.bodySizePt}pt,
  fill: rgb("#23272e"),
  lang: "en",
)

#set par(
  leading: ${GUIDE_LAYOUT_SPEC.parLeadingEm}em,
  spacing: ${GUIDE_LAYOUT_SPEC.parSpacingEm}em,
  justify: false,
)

#set enum(
  tight: ${GUIDE_LAYOUT_SPEC.enumTight},
  spacing: ${GUIDE_LAYOUT_SPEC.enumSpacingPt}pt,
  indent: 4pt,
  body-indent: 8pt,
  numbering: n => text(weight: "bold", fill: rgb("#562e07"))[#n.],
)
#set list(
  tight: ${GUIDE_LAYOUT_SPEC.listTight},
  spacing: ${GUIDE_LAYOUT_SPEC.listSpacingPt}pt,
  indent: 4pt,
  body-indent: 8pt,
  marker: text(fill: rgb("#8c6239"))[•],
)

#show heading: set block(sticky: true)

#show heading.where(level: 1): it => {
  block(sticky: true, above: 0pt, below: 4pt)[
    #set par(leading: 0.5em)
    #text(font: "${escapeTypstString(fonts.serif)}", size: 22pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
  ]
}

#show heading.where(level: 2): it => {
  block(sticky: true, above: 4pt, below: 10pt)[
    #set par(leading: 0.52em)
    #text(font: "${escapeTypstString(fonts.serif)}", size: 16.5pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
  ]
}

#show heading.where(level: 3): it => {
  block(sticky: true, above: 20pt, below: 13pt)[
    #set par(leading: 0.55em)
    #text(font: "${escapeTypstString(fonts.serif)}", size: 11.8pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
  ]
}

// --- Cover Page ---
${renderProbe({ kind: 'cover', title: bookTitle })}
#block(above: 0pt, below: 22pt)[
  #line(length: 100%, stroke: 2.5pt + rgb("#562e07"))
  #v(28pt)
  #text(font: "${escapeTypstString(fonts.sans)}", size: 9pt, weight: "bold", tracking: 0.1em, fill: rgb("#562e07"))[KINLOOM END-USER DOCUMENTATION]
  #v(10pt)
  #par(leading: 0.42em)[#text(font: "${escapeTypstString(fonts.serif)}", size: 27pt, weight: "bold", fill: rgb("#23272e"))[${escapeTypstText(bookTitle)}]]
  #v(10pt)
  #par(leading: 0.8em)[#text(size: 11.5pt, fill: rgb("#4e4a42"))[${escapeTypstText(subtitle)}]]
  #v(16pt)
  #box(fill: rgb("#faf6ee"), stroke: 0.6pt + rgb("#ded5c3"), radius: 5pt, inset: (x: 11pt, y: 7.5pt))[
    #text(size: 8.8pt, fill: rgb("#4e4a42"))[${escapeTypstText(editionLabel)} · US Letter Printable Reference]
  ]
]

#v(14pt)
${roleRoutingTable}

#v(1fr)
#line(length: 100%, stroke: 0.5pt + rgb("#ded5c3"))
#v(8pt)
#par(leading: 0.84em)[#text(size: 8.8pt, fill: rgb("#4e4a42"))[
  Online interactive guide: ${renderStyledLink(`"${ONLINE_BASE_URL}/"`, `${ONLINE_BASE_URL}/`)} \\
  Public Abraham Lincoln demo: ${renderStyledLink(`"${ONLINE_BASE_URL}/demo/"`, `${ONLINE_BASE_URL}/demo/`)}
]]

// --- Table of Contents ---
#pagebreak()
${renderProbe({ kind: 'toc-start' })}
#block(above: 4pt, below: 16pt)[
  #text(font: "${escapeTypstString(fonts.serif)}", size: 19pt, weight: "bold", fill: rgb("#23272e"))[Contents]
  #v(6pt)
  #line(length: 100%, stroke: 0.75pt + rgb("#d8cfc0"))
]

#set outline.entry(fill: box(width: 1fr, inset: (x: 6pt), repeat(gap: 3.5pt)[#text(fill: rgb("#b8ae9c"))[.]]))

#show outline.entry.where(level: 1): it => {
  block(sticky: true, above: 26pt, below: ${GUIDE_LAYOUT_SPEC.tocPartBelowPt}pt)[
    #text(font: "${escapeTypstString(fonts.serif)}", size: 11pt, weight: "bold", fill: rgb("#23272e"))[#it]
  ]
}

#show outline.entry.where(level: 2): it => {
  block(above: 0pt, below: ${GUIDE_LAYOUT_SPEC.tocTopicBelowPt}pt)[
    #text(size: 9.6pt, fill: rgb("#3b3731"))[#it]
  ]
}

#outline(title: none, depth: 2, indent: 1.25em)
${renderProbe({ kind: 'toc-end' })}

${bodySections.join('\n\n')}

#context {
  let probes = query(<kinloom-guide-probe>).map(el => (
    val: el.value,
    physPage: el.location().page(),
    xPt: el.location().position().x.pt(),
    yPt: el.location().position().y.pt(),
  ))
  [#metadata(probes) <kinloom-guide-layout-report>]
}
`;
}

function assertNoPrivateLeaks(sourceText, label) {
  const gmailRe = new RegExp(`[a-z0-9._%+-]+@${['gmail', 'com'].join('\\.')}`, 'i');
  const exportRe = new RegExp(['ancestry', 'export'].join('-'), 'i');
  for (const pat of [gmailRe, exportRe]) {
    if (pat.test(sourceText)) {
      throw new Error(`Private leak pattern ${pat} found in generated Typst source for ${label}.`);
    }
  }
}

function spawnTypstCompileAsync(typstBin, docsDir, pdfPath, typstSource) {
  return new Promise((resolve, reject) => {
    const child = spawn(typstBin, ['compile', '--root', docsDir, '-', pdfPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(typstSource, 'utf8');
  });
}

export function prepareGuideCompileJobs({
  docsDir = DOCS_DIR,
  outDir = PUBLIC_DIR,
  typstBin = 'typst',
  emitTypstDir = null,
} = {}) {
  const contentDir = path.join(docsDir, 'content', 'docs');
  const publicDir = path.join(docsDir, 'public');
  const pages = loadOrderedGuidePages(contentDir);
  if (pages.length === 0) {
    throw new Error(`No MDX guide pages found in ${contentDir}`);
  }

  const fonts = resolveGuideFonts(typstBin);
  const familyPages = pages.filter((p) => p.part >= 1 && p.part <= 4);
  const adminPages = pages.filter((p) => p.part === 5);

  fs.mkdirSync(outDir, { recursive: true });
  if (emitTypstDir) {
    fs.mkdirSync(emitTypstDir, { recursive: true });
  }

  const rawJobs = [
    {
      filename: 'kinloom-family-guide.pdf',
      bookTitle: 'Kinloom Family Member Guide',
      shortTitle: 'Kinloom Family Member Guide',
      subtitle:
        'Clear, step-by-step instructions for reading, exploring, and contributing to your family archive.',
      editionLabel: 'Parts 1–4 · Family Members & Editors',
      pages: familyPages,
      isAdminSupplement: false,
    },
    {
      filename: 'kinloom-admin-guide.pdf',
      bookTitle: 'Kinloom Site Administrator Supplement',
      shortTitle: 'Kinloom Site Administrator Supplement',
      subtitle: 'Managing family members, invite links, archive updates, optional features, and diagnostics.',
      editionLabel: 'Part 5 · Site Administrators',
      pages: adminPages,
      isAdminSupplement: true,
    },
  ];

  return rawJobs.map((job) => {
    if (job.pages.length === 0) {
      throw new Error(`No pages matched ${job.filename}`);
    }
    const typstSource = generateGuideTypstSource({
      ...job,
      fonts,
      publicDir,
    });
    assertNoPrivateLeaks(typstSource, job.filename);

    let typstPath = null;
    if (emitTypstDir) {
      typstPath = path.join(emitTypstDir, job.filename.replace(/\.pdf$/i, '.typ'));
      fs.writeFileSync(typstPath, typstSource, 'utf8');
    }

    return {
      filename: job.filename,
      pdfPath: path.join(outDir, job.filename),
      typstPath,
      typstSource,
      pageCount: job.pages.length,
      fonts,
    };
  });
}

function finalizeCompiledPdfJob(job, compile) {
  const stderr = (compile.stderr ?? '').trim();
  if (compile.status !== 0) {
    throw new Error(`Typst compile failed for ${job.filename}:\n${stderr || compile.stdout}`);
  }
  if (/warning:/i.test(stderr)) {
    throw new Error(`Typst emitted warnings for ${job.filename}:\n${stderr}`);
  }
  const stat = fs.statSync(job.pdfPath);
  if (stat.size < 2048) {
    throw new Error(`Compiled PDF ${job.filename} is unexpectedly small (${stat.size} bytes).`);
  }

  return {
    filename: job.filename,
    pdfPath: job.pdfPath,
    typstPath: job.typstPath,
    typstSource: job.typstSource,
    bytes: stat.size,
    pageCount: job.pageCount,
    fonts: job.fonts,
  };
}

export function compileGuidePdfs({
  docsDir = DOCS_DIR,
  outDir = PUBLIC_DIR,
  typstBin = 'typst',
  emitTypstDir = null,
} = {}) {
  const prepared = prepareGuideCompileJobs({ docsDir, outDir, typstBin, emitTypstDir });
  return prepared.map((job) => {
    const compile = spawnSync(typstBin, ['compile', '--root', docsDir, '-', job.pdfPath], {
      input: job.typstSource,
      encoding: 'utf8',
    });
    return finalizeCompiledPdfJob(job, compile);
  });
}

export async function compileGuidePdfsAsync({
  docsDir = DOCS_DIR,
  outDir = PUBLIC_DIR,
  typstBin = 'typst',
  emitTypstDir = null,
} = {}) {
  const prepared = prepareGuideCompileJobs({ docsDir, outDir, typstBin, emitTypstDir });
  return Promise.all(
    prepared.map(async (job) => {
      const compile = await spawnTypstCompileAsync(typstBin, docsDir, job.pdfPath, job.typstSource);
      return finalizeCompiledPdfJob(job, compile);
    })
  );
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--docs-dir' && argv[i + 1]) {
      args.docsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--out-dir' && argv[i + 1]) {
      args.outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--emit-typst-dir' && argv[i + 1]) {
      args.emitTypstDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--typst-bin' && argv[i + 1]) {
      args.typstBin = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  compileGuidePdfsAsync(cli)
    .then((results) => {
      for (const r of results) {
        console.log(
          `Compiled ${r.filename}: ${(r.bytes / 1024).toFixed(1)} KiB (${r.pageCount} guide page(s), fonts: ${r.fonts.serif} / ${r.fonts.sans})`
        );
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
