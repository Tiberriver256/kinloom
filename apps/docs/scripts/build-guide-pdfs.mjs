#!/usr/bin/env node
/**
 * Single-source MDX -> Dual Typst PDF compiler for the Kinloom End-User Documentation Guide.
 * Parses constrained MDX pages under `apps/docs/content/docs/**\/*.mdx` via remark + remark-mdx +
 * remark-gfm + gray-matter and compiles two publication-grade US Letter PDFs via Typst:
 *   1. `apps/docs/public/kinloom-family-guide.pdf` (Parts 1-4)
 *   2. `apps/docs/public/kinloom-admin-guide.pdf` (Part 5 - Site Administrator Supplement)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(THIS_DIR, '..');
const CONTENT_DIR = path.join(DOCS_DIR, 'content', 'docs');
const PUBLIC_DIR = path.join(DOCS_DIR, 'public');
const ONLINE_BASE_URL = 'https://tiberriver256.github.io/kinloom';

const PART_TITLES = {
  1: 'Part 1: Getting started',
  2: 'Part 2: Exploring your family history',
  3: 'Part 3: Discussing, researching, and editing together',
  4: 'Part 4: Optional archive features',
  5: 'Part 5: Managing your archive',
};

const mdxProcessor = remark().use(remarkGfm).use(remarkMdx);

export function escapeTypstText(raw) {
  return String(raw)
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
    .replaceAll(';', '\\;');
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

function resolveGuideFonts(typstBin = 'typst') {
  const probe = spawnSync(typstBin, ['fonts'], { encoding: 'utf8' });
  const installed = new Set(
    (probe.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  );
  const pick = (candidates, fallback) => candidates.find((c) => installed.has(c)) ?? fallback;
  return {
    serif: pick(['Caladea', 'DejaVu Serif', 'Liberation Serif'], 'Caladea'),
    sans: pick(['DejaVu Sans', 'Liberation Sans', 'Noto Sans', 'Caladea'], 'Caladea'),
    mono: pick(['DejaVu Sans Mono', 'Liberation Mono'], 'DejaVu Sans Mono'),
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
    // Include any remaining mdx files deterministically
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
      return `#box(fill: rgb("#efe8d8"), inset: (x: 2.5pt, y: 1.5pt), outset: (y: 0.8pt), baseline: 1.5pt, radius: 2.5pt)[#text(font: "${escapeTypstString(context.fonts.mono)}", size: 8.6pt, fill: rgb("#23272e"))[${escapeTypstText(node.value ?? '')}]]`;
    case 'break':
      return ' \\\n';
    case 'link': {
      const label = renderInlineNodes(node.children, context);
      const href = String(node.url ?? '').trim();
      if (/^https?:\/\//i.test(href)) {
        return `#link("${escapeTypstString(href)}")[#text(fill: rgb("#562e07"))[#underline[${label}]]]`;
      }
      const cleanPath = href.split('#')[0].split('?')[0].replace(/\/+$/, '') || '/';
      if (context.localRouteToLabel.has(cleanPath)) {
        const targetLabel = context.localRouteToLabel.get(cleanPath);
        return `#link(<${targetLabel}>)[#text(fill: rgb("#562e07"))[#underline[${label}]]]`;
      }
      const externalUrl = href.startsWith('/') ? `${ONLINE_BASE_URL}${href}` : `${ONLINE_BASE_URL}/${href}`;
      return `#link("${escapeTypstString(externalUrl)}")[#text(fill: rgb("#562e07"))[#underline[${label}]]]`;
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

function renderFigureBlock(imageNode, context) {
  const rawSrc = String(imageNode.url ?? '').trim();
  const filename = path.basename(rawSrc);
  const publicImgPath = path.join(context.publicDir, 'images', filename);
  if (!fs.existsSync(publicImgPath)) {
    throw new Error(`Typst PDF build: referenced image '${rawSrc}' not found at ${publicImgPath}`);
  }
  // Typst paths are resolved relative to `--root` (`apps/docs`).
  const typstImgPath = `/public/images/${filename}`;
  const alt = escapeTypstText(String(imageNode.alt ?? '').trim());
  const imgHeight = context.compactFigure ? '1.85in' : '2.65in';

  return [
    '#block(breakable: false, above: 6pt, below: 8pt)[',
    '  #align(center)[',
    '    #box(',
    '      fill: rgb("#fcf9f2"),',
    '      stroke: 0.75pt + rgb("#d8cfc0"),',
    '      radius: 6pt,',
    '      inset: 4.5pt,',
    '    )[',
    `      #image("${escapeTypstString(typstImgPath)}", height: ${imgHeight})`,
    '    ]',
    '  ]',
    alt
      ? `  #v(3pt)\n  #align(center)[#text(size: 8.2pt, fill: rgb("#4e4a42"), style: "italic")[${alt}]]`
      : '',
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
        ? '(2.1in, 1fr)'
        : '(1.65in, 1fr)'
      : colCount === 3 && context.compactFigure
        ? '(1fr, 1.15fr, 1.25in)'
        : `(${Array.from({ length: colCount }, () => '1fr').join(', ')})`;
  const rowInsetY = context.compactFigure ? '4pt' : '6pt';

  const lines = [
    '#block(breakable: false, spacing: 8pt)[',
    `  #table(`,
    `    columns: ${colSpec},`,
    `    inset: (x: 8pt, y: ${rowInsetY}),`,
    `    stroke: 0.5pt + rgb("#ded5c3"),`,
    `    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },`,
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

function renderBlockNodes(nodes, context, options = {}) {
  const blocks = [];
  let sawLead = Boolean(options.skipLeadStyle);

  for (const node of nodes ?? []) {
    if (node.type === 'heading') {
      if (node.depth === 1) {
        // Page H1 is rendered by the structured task page header.
        continue;
      }
      const headingText = renderInlineNodes(node.children, context);
      if (node.depth === 2) {
        blocks.push(`#heading(level: 3, outlined: false)[${headingText}]`);
      } else {
        blocks.push(
          `#block(sticky: true, above: 9pt, below: 4pt)[#text(weight: "semibold", size: 10.2pt)[${headingText}]]`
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
        blocks.push(`#block(above: 3pt, below: 7pt)[#text(size: 10.2pt, fill: rgb("#4e4a42"))[${content}]]`);
      } else {
        blocks.push(`#par[${content}]`);
      }
      continue;
    }

    if (node.type === 'list') {
      const marker = node.ordered ? '+' : '-';
      const items = (node.children ?? []).map((item) => {
        const parts = (item.children ?? []).map((child) =>
          child.type === 'paragraph'
            ? renderInlineNodes(child.children, context)
            : renderBlockNodes([child], context, { skipLeadStyle: true })
        );
        return `${marker} ${parts.join('\n  ')}`;
      });
      blocks.push(`#block(above: 4pt, below: 7pt)[\n${items.join('\n')}\n]`);
      continue;
    }

    if (node.type === 'table') {
      blocks.push(renderTableBlock(node, context));
      continue;
    }

    if (node.type === 'mdxJsxFlowElement') {
      if (node.name === 'OptionalFeature') {
        const label =
          getJsxAttr(node, 'label') ??
          'Optional archive feature — shown when enabled by your archive administrator.';
        blocks.push(
          [
            '#block(breakable: false, above: 4pt, below: 10pt)[',
            '  #box(width: 100%, fill: rgb("#fcf9f2"), stroke: 0.6pt + rgb("#d8cfc0"), radius: 4pt, inset: (x: 9pt, y: 6pt))[',
            `    #text(size: 9pt, fill: rgb("#4e4a42"))[${escapeTypstText(label)}]`,
            '  ]',
            ']',
          ].join('\n')
        );
        continue;
      }

      if (node.name === 'Callout') {
        const type = getJsxAttr(node, 'type') === 'tip' ? 'tip' : 'note';
        const title = getJsxAttr(node, 'title') ?? (type === 'tip' ? 'TIP' : 'NOTE');
        const accentHex = type === 'tip' ? '#244a3c' : '#562e07';
        const inner = renderBlockNodes(node.children, context, { skipLeadStyle: true });
        blocks.push(
          [
            '#block(breakable: false, above: 5pt, below: 6pt)[',
            `  #box(width: 100%, fill: rgb("#faf6ee"), stroke: (left: 2.5pt + rgb("${accentHex}"), rest: 0.5pt + rgb("#ded5c3")), radius: 4pt, inset: (x: 9pt, y: 6pt))[`,
            `    #text(size: 7.8pt, weight: "bold", tracking: 0.04em, fill: rgb("${accentHex}"))[${escapeTypstText(title.toUpperCase())}]`,
            '    #v(2pt)',
            `    #text(size: 9.1pt, fill: rgb("#3b3731"))[${inner}]`,
            '  ]',
            ']',
          ].join('\n')
        );
      }
    }
  }

  return blocks.join('\n\n');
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
          '", size: 12pt, weight: "bold", fill: rgb("#23272e"))[Who this supplement is for]',
        '  #v(5pt)',
        '  #table(',
        '    columns: (1.55in, 1fr),',
        '    inset: (x: 8pt, y: 6pt),',
        '    stroke: 0.5pt + rgb("#ded5c3"),',
        '    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },',
        '    table.header([#strong[Section]], [#strong[What you manage]]),',
        '    [#strong[People & Access]], [Enroll family members, adjust Viewer/Editor/Admin roles, and manage invite links and Access Tokens.],',
        '    [#strong[Updates & Backups]], [Check for archive updates, schedule automatic backups, and restore saved checkpoints.],',
        '    [#strong[Plugins & Publishing]], [Enable optional features, compile Family Books, send Weekly Family Updates, and manage support links.],',
        '    [#strong[Diagnostics & Docs]], [Check core archive health, copy redacted diagnostics, and read built-in release notes.],',
        '  )',
        ']',
      ].join('\n')
    : [
        '#block(breakable: false)[',
        '  #text(font: "' +
          escapeTypstString(fonts.serif) +
          '", size: 12pt, weight: "bold", fill: rgb("#23272e"))[Where to start based on your role]',
        '  #v(5pt)',
        '  #table(',
        '    columns: (1.35in, 1fr),',
        '    inset: (x: 8pt, y: 6pt),',
        '    stroke: 0.5pt + rgb("#ded5c3"),',
        '    fill: (_, y) => if y == 0 { rgb("#efe8d8") } else if calc.odd(y) { rgb("#fcf9f2") } else { white },',
        '    table.header([#strong[Your role]], [#strong[Start with]]),',
        '    [#strong[Guest]], [Part 1 (Getting started) and Part 2 (Exploring your family history).],',
        '    [#strong[Viewer]], [Parts 1, 2, and 4, plus commenting and research requests in Part 3.],',
        '    [#strong[Editor]], [Parts 1–4, especially adding records, dates, photos, and reviewing changes in Part 3.],',
        '    [#strong[Administrator]], [Use this guide alongside the companion Site Administrator Supplement (Part 5).],',
        '  )',
        ']',
      ].join('\n');

  const bodySections = [];

  for (const partNum of orderedParts) {
    const partTitle = PART_TITLES[partNum] ?? `Part ${partNum}`;
    const partPages = partsMap.get(partNum);

    bodySections.push(`#pagebreak(weak: true)`);
    bodySections.push(`= ${escapeTypstText(partTitle)}`);
    bodySections.push(`#v(4pt)`);

    partPages.forEach((page, pageIdx) => {
      if (pageIdx > 0) {
        bodySections.push(`#pagebreak(weak: true)`);
      }

      const pills = [`For: ${page.audience}`];
      if (page.optionalFeature) {
        pills.push('Optional archive feature');
      }
      const pillsTypst = pills
        .map(
          (pill) =>
            `#box(fill: rgb("#efe8d8"), stroke: 0.5pt + rgb("#d8cfc0"), radius: 9pt, inset: (x: 7pt, y: 2.5pt))[#text(size: 8.2pt, weight: "medium", fill: rgb("#3b3731"))[${escapeTypstText(pill)}]]`
        )
        .join(' #h(5pt) ');

      const hasTable = (page.ast.children ?? []).some((n) => n.type === 'table');
      const pageContext = { ...context, compactFigure: Boolean(page.screenshot && hasTable) };
      bodySections.push(`== ${escapeTypstText(page.title)} <${page.label}>`);
      bodySections.push(`#block(sticky: true, above: 2pt, below: 6pt)[${pillsTypst}]`);
      bodySections.push(renderBlockNodes(page.ast.children, pageContext));
    });
  }

  return `// Auto-generated from apps/docs/content/docs/**/*.mdx — do not edit by hand.
#set document(
  title: "${escapeTypstString(bookTitle)}",
  author: "Kinloom",
)

#set page(
  paper: "us-letter",
  margin: (top: 0.9in, bottom: 0.85in, left: 0.85in, right: 0.85in),
  fill: white,
  header: context {
    let currentPage = counter(page).get().first()
    if currentPage <= 1 {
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
    v(3pt)
    line(length: 100%, stroke: 0.45pt + rgb("#ded5c3"))
  },
  footer: context {
    if counter(page).get().first() <= 1 {
      return
    }
    set text(font: "${escapeTypstString(fonts.sans)}", size: 8.4pt, fill: rgb("#6a6459"))
    align(center)[Page #counter(page).display("1 of 1", both: true)]
  },
)

#set text(
  font: "${escapeTypstString(fonts.sans)}",
  size: 9.8pt,
  fill: rgb("#23272e"),
  lang: "en",
)

#set par(
  leading: 0.68em,
  spacing: 0.9em,
  justify: false,
)

#set enum(spacing: 5.5pt, indent: 4pt, body-indent: 6pt)
#set list(spacing: 4pt, indent: 4pt, body-indent: 6pt)

#show heading: set block(sticky: true)

#show heading.where(level: 1): it => {
  block(sticky: true, above: 0pt, below: 6pt)[
    #text(font: "${escapeTypstString(fonts.sans)}", size: 7.8pt, weight: "bold", tracking: 0.06em, fill: rgb("#562e07"))[SECTION]
    #v(1.5pt)
    #text(font: "${escapeTypstString(fonts.serif)}", size: 15.5pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
    #v(3pt)
    #line(length: 100%, stroke: 0.8pt + rgb("#d8cfc0"))
  ]
}

#show heading.where(level: 2): it => {
  block(sticky: true, above: 8pt, below: 4pt)[
    #text(font: "${escapeTypstString(fonts.serif)}", size: 14.5pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
  ]
}

#show heading.where(level: 3): it => {
  block(sticky: true, above: 9pt, below: 4.5pt)[
    #line(length: 100%, stroke: 0.45pt + rgb("#eae1ce"))
    #v(4pt)
    #text(font: "${escapeTypstString(fonts.serif)}", size: 11.2pt, weight: "bold", fill: rgb("#23272e"))[#it.body]
  ]
}

// --- Cover Page ---
#block(above: 0pt, below: 18pt)[
  #line(length: 100%, stroke: 2.5pt + rgb("#562e07"))
  #v(24pt)
  #text(font: "${escapeTypstString(fonts.sans)}", size: 9pt, weight: "bold", tracking: 0.08em, fill: rgb("#562e07"))[KINLOOM END-USER DOCUMENTATION]
  #v(8pt)
  #text(font: "${escapeTypstString(fonts.serif)}", size: 26pt, weight: "bold", fill: rgb("#23272e"))[${escapeTypstText(bookTitle)}]
  #v(8pt)
  #text(size: 11.5pt, fill: rgb("#4e4a42"))[${escapeTypstText(subtitle)}]
  #v(14pt)
  #box(fill: rgb("#faf6ee"), stroke: 0.6pt + rgb("#ded5c3"), radius: 5pt, inset: (x: 10pt, y: 7pt))[
    #text(size: 8.8pt, fill: rgb("#4e4a42"))[${escapeTypstText(editionLabel)} · US Letter Printable Reference]
  ]
]

#v(12pt)
${roleRoutingTable}

#v(1fr)
#line(length: 100%, stroke: 0.5pt + rgb("#ded5c3"))
#v(6pt)
#text(size: 8.6pt, fill: rgb("#4e4a42"))[
  Online interactive guide: #link("${ONLINE_BASE_URL}/")[#text(fill: rgb("#562e07"))[#underline[${ONLINE_BASE_URL}/]]] \\
  Public Abraham Lincoln demo: #link("${ONLINE_BASE_URL}/demo/")[#text(fill: rgb("#562e07"))[#underline[${ONLINE_BASE_URL}/demo/]]]
]

// --- Table of Contents ---
#pagebreak()
#block(above: 0pt, below: 12pt)[
  #text(font: "${escapeTypstString(fonts.serif)}", size: 18pt, weight: "bold", fill: rgb("#23272e"))[Contents]
  #v(4pt)
  #line(length: 100%, stroke: 0.75pt + rgb("#d8cfc0"))
]

#show outline.entry.where(level: 1): it => {
  v(9pt, weak: true)
  strong(text(font: "${escapeTypstString(fonts.serif)}", size: 10.6pt, fill: rgb("#23272e"), it))
}

#show outline.entry.where(level: 2): it => {
  v(2pt, weak: true)
  text(size: 9.6pt, fill: rgb("#3b3731"), it)
}

#outline(title: none, depth: 2, indent: 1.1em)

${bodySections.join('\n\n')}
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

export function compileGuidePdfs({ docsDir = DOCS_DIR, outDir = PUBLIC_DIR, typstBin = 'typst' } = {}) {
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

  const jobs = [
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

  const results = [];

  for (const job of jobs) {
    if (job.pages.length === 0) {
      throw new Error(`No pages matched ${job.filename}`);
    }
    const typstSource = generateGuideTypstSource({
      ...job,
      fonts,
      publicDir,
    });
    assertNoPrivateLeaks(typstSource, job.filename);

    const pdfPath = path.join(outDir, job.filename);
    const compile = spawnSync(typstBin, ['compile', '--root', docsDir, '-', pdfPath], {
      input: typstSource,
      encoding: 'utf8',
    });

    const stderr = (compile.stderr ?? '').trim();
    if (compile.status !== 0) {
      throw new Error(`Typst compile failed for ${job.filename}:\n${stderr || compile.stdout}`);
    }
    if (/warning:/i.test(stderr)) {
      throw new Error(`Typst emitted warnings for ${job.filename}:\n${stderr}`);
    }
    const stat = fs.statSync(pdfPath);
    if (stat.size < 2048) {
      throw new Error(`Compiled PDF ${job.filename} is unexpectedly small (${stat.size} bytes).`);
    }

    results.push({
      filename: job.filename,
      pdfPath,
      bytes: stat.size,
      pageCount: job.pages.length,
      fonts,
    });
  }

  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const results = compileGuidePdfs();
  for (const r of results) {
    console.log(
      `Compiled ${r.filename}: ${(r.bytes / 1024).toFixed(1)} KiB (${r.pageCount} guide page(s), fonts: ${r.fonts.serif} / ${r.fonts.sans})`
    );
  }
}
