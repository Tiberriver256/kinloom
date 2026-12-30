#!/usr/bin/env node
/**
 * Documentation integrity gate for Kinloom:
 * 1. Verifies relative Markdown links and #heading-anchor targets across README.md, CONTRIBUTING.md, ROADMAP.md, AGENTS.md, SUPPORT.md, SECURITY.md, DESIGN.md, brand/BRAND.md, benchmarks/README.md, docs/**\/*.md, and templates/starter/**\/*.md.
 * 2. Enforces synthetic email domains across docs/**\/*.md.
 * 3. Verifies workspace, `npm run check` gate, Vitest project, `@kinloom/core` export, Plugin SDK subpath, architecture rule, and plugin registry parity across core docs.
 * 4. Verifies that every active top-level docs/*.md guide is linked from docs/README.md (excluding docs/plans/).
 * 5. Checks docs/guide/*.md companion guides for stale UI labels and inverted blank-date privacy claims.
 * 6. Checks docs/admin/*.md runbooks for valid live `kinloom sync` changeset flags, `kinloom verify` invariant/strict-flag parity, and core D1 migration count/filename parity.
 * 7. With --typecheck-snippets, extracts `ts kinloom-check` / `tsx kinloom-check` fenced code blocks
 *    from docs/**\/*.md (excluding docs/plans/) and verifies them with `tsc --noEmit` against workspace builds.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED_DOC_EMAIL_DOMAINS = new Set([
  'archive.example',
  'archive.example.test',
  'example.com',
  'example.org',
  'users.noreply.github.com',
]);

const EXTERNAL_SCHEME_RE = /^(?:https?|mailto|tel|data|javascript):/i;
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;

function normalizePosix(relPath) {
  return relPath.replaceAll(path.sep, '/');
}

function walkMarkdownFiles(rootDir, relDir, out = []) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) {
    return out;
  }
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const nextRel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(rootDir, nextRel, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(normalizePosix(nextRel));
    }
  }
  return out;
}

export function collectCheckedDocFiles(rootDir = DEFAULT_ROOT) {
  const files = [];
  for (const topFile of [
    'README.md',
    'CONTRIBUTING.md',
    'ROADMAP.md',
    'AGENTS.md',
    'SUPPORT.md',
    'SECURITY.md',
    'DESIGN.md',
    'brand/BRAND.md',
    'benchmarks/README.md',
  ]) {
    if (fs.existsSync(path.join(rootDir, topFile))) {
      files.push(topFile);
    }
  }
  files.push(...walkMarkdownFiles(rootDir, 'docs').toSorted());
  files.push(...walkMarkdownFiles(rootDir, 'templates/starter').toSorted());
  return files;
}

export function parseFenceOpen(line) {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  const marker = match[1];
  const info = match[2].trim();
  if (marker[0] === '`' && info.includes('`')) {
    return null;
  }
  return { char: marker[0], length: marker.length, info };
}

export function isFenceClose(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence.char) {
      return false;
    }
  }
  return true;
}

/**
 * Replaces inline backtick code spans with spaces so example Markdown links inside inline code
 * are ignored without shifting line numbers.
 */
function maskInlineCode(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < n && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closeIdx = line.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        out += ' '.repeat(closeIdx + tickLen - i);
        i = closeIdx + tickLen;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function stripInlineHtmlTags(input) {
  let out = input;
  for (;;) {
    const openIdx = out.indexOf('<');
    if (openIdx === -1) {
      return out;
    }
    const closeIdx = out.indexOf('>', openIdx + 1);
    if (closeIdx === -1) {
      return out;
    }
    const innerOpen = out.lastIndexOf('<', closeIdx - 1);
    out = out.slice(0, innerOpen) + out.slice(closeIdx + 1);
  }
}

/**
 * GitHub-compatible heading slug generator.
 */
export function slugifyHeading(rawHeading) {
  const text = stripInlineHtmlTags(
    rawHeading
      .trim()
      .replace(/\s+#+\s*$/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
  )
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .trim()
    .toLowerCase();

  let slug = '';
  for (const ch of text) {
    if (ch === ' ') {
      slug += '-';
    } else if (/[\p{L}\p{M}\p{N}_-]/u.test(ch)) {
      slug += ch;
    }
  }
  return slug;
}

export function extractHeadingSlugs(markdownText) {
  const slugs = new Set();
  const seenCounts = new Map();
  let activeFence = null;

  for (const line of markdownText.split(/\r?\n/)) {
    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      continue;
    }

    const headingMatch = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(line);
    if (!headingMatch) {
      continue;
    }
    const base = slugifyHeading(headingMatch[1]);
    if (!base) {
      continue;
    }
    const prevCount = seenCounts.get(base) ?? 0;
    const finalSlug = prevCount === 0 ? base : `${base}-${prevCount}`;
    seenCounts.set(base, prevCount + 1);
    slugs.add(finalSlug);
  }

  return slugs;
}

function parseLinkTarget(rawDestination) {
  const trimmed = rawDestination.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('<')) {
    const closeAngle = trimmed.indexOf('>');
    if (closeAngle !== -1) {
      return trimmed.slice(1, closeAngle).trim();
    }
  }
  const wsIdx = trimmed.search(/\s/);
  return wsIdx === -1 ? trimmed : trimmed.slice(0, wsIdx);
}

/**
 * Extracts inline and reference-definition Markdown links outside fenced and inline code.
 */
export function extractMarkdownLinks(markdownText) {
  const links = [];
  let activeFence = null;
  const lines = markdownText.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;
    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      continue;
    }

    const masked = maskInlineCode(line);

    const refDefMatch = /^\s{0,3}\[[^\]]+\]:\s*(\S+)/.exec(masked);
    if (refDefMatch) {
      const target = parseLinkTarget(refDefMatch[1]);
      if (target) {
        links.push({ line: lineNo, target });
      }
      continue;
    }

    // Scan `[label](destination)` including balanced parentheses in destinations.
    let i = 0;
    while (i < masked.length) {
      const openBracket = masked.indexOf('[', i);
      if (openBracket === -1) {
        break;
      }
      const closeBracket = masked.indexOf(']', openBracket + 1);
      if (closeBracket === -1 || masked[closeBracket + 1] !== '(') {
        i = openBracket + 1;
        continue;
      }
      let depth = 1;
      let cursor = closeBracket + 2;
      while (cursor < masked.length && depth > 0) {
        if (masked[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (masked[cursor] === '(') {
          depth += 1;
        } else if (masked[cursor] === ')') {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth === 0) {
        const rawDest = masked.slice(closeBracket + 2, cursor - 1);
        const target = parseLinkTarget(rawDest);
        if (target) {
          links.push({ line: lineNo, target });
        }
        i = cursor;
      } else {
        i = closeBracket + 2;
      }
    }
  }

  return links;
}

function safeDecodeUri(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function checkMarkdownLinks(rootDir = DEFAULT_ROOT, relFiles = collectCheckedDocFiles(rootDir)) {
  const violations = [];
  const headingCache = new Map();

  function getHeadings(absPath) {
    if (!headingCache.has(absPath)) {
      const content = fs.readFileSync(absPath, 'utf8');
      headingCache.set(absPath, extractHeadingSlugs(content));
    }
    return headingCache.get(absPath);
  }

  for (const relFile of relFiles) {
    const absFile = path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      violations.push({
        rule: 'missing-doc-file',
        file: relFile,
        line: 1,
        message: `Document '${relFile}' does not exist.`,
      });
      continue;
    }

    const content = fs.readFileSync(absFile, 'utf8');
    const links = extractMarkdownLinks(content);

    for (const link of links) {
      const target = link.target;
      if (EXTERNAL_SCHEME_RE.test(target) || target.startsWith('//')) {
        continue;
      }

      const hashIdx = target.indexOf('#');
      const rawPath = hashIdx === -1 ? target : target.slice(0, hashIdx);
      const rawAnchor = hashIdx === -1 ? '' : target.slice(hashIdx + 1);
      const decodedPath = safeDecodeUri(rawPath.split('?')[0]);
      const decodedAnchor = safeDecodeUri(rawAnchor).trim().toLowerCase();

      const resolvedTarget =
        decodedPath.length === 0
          ? absFile
          : decodedPath.startsWith('/')
            ? path.join(rootDir, decodedPath.slice(1))
            : path.resolve(path.dirname(absFile), decodedPath);

      if (!fs.existsSync(resolvedTarget)) {
        violations.push({
          rule: 'broken-relative-link',
          file: relFile,
          line: link.line,
          message: `Broken link target '${target}' (resolved '${normalizePosix(path.relative(rootDir, resolvedTarget))}').`,
        });
        continue;
      }

      if (
        decodedAnchor.length > 0 &&
        fs.statSync(resolvedTarget).isFile() &&
        resolvedTarget.endsWith('.md')
      ) {
        const slugs = getHeadings(resolvedTarget);
        if (!slugs.has(decodedAnchor)) {
          violations.push({
            rule: 'broken-heading-anchor',
            file: relFile,
            line: link.line,
            message: `Missing heading anchor '#${decodedAnchor}' in '${normalizePosix(path.relative(rootDir, resolvedTarget))}'.`,
          });
        }
      }
    }
  }

  return violations;
}

export function checkSyntheticEmailDomains(rootDir = DEFAULT_ROOT, relFiles) {
  const targetFiles = relFiles ?? walkMarkdownFiles(rootDir, 'docs').toSorted();
  const violations = [];

  for (const relFile of targetFiles) {
    const absFile = path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      continue;
    }
    const lines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      EMAIL_RE.lastIndex = 0;
      let match;
      while ((match = EMAIL_RE.exec(line)) !== null) {
        const fullEmail = match[0];
        const domain = match[2].toLowerCase();
        if (!ALLOWED_DOC_EMAIL_DOMAINS.has(domain)) {
          violations.push({
            rule: 'non-synthetic-email-domain',
            file: relFile,
            line: idx + 1,
            message: `Email '${fullEmail}' uses disallowed domain '${domain}'. Use one of: ${[...ALLOWED_DOC_EMAIL_DOMAINS].join(', ')}.`,
          });
        }
      }
    }
  }

  return violations;
}

export function extractTypecheckSnippets(markdownText, relFile) {
  const snippets = [];
  const lines = markdownText.split(/\r?\n/);
  let activeFence = null;
  let snippetMeta = null;
  let buffer = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;

    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        if (snippetMeta) {
          snippets.push({
            file: relFile,
            startLine: snippetMeta.startLine,
            lang: snippetMeta.lang,
            code: buffer.join('\n'),
          });
        }
        activeFence = null;
        snippetMeta = null;
        buffer = [];
      } else if (snippetMeta) {
        buffer.push(line);
      }
      continue;
    }

    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      const infoMatch = /^(tsx?)\s+.*\bkinloom-check\b/i.exec(open.info);
      if (infoMatch) {
        snippetMeta = {
          lang: infoMatch[1].toLowerCase(),
          startLine: lineNo + 1,
        };
        buffer = [];
      }
    }
  }

  return snippets;
}

export function typecheckDocSnippets(rootDir = DEFAULT_ROOT, relFiles) {
  const targetFiles =
    relFiles ??
    walkMarkdownFiles(rootDir, 'docs')
      .filter((relFile) => !relFile.startsWith('docs/plans/'))
      .toSorted();
  const snippets = [];

  for (const relFile of targetFiles) {
    const absFile = path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      continue;
    }
    const content = fs.readFileSync(absFile, 'utf8');
    snippets.push(...extractTypecheckSnippets(content, relFile));
  }

  if (snippets.length === 0) {
    return {
      snippetCount: 0,
      violations: [
        {
          rule: 'no-typecheck-snippets',
          file: targetFiles[0] ?? 'docs',
          line: 1,
          message: 'Expected at least one `ts kinloom-check` or `tsx kinloom-check` code block.',
        },
      ],
    };
  }

  const tscBin = path.join(rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (!fs.existsSync(tscBin)) {
    return {
      snippetCount: snippets.length,
      violations: [
        {
          rule: 'missing-tsc-binary',
          file: 'package.json',
          line: 1,
          message: `TypeScript compiler binary not found at '${tscBin}'. Run 'npm ci' first.`,
        },
      ],
    };
  }

  const cacheParent = path.join(rootDir, 'node_modules', '.cache');
  fs.mkdirSync(cacheParent, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(cacheParent, 'kinloom-check-docs-'));

  try {
    const snippetByFileName = new Map();
    for (let idx = 0; idx < snippets.length; idx += 1) {
      const snippet = snippets[idx];
      const ext = snippet.lang === 'tsx' ? 'tsx' : 'ts';
      const fileName = `snippet-${String(idx + 1).padStart(3, '0')}.${ext}`;
      snippetByFileName.set(fileName, snippet);
      fs.writeFileSync(path.join(tempDir, fileName), `${snippet.code}\n`, 'utf8');
    }

    const tsconfigPath = path.join(tempDir, 'tsconfig.json');
    fs.writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2023',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            esModuleInterop: true,
            types: ['node'],
          },
          include: ['./**/*.ts', './**/*.tsx'],
        },
        null,
        2
      ),
      'utf8'
    );

    const run = spawnSync(tscBin, ['--noEmit', '--pretty', 'false', '-p', tsconfigPath], {
      cwd: rootDir,
      encoding: 'utf8',
    });

    if (run.status === 0) {
      return { snippetCount: snippets.length, violations: [] };
    }

    const combined = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim();
    const violations = [];
    const diagRe = /^(.*snippet-\d+\.tsx?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.*)$/;

    for (const rawLine of combined.split(/\r?\n/)) {
      const match = diagRe.exec(rawLine.trim());
      if (match) {
        const baseName = path.basename(match[1]);
        const snippetLine = Number.parseInt(match[2], 10);
        const tsCode = match[4];
        const tsMsg = match[5];
        const snippet = snippetByFileName.get(baseName);
        violations.push({
          rule: 'snippet-typecheck',
          file: snippet ? snippet.file : baseName,
          line: snippet ? snippet.startLine + snippetLine - 1 : snippetLine,
          message: `${tsCode}: ${tsMsg}`,
        });
      }
    }

    if (violations.length === 0) {
      violations.push({
        rule: 'snippet-typecheck',
        file: snippets[0].file,
        line: snippets[0].startLine,
        message: combined || `tsc exited with status ${String(run.status)}.`,
      });
    }

    return { snippetCount: snippets.length, violations };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export const WORKSPACE_INVENTORY_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'AGENTS.md',
  'docs/developers/architecture.md',
];

export const CHECK_GATE_INVENTORY_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'AGENTS.md',
  'docs/developers/architecture.md',
];

export const VITEST_PROJECT_INVENTORY_DOCS = ['docs/developers/architecture.md'];

export const CORE_EXPORTS_INVENTORY_DOCS = ['docs/developers/core-sdk-reference.md'];

export const SEO_EXPORTS_INVENTORY_DOCS = ['docs/developers/core-sdk-reference.md'];

export const PRERENDER_JSON_INVENTORY_DOCS = ['docs/admin/operations.md'];

export const PLUGIN_SDK_INVENTORY_DOCS = ['docs/developers/plugin-api-reference.md'];

export const ARCHITECTURE_RULES_INVENTORY_DOCS = ['docs/developers/architecture.md'];

const PLUGIN_SDK_PACKAGES = [
  { pkgPath: 'packages/core/package.json', defaultName: '@kinloom/core' },
  { pkgPath: 'packages/server/package.json', defaultName: '@kinloom/server' },
  { pkgPath: 'packages/ui/package.json', defaultName: '@kinloom/ui' },
];

export const PLUGIN_REGISTRY_REFERENCE_DOC = 'docs/developers/plugin-api-reference.md';

export const PLUGIN_REGISTRY_SOURCES = [
  {
    name: 'RESERVED_SERVER_ROUTE_PREFIXES',
    sourceFile: 'packages/server/src/http/pluginRouting.ts',
  },
  {
    name: 'FORBIDDEN_PLUGIN_CORE_TABLES',
    sourceFile: 'packages/server/src/http/pluginMigrations.ts',
  },
  {
    name: 'RESERVED_UI_ROUTE_PATHS',
    sourceFile: 'packages/ui/src/plugins/validatePlugins.ts',
  },
];
export const ADMIN_CONFIG_REFERENCE_DOC = 'docs/admin/configuration.md';
const SITE_CONFIG_SCHEMA_SOURCE = 'packages/core/src/schemas/config.ts';
const WORKER_ENV_TYPES_SOURCE = 'packages/worker/src/types.ts';

export const SERVER_PLUGIN_CONTRACT_SOURCES = [
  {
    interfaceName: 'KinloomServerPlugin',
    sourceFile: 'packages/core/src/contracts.ts',
  },
  {
    interfaceName: 'KinloomServerPlugin',
    sourceFile: 'packages/server/src/http/pluginLifecycle.ts',
  },
  {
    interfaceName: 'KinloomServerPluginRoute',
    sourceFile: 'packages/core/src/contracts.ts',
  },
];

export const CLI_RECORD_REGISTRY_SOURCE = 'packages/cli/src/commands/records/registry.ts';
export const CLI_EMBEDDED_GUIDES_SOURCE = 'packages/cli/src/guides/index.ts';
export const CLI_BOOK_PUBLISHING_SOURCE = 'packages/cli/src/plugins/bookPublishing.ts';
export const CLI_README_DOC = 'README.md';
export const CLI_CONTRIBUTING_DOC = 'CONTRIBUTING.md';
export const CLI_BOOK_PUBLISHING_DOC = 'docs/book-publishing.md';

function formatPackageExportSpecifier(packageName, subpath) {
  if (subpath === '.') {
    return packageName;
  }
  const normalized = subpath.startsWith('./') ? subpath.slice(2) : subpath;
  return `${packageName}/${normalized}`;
}

function findMatchingDelimiter(source, openIdx, openChar, closeChar) {
  let depth = 0;
  let activeQuote = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (activeQuote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === activeQuote) {
        activeQuote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      activeQuote = ch;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findMatchingBracket(source, openBracket) {
  return findMatchingDelimiter(source, openBracket, '[', ']');
}
function isTokenBoundaryChar(ch) {
  if (!ch) {
    return true;
  }
  return !/[A-Za-z0-9_:/-]/.test(ch);
}

function mentionsToken(content, token) {
  if (!token) {
    return false;
  }
  let idx = content.indexOf(token);
  while (idx !== -1) {
    const before = idx > 0 ? content[idx - 1] : '';
    const after = idx + token.length < content.length ? content[idx + token.length] : '';
    if (isTokenBoundaryChar(before) && isTokenBoundaryChar(after)) {
      return true;
    }
    idx = content.indexOf(token, idx + 1);
  }
  return false;
}

function mentionsCheckGate(content, gate) {
  if (content.includes(`\`${gate}\``) || content.includes(`\`npm run ${gate}\``)) {
    return true;
  }
  if (gate === 'test' && content.includes('`npm test`')) {
    return true;
  }
  return false;
}

function mentionsVitestProject(content, project) {
  return content.includes(`\`${project}\``);
}

export function collectWorkspaceInventory(rootDir = DEFAULT_ROOT) {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return [];
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const patterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : [];
  const workspaces = [];
  const seen = new Set();

  for (const rawPattern of patterns) {
    if (typeof rawPattern !== 'string' || rawPattern.trim().length === 0) {
      continue;
    }
    const pattern = normalizePosix(rawPattern.trim());
    if (pattern.endsWith('/*')) {
      const parentRel = pattern.slice(0, -2);
      const parentAbs = path.join(rootDir, parentRel);
      if (!fs.existsSync(parentAbs) || !fs.statSync(parentAbs).isDirectory()) {
        continue;
      }
      for (const entry of fs.readdirSync(parentAbs, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
          continue;
        }
        const relDir = normalizePosix(path.join(parentRel, entry.name));
        const wsPkgPath = path.join(rootDir, relDir, 'package.json');
        if (!fs.existsSync(wsPkgPath) || seen.has(relDir)) {
          continue;
        }
        const wsPkg = JSON.parse(fs.readFileSync(wsPkgPath, 'utf8'));
        if (typeof wsPkg.name === 'string' && wsPkg.name.trim().length > 0) {
          seen.add(relDir);
          workspaces.push({ relDir, name: wsPkg.name.trim() });
        }
      }
    } else {
      const wsPkgPath = path.join(rootDir, pattern, 'package.json');
      if (!fs.existsSync(wsPkgPath) || seen.has(pattern)) {
        continue;
      }
      const wsPkg = JSON.parse(fs.readFileSync(wsPkgPath, 'utf8'));
      if (typeof wsPkg.name === 'string' && wsPkg.name.trim().length > 0) {
        seen.add(pattern);
        workspaces.push({ relDir: pattern, name: wsPkg.name.trim() });
      }
    }
  }

  return workspaces.toSorted((a, b) => a.relDir.localeCompare(b.relDir));
}

export function collectCheckGates(rootDir = DEFAULT_ROOT) {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return [];
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const checkCmd = pkg?.scripts?.check;
  if (typeof checkCmd !== 'string' || checkCmd.trim().length === 0) {
    return [];
  }

  const gates = [];
  const seen = new Set();
  for (const segment of checkCmd.split('&&')) {
    const trimmed = segment.trim();
    const runMatch = /^npm\s+run\s+([A-Za-z0-9:_-]+)/.exec(trimmed);
    if (runMatch) {
      const gate = runMatch[1];
      if (!seen.has(gate)) {
        seen.add(gate);
        gates.push(gate);
      }
      continue;
    }
    if (/^npm\s+test\b/.test(trimmed) && !seen.has('test')) {
      seen.add('test');
      gates.push('test');
    }
  }
  return gates;
}

export function collectVitestProjects(rootDir = DEFAULT_ROOT) {
  const configPath = path.join(rootDir, 'vitest.config.ts');
  if (!fs.existsSync(configPath)) {
    return [];
  }
  const source = fs.readFileSync(configPath, 'utf8');
  const projectsIdx = source.indexOf('projects:');
  if (projectsIdx === -1) {
    return [];
  }
  const openBracket = source.indexOf('[', projectsIdx);
  if (openBracket === -1) {
    return [];
  }

  const closeBracket = findMatchingBracket(source, openBracket);
  if (closeBracket === -1) {
    return [];
  }

  const block = source.slice(openBracket + 1, closeBracket);
  const projects = [];
  const seen = new Set();
  const nameRe = /\bname\s*:\s*['"]([^'"]+)['"]/g;
  let match;
  while ((match = nameRe.exec(block)) !== null) {
    const name = match[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      projects.push(name);
    }
  }
  return projects;
}

export function collectCorePackageExports(rootDir = DEFAULT_ROOT) {
  const pkgPath = path.join(rootDir, 'packages/core/package.json');
  if (!fs.existsSync(pkgPath)) {
    return [];
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const packageName =
    typeof pkg?.name === 'string' && pkg.name.trim().length > 0 ? pkg.name.trim() : '@kinloom/core';
  const exportsField = pkg?.exports;
  if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) {
    return [];
  }
  return Object.keys(exportsField)
    .filter((key) => key === '.' || key.startsWith('./'))
    .map((subpath) => ({
      subpath,
      specifier: formatPackageExportSpecifier(packageName, subpath),
    }))
    .toSorted((a, b) => a.specifier.localeCompare(b.specifier));
}

export function collectPluginSdkExports(rootDir = DEFAULT_ROOT) {
  const specifiers = [];
  for (const entry of PLUGIN_SDK_PACKAGES) {
    const absPath = path.join(rootDir, entry.pkgPath);
    if (!fs.existsSync(absPath)) {
      continue;
    }
    const pkg = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    const exportsField = pkg?.exports;
    if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) {
      continue;
    }
    if ('./plugin-sdk' in exportsField) {
      const packageName =
        typeof pkg?.name === 'string' && pkg.name.trim().length > 0 ? pkg.name.trim() : entry.defaultName;
      specifiers.push(formatPackageExportSpecifier(packageName, './plugin-sdk'));
    }
  }
  return specifiers.toSorted();
}

export function collectArchitectureRuleIds(rootDir = DEFAULT_ROOT) {
  const archScriptPath = path.join(rootDir, 'scripts/check-architecture.mjs');
  if (!fs.existsSync(archScriptPath)) {
    return [];
  }
  const source = fs.readFileSync(archScriptPath, 'utf8');
  const rules = new Set();

  const directCallRe = /\baddViolation\s*\(\s*['"]([a-z0-9-]+)['"]/g;
  let match;
  while ((match = directCallRe.exec(source)) !== null) {
    rules.add(match[1]);
  }

  const tupleRuleRe = /\[\s*['"]([a-z0-9-]+)['"]\s*,\s*\//g;
  while ((match = tupleRuleRe.exec(source)) !== null) {
    rules.add(match[1]);
  }

  return [...rules].toSorted();
}

export function collectSeoRuntimeExports(rootDir = DEFAULT_ROOT) {
  const seoSourcePath = path.join(rootDir, 'packages/core/src/seo.ts');
  if (!fs.existsSync(seoSourcePath)) {
    return [];
  }
  const source = fs.readFileSync(seoSourcePath, 'utf8');
  const exportsSet = new Set();
  const exportLineRe =
    /^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/;
  let inBlockComment = false;

  for (const rawLine of source.split(/\r?\n/)) {
    let line = rawLine;
    if (inBlockComment) {
      const endIdx = line.indexOf('*/');
      if (endIdx === -1) {
        continue;
      }
      inBlockComment = false;
      line = line.slice(endIdx + 2);
    }
    const trimmed = line.trimStart();
    if (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      if (endIdx === -1) {
        inBlockComment = true;
      }
      continue;
    }
    if (trimmed.startsWith('//')) {
      continue;
    }
    const match = exportLineRe.exec(trimmed);
    if (match) {
      exportsSet.add(match[1]);
    }
  }

  return [...exportsSet].toSorted();
}

function extractInterfacePropertyKeys(source, interfaceName) {
  const needle = `export interface ${interfaceName}`;
  let searchFrom = 0;
  let declIdx = -1;
  while (searchFrom < source.length) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const afterChar = source[idx + needle.length];
    if (!isIdentChar(afterChar)) {
      declIdx = idx;
      break;
    }
    searchFrom = idx + needle.length;
  }
  if (declIdx === -1) {
    return [];
  }

  const openBrace = source.indexOf('{', declIdx + needle.length);
  if (openBrace === -1) {
    return [];
  }
  const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }

  const block = source.slice(openBrace + 1, closeBrace);
  const keys = new Set();
  const propLineRe = /^(?:readonly\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\??\s*:/;
  let inBlockComment = false;
  let nestedDepth = 0;

  for (const rawLine of block.split(/\r?\n/)) {
    let line = rawLine;
    if (inBlockComment) {
      const endIdx = line.indexOf('*/');
      if (endIdx === -1) {
        continue;
      }
      inBlockComment = false;
      line = line.slice(endIdx + 2);
    }
    const trimmed = line.trim();
    if (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      if (endIdx === -1) {
        inBlockComment = true;
      }
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.length === 0) {
      continue;
    }
    if (nestedDepth === 0) {
      const match = propLineRe.exec(trimmed);
      if (match) {
        keys.add(match[1]);
      }
    }
    for (const ch of trimmed) {
      if (ch === '{') {
        nestedDepth += 1;
      } else if (ch === '}' && nestedDepth > 0) {
        nestedDepth -= 1;
      }
    }
  }

  return [...keys].toSorted();
}

export function collectPrerenderStaticJsonKeys(rootDir = DEFAULT_ROOT) {
  const prerenderSourcePath = path.join(rootDir, 'packages/cli/src/commands/prerenderStatic.ts');
  if (!fs.existsSync(prerenderSourcePath)) {
    return [];
  }
  const source = fs.readFileSync(prerenderSourcePath, 'utf8');
  return extractInterfacePropertyKeys(source, 'PrerenderStaticCommandResult');
}

export function collectBuildSitemapXmlOptionKeys(rootDir = DEFAULT_ROOT) {
  const seoSourcePath = path.join(rootDir, 'packages/core/src/seo.ts');
  if (!fs.existsSync(seoSourcePath)) {
    return [];
  }
  const source = fs.readFileSync(seoSourcePath, 'utf8');
  return extractInterfacePropertyKeys(source, 'BuildSitemapXmlOptions');
}

function collectPrerenderJsonLdTypes(rootDir) {
  const prerenderSourcePath = path.join(rootDir, 'packages/cli/src/commands/prerenderStatic.ts');
  if (!fs.existsSync(prerenderSourcePath)) {
    return [];
  }
  const source = stripJsComments(fs.readFileSync(prerenderSourcePath, 'utf8'));
  if (!/\bbuildRouteJsonLd\b/.test(source)) {
    return [];
  }
  const types = [];
  if (/\breadingDocument\s*:/.test(source)) {
    types.push('DigitalDocument');
  }
  if (/\bpodcastEpisodes\b/.test(source)) {
    types.push('PodcastSeries');
  }
  return types;
}

function extractMarkdownTableFirstColumnKeys(content) {
  const keys = new Set();
  let fence = null;
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      fence = open;
      continue;
    }
    const cells = splitMarkdownTableCells(line);
    if (!cells || cells.length < 2 || isMarkdownTableSeparator(cells)) {
      continue;
    }
    for (const token of extractInlineBacktickTokens(cells[0])) {
      keys.add(token);
    }
  }
  return keys;
}

export function checkDocInventoryParity(
  rootDir = DEFAULT_ROOT,
  {
    workspaceDocs = WORKSPACE_INVENTORY_DOCS,
    checkGateDocs = CHECK_GATE_INVENTORY_DOCS,
    vitestProjectDocs = VITEST_PROJECT_INVENTORY_DOCS,
    coreExportDocs = CORE_EXPORTS_INVENTORY_DOCS,
    seoExportDocs = SEO_EXPORTS_INVENTORY_DOCS,
    prerenderJsonDocs = PRERENDER_JSON_INVENTORY_DOCS,
    pluginSdkDocs = PLUGIN_SDK_INVENTORY_DOCS,
    architectureRuleDocs = ARCHITECTURE_RULES_INVENTORY_DOCS,
  } = {}
) {
  const violations = [];
  const workspaces = collectWorkspaceInventory(rootDir);
  const checkGates = collectCheckGates(rootDir);
  const vitestProjects = collectVitestProjects(rootDir);
  const coreExports = collectCorePackageExports(rootDir);
  const seoExports = collectSeoRuntimeExports(rootDir);
  const sitemapOptionKeys = collectBuildSitemapXmlOptionKeys(rootDir);
  const prerenderJsonKeys = collectPrerenderStaticJsonKeys(rootDir);
  const prerenderJsonLdTypes = collectPrerenderJsonLdTypes(rootDir);
  const staticPodcastPrerenderOutputs = collectStaticPodcastPrerenderOutputs(rootDir);
  const pluginSdkExports = collectPluginSdkExports(rootDir);
  const architectureRuleIds = collectArchitectureRuleIds(rootDir);
  const contentCache = new Map();

  function readDoc(relFile) {
    if (!contentCache.has(relFile)) {
      const absFile = path.join(rootDir, relFile);
      contentCache.set(relFile, fs.existsSync(absFile) ? fs.readFileSync(absFile, 'utf8') : null);
    }
    return contentCache.get(relFile);
  }

  if (workspaces.length > 0) {
    for (const relFile of workspaceDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for workspace inventory verification.`,
        });
        continue;
      }
      for (const ws of workspaces) {
        if (!mentionsToken(content, ws.name) && !mentionsToken(content, ws.relDir)) {
          violations.push({
            rule: 'missing-workspace-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document workspace '${ws.name}' (${ws.relDir}).`,
          });
        }
      }
    }
  }

  if (checkGates.length > 0) {
    for (const relFile of checkGateDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for npm run check gate verification.`,
        });
        continue;
      }
      for (const gate of checkGates) {
        if (!mentionsCheckGate(content, gate)) {
          violations.push({
            rule: 'missing-check-gate-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document npm run check gate '${gate}'.`,
          });
        }
      }
    }
  }

  if (vitestProjects.length > 0) {
    for (const relFile of vitestProjectDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for Vitest project verification.`,
        });
        continue;
      }
      for (const project of vitestProjects) {
        if (!mentionsVitestProject(content, project)) {
          violations.push({
            rule: 'missing-vitest-project-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document Vitest project '${project}'.`,
          });
        }
      }
    }
  }

  if (coreExports.length > 0) {
    for (const relFile of coreExportDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for @kinloom/core export verification.`,
        });
        continue;
      }
      for (const entry of coreExports) {
        if (!mentionsToken(content, entry.specifier)) {
          violations.push({
            rule: 'missing-core-export-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document @kinloom/core export '${entry.specifier}' ('${entry.subpath}').`,
          });
        }
      }
    }
  }

  if (seoExports.length > 0) {
    for (const relFile of seoExportDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for @kinloom/core SEO export verification.`,
        });
        continue;
      }
      for (const exportName of seoExports) {
        if (!mentionsToken(content, exportName)) {
          violations.push({
            rule: 'missing-seo-export-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document @kinloom/core SEO export '${exportName}' (packages/core/src/seo.ts).`,
          });
        }
      }
      if (
        sitemapOptionKeys.includes('includePodcastRoute') &&
        !mentionsToken(content, 'includePodcastRoute')
      ) {
        violations.push({
          rule: 'missing-seo-option-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' does not document buildSitemapXml option 'includePodcastRoute' (packages/core/src/seo.ts).`,
        });
      }
    }
  }

  if (prerenderJsonKeys.length > 0 || prerenderJsonLdTypes.length > 0) {
    for (const relFile of prerenderJsonDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        if (prerenderJsonKeys.length > 0) {
          violations.push({
            rule: 'missing-inventory-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' is missing for kinloom prerender-static --json field verification.`,
          });
        }
        continue;
      }
      const tableKeys = extractMarkdownTableFirstColumnKeys(content);
      for (const fieldName of prerenderJsonKeys) {
        if (!tableKeys.has(fieldName)) {
          violations.push({
            rule: 'missing-prerender-json-key-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document kinloom prerender-static --json field '${fieldName}' in its result table (packages/cli/src/commands/prerenderStatic.ts).`,
          });
        }
      }
      for (const jsonLdType of prerenderJsonLdTypes) {
        if (!mentionsToken(content, jsonLdType)) {
          violations.push({
            rule: 'missing-prerender-jsonld-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document prerendered JSON-LD type '${jsonLdType}' (packages/cli/src/commands/prerenderStatic.ts).`,
          });
        }
      }
      if (
        prerenderJsonLdTypes.includes('PodcastSeries') &&
        staticPodcastPrerenderOutputs.includes('dist/podcast/index.html') &&
        !content.includes('dist/podcast/index.html')
      ) {
        violations.push({
          rule: 'missing-prerender-jsonld-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' does not document static 'dist/podcast/index.html' for PodcastSeries JSON-LD (packages/cli/src/commands/prerenderStatic.ts).`,
        });
      }
    }
  }

  if (pluginSdkExports.length > 0) {
    for (const relFile of pluginSdkDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for Plugin SDK subpath verification.`,
        });
        continue;
      }
      for (const specifier of pluginSdkExports) {
        if (!mentionsToken(content, specifier)) {
          violations.push({
            rule: 'missing-plugin-sdk-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document Plugin SDK subpath '${specifier}'.`,
          });
        }
      }
    }
  }

  if (architectureRuleIds.length > 0) {
    for (const relFile of architectureRuleDocs) {
      const content = readDoc(relFile);
      if (content === null) {
        violations.push({
          rule: 'missing-inventory-doc',
          file: relFile,
          line: 1,
          message: `Core doc '${relFile}' is missing for architecture rule verification.`,
        });
        continue;
      }
      for (const ruleId of architectureRuleIds) {
        if (!content.includes(`\`${ruleId}\``)) {
          violations.push({
            rule: 'missing-architecture-rule-doc',
            file: relFile,
            line: 1,
            message: `Core doc '${relFile}' does not document architecture rule '${ruleId}'.`,
          });
        }
      }
    }
  }

  return violations;
}

function isIdentChar(ch) {
  return Boolean(ch) && /[A-Za-z0-9_$]/.test(ch);
}

function extractExportedStringList(source, exportName) {
  const needle = `export const ${exportName}`;
  let searchFrom = 0;
  let exportIdx = -1;
  while (searchFrom < source.length) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const afterChar = source[idx + needle.length];
    if (!isIdentChar(afterChar)) {
      exportIdx = idx;
      break;
    }
    searchFrom = idx + needle.length;
  }
  if (exportIdx === -1) {
    return [];
  }

  const equalsIdx = source.indexOf('=', exportIdx + needle.length);
  if (equalsIdx === -1) {
    return [];
  }

  const openBracket = source.indexOf('[', equalsIdx + 1);
  if (openBracket === -1) {
    return [];
  }

  const closeBracket = findMatchingBracket(source, openBracket);
  if (closeBracket === -1) {
    return [];
  }

  const block = source.slice(openBracket + 1, closeBracket);
  const values = [];
  const seen = new Set();
  let i = 0;
  while (i < block.length) {
    const ch = block[i];
    const next = block[i + 1];
    if (ch === '/' && next === '/') {
      const nl = block.indexOf('\n', i + 2);
      i = nl === -1 ? block.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = block.indexOf('*/', i + 2);
      i = end === -1 ? block.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let literal = '';
      while (i < block.length) {
        const cur = block[i];
        if (cur === '\\' && i + 1 < block.length) {
          literal += block[i + 1];
          i += 2;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        literal += cur;
        i += 1;
      }
      if (literal.length > 0 && !seen.has(literal)) {
        seen.add(literal);
        values.push(literal);
      }
      continue;
    }
    i += 1;
  }

  return values;
}

export function collectPluginRegistries(rootDir = DEFAULT_ROOT) {
  const result = {};
  for (const registry of PLUGIN_REGISTRY_SOURCES) {
    const absPath = path.join(rootDir, registry.sourceFile);
    if (!fs.existsSync(absPath)) {
      result[registry.name] = [];
      continue;
    }
    const source = fs.readFileSync(absPath, 'utf8');
    result[registry.name] = extractExportedStringList(source, registry.name);
  }
  return result;
}

function extractInlineBacktickTokens(text) {
  const tokens = [];
  const seen = new Set();
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end === -1) {
        break;
      }
      const token = text.slice(i + 1, end);
      if (token.length > 0 && !seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
      i = end + 1;
      continue;
    }
    i += 1;
  }
  return tokens;
}

function sliceUntilSentenceEnd(text) {
  let inBacktick = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (!inBacktick && ch === '.') {
      const next = text[i + 1];
      if (!next || /\s/.test(next)) {
        return text.slice(0, i);
      }
    }
  }
  return text;
}

function sliceBalancedParens(text) {
  let depth = 0;
  let inBacktick = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (inBacktick) {
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(1, i);
      }
    }
  }
  return text.slice(1);
}

function extractDocumentedPluginRegistry(content, registryName) {
  const lines = content.split(/\r?\n/);
  const token = `\`${registryName}\``;
  let fence = null;
  let canonicalMatch = null;
  let fallbackMatch = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const openFence = parseFenceOpen(line);
    if (openFence) {
      fence = openFence;
      continue;
    }

    const pos = line.indexOf(token);
    if (pos === -1) {
      continue;
    }
    const after = line.slice(pos + token.length);
    if (!fallbackMatch) {
      fallbackMatch = { idx, pos, line };
    }
    if (after.startsWith(':') || after.startsWith(' (')) {
      canonicalMatch = { idx, pos, line };
      break;
    }
  }

  const target = canonicalMatch ?? fallbackMatch;
  if (!target) {
    return null;
  }

  const before = maskInlineCode(target.line.slice(0, target.pos)).slice(-80);
  const countMatch = /\b(\d+)\s+(?:[A-Za-z-]+\s+){1,6}(?:in|of)\s+$/i.exec(before);
  const statedCount = countMatch ? Number.parseInt(countMatch[1], 10) : null;

  const after = target.line.slice(target.pos + token.length);
  let entries = [];
  if (after.startsWith(' (')) {
    const insideParens = sliceBalancedParens(after.slice(1));
    entries = extractInlineBacktickTokens(insideParens);
  } else if (after.startsWith(':')) {
    const sentenceSlice = sliceUntilSentenceEnd(after.slice(1));
    entries = extractInlineBacktickTokens(sentenceSlice);
    if (entries.length === 0) {
      const listLines = [];
      for (let j = target.idx + 1; j < lines.length; j += 1) {
        const trimmed = lines[j].trim();
        if (trimmed.length === 0) {
          if (listLines.length > 0) {
            break;
          }
          continue;
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          listLines.push(trimmed);
        } else {
          break;
        }
      }
      entries = extractInlineBacktickTokens(listLines.join(' '));
    }
  }

  return {
    line: target.idx + 1,
    statedCount,
    entries,
  };
}

export function checkPluginRegistryParity(
  rootDir = DEFAULT_ROOT,
  { referenceDoc = PLUGIN_REGISTRY_REFERENCE_DOC } = {}
) {
  const registries = collectPluginRegistries(rootDir);
  const activeRegistries = PLUGIN_REGISTRY_SOURCES.filter((registry) => registries[registry.name].length > 0);
  if (activeRegistries.length === 0) {
    return [];
  }

  const absDocPath = path.join(rootDir, referenceDoc);
  if (!fs.existsSync(absDocPath)) {
    return [
      {
        rule: 'missing-plugin-registry-doc',
        file: referenceDoc,
        line: 1,
        message: `Canonical plugin reference doc '${referenceDoc}' is missing for plugin registry parity verification.`,
      },
    ];
  }

  const docContent = fs.readFileSync(absDocPath, 'utf8');
  const violations = [];

  for (const registry of activeRegistries) {
    const sourceEntries = registries[registry.name];
    const sourceSet = new Set(sourceEntries);
    const documented = extractDocumentedPluginRegistry(docContent, registry.name);

    if (!documented) {
      violations.push({
        rule: 'missing-plugin-registry-section',
        file: referenceDoc,
        line: 1,
        message: `Canonical plugin reference '${referenceDoc}' does not document '${registry.name}' (defined in ${registry.sourceFile}).`,
      });
      continue;
    }

    if (documented.statedCount !== null && documented.statedCount !== sourceEntries.length) {
      violations.push({
        rule: 'stale-plugin-registry-count',
        file: referenceDoc,
        line: documented.line,
        message: `Stated count for '${registry.name}' is ${documented.statedCount}, but '${registry.sourceFile}' defines ${sourceEntries.length} entries.`,
      });
    }

    const documentedSet = new Set(documented.entries);
    for (const entry of sourceEntries) {
      if (!documentedSet.has(entry)) {
        violations.push({
          rule: 'missing-plugin-registry-entry',
          file: referenceDoc,
          line: documented.line,
          message: `Canonical plugin reference '${referenceDoc}' is missing '${entry}' from '${registry.name}' (${registry.sourceFile}).`,
        });
      }
    }

    for (const entry of documented.entries) {
      if (!sourceSet.has(entry)) {
        violations.push({
          rule: 'obsolete-plugin-registry-entry',
          file: referenceDoc,
          line: documented.line,
          message: `Canonical plugin reference '${referenceDoc}' lists obsolete entry '${entry}' not present in '${registry.name}' (${registry.sourceFile}).`,
        });
      }
    }
  }

  return violations;
}

const COUNT_WORDS = new Map([
  ['zero', 0],
  ['one', 1],
  ['two', 2],
  ['three', 3],
  ['four', 4],
  ['five', 5],
  ['six', 6],
  ['seven', 7],
  ['eight', 8],
  ['nine', 9],
  ['ten', 10],
  ['eleven', 11],
  ['twelve', 12],
  ['thirteen', 13],
  ['fourteen', 14],
  ['fifteen', 15],
  ['sixteen', 16],
  ['seventeen', 17],
  ['eighteen', 18],
  ['nineteen', 19],
  ['twenty', 20],
]);

function parseCountToken(raw) {
  if (!raw) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (/^\d+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }
  return COUNT_WORDS.has(normalized) ? COUNT_WORDS.get(normalized) : null;
}

function stripJsComments(source) {
  let out = '';
  let activeQuote = null;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (activeQuote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === activeQuote) {
        activeQuote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2);
      if (nl === -1) {
        break;
      }
      out += '\n';
      i = nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) {
        break;
      }
      out += ' ';
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      activeQuote = ch;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractExportedArrayBlock(source, exportName) {
  const needle = `export const ${exportName}`;
  let searchFrom = 0;
  let exportIdx = -1;
  while (searchFrom < source.length) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const afterChar = source[idx + needle.length];
    if (!isIdentChar(afterChar)) {
      exportIdx = idx;
      break;
    }
    searchFrom = idx + needle.length;
  }
  if (exportIdx === -1) {
    return null;
  }

  const equalsIdx = source.indexOf('=', exportIdx + needle.length);
  if (equalsIdx === -1) {
    return null;
  }

  const openBracket = source.indexOf('[', equalsIdx + 1);
  if (openBracket === -1) {
    return null;
  }

  const closeBracket = findMatchingBracket(source, openBracket);
  if (closeBracket === -1) {
    return null;
  }

  return source.slice(openBracket + 1, closeBracket);
}

function splitTopLevelArrayElements(block) {
  const cleaned = stripJsComments(block);
  const elements = [];
  let activeQuote = null;
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let start = 0;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (activeQuote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === activeQuote) {
        activeQuote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      activeQuote = ch;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === ',' && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
      const piece = cleaned.slice(start, i).trim();
      if (piece.length > 0) {
        elements.push(piece);
      }
      start = i + 1;
    }
  }

  const trailing = cleaned.slice(start).trim();
  if (trailing.length > 0) {
    elements.push(trailing);
  }
  return elements;
}

export function collectCliRecordCommands(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, CLI_RECORD_REGISTRY_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const block = extractExportedArrayBlock(source, 'RECORD_COMMAND_SPECS');
  if (block === null) {
    return [];
  }
  const elements = splitTopLevelArrayElements(block);
  const commands = [];
  for (const element of elements) {
    const match = /\bcommand\s*:\s*(['"])([^'"]+)\1/.exec(element);
    commands.push(match ? match[2] : element);
  }
  return commands;
}

export function collectCliEmbeddedGuides(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, CLI_EMBEDDED_GUIDES_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const block = extractExportedArrayBlock(source, 'EMBEDDED_GUIDES');
  if (block === null) {
    return [];
  }
  return splitTopLevelArrayElements(block);
}

export function collectCliBookSubcommands(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, CLI_BOOK_PUBLISHING_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const fnIdx = source.indexOf('function createBookCommand');
  if (fnIdx === -1) {
    return [];
  }
  const switchMatch = /\bswitch\s*\(\s*subcommand\s*\)\s*\{/.exec(source.slice(fnIdx));
  if (!switchMatch) {
    return [];
  }
  const openBrace = fnIdx + switchMatch.index + switchMatch[0].length - 1;
  const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }
  const switchBody = stripJsComments(source.slice(openBrace + 1, closeBrace));
  const subcommands = [];
  const seen = new Set();
  const caseRe = /\bcase\s+(['"])([^'"]+)\1\s*:/g;
  let match = caseRe.exec(switchBody);
  while (match !== null) {
    if (!seen.has(match[2])) {
      seen.add(match[2]);
      subcommands.push(match[2]);
    }
    match = caseRe.exec(switchBody);
  }
  return subcommands;
}

const README_ARCHIVAL_COMMANDS_RE = /\b(\d+)\s+archival\/OCR\/audio\s+commands?\b/i;
const README_EMBEDDED_GUIDES_RE = /\b(\d+)\s+embedded\s+guides?\b/i;
const BOOK_SUBCOMMANDS_SUMMARY_RE =
  /`kinloom book`[^.\n]*?\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+subcommands?\s*:/i;

function checkCliCountsInDoc(
  rootDir,
  docRelPath,
  recordCommands,
  embeddedGuides,
  violations,
  { required = true } = {}
) {
  const absDoc = path.join(rootDir, docRelPath);
  if (!fs.existsSync(absDoc)) {
    if (required) {
      violations.push({
        rule: 'missing-cli-inventory-doc',
        file: docRelPath,
        line: 1,
        message: `Core doc '${docRelPath}' is missing for CLI inventory parity verification.`,
      });
    }
    return;
  }

  const lines = fs.readFileSync(absDoc, 'utf8').split(/\r?\n/);
  let activeFence = null;
  let foundCommandCount = false;
  let foundGuideCount = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const openFence = parseFenceOpen(line);
    if (openFence) {
      activeFence = openFence;
      continue;
    }

    if (recordCommands.length > 0) {
      const cmdMatch = README_ARCHIVAL_COMMANDS_RE.exec(line);
      if (cmdMatch) {
        foundCommandCount = true;
        const stated = Number.parseInt(cmdMatch[1], 10);
        if (stated !== recordCommands.length) {
          violations.push({
            rule: 'stale-cli-command-count',
            file: docRelPath,
            line: idx + 1,
            message: `Stated archival/OCR/audio command count in '${docRelPath}' is ${stated}, but '${CLI_RECORD_REGISTRY_SOURCE}' defines ${recordCommands.length} entries in RECORD_COMMAND_SPECS.`,
          });
        }
      }
    }

    if (embeddedGuides.length > 0) {
      const guideMatch = README_EMBEDDED_GUIDES_RE.exec(line);
      if (guideMatch) {
        foundGuideCount = true;
        const stated = Number.parseInt(guideMatch[1], 10);
        if (stated !== embeddedGuides.length) {
          violations.push({
            rule: 'stale-cli-guide-count',
            file: docRelPath,
            line: idx + 1,
            message: `Stated embedded guide count in '${docRelPath}' is ${stated}, but '${CLI_EMBEDDED_GUIDES_SOURCE}' exports ${embeddedGuides.length} entries in EMBEDDED_GUIDES.`,
          });
        }
      }
    }
  }

  if (recordCommands.length > 0 && !foundCommandCount) {
    violations.push({
      rule: 'missing-cli-command-count',
      file: docRelPath,
      line: 1,
      message: `Core doc '${docRelPath}' does not state the archival/OCR/audio command count (${recordCommands.length} defined in '${CLI_RECORD_REGISTRY_SOURCE}').`,
    });
  }

  if (embeddedGuides.length > 0 && !foundGuideCount) {
    violations.push({
      rule: 'missing-cli-guide-count',
      file: docRelPath,
      line: 1,
      message: `Core doc '${docRelPath}' does not state the embedded guide count (${embeddedGuides.length} exported in '${CLI_EMBEDDED_GUIDES_SOURCE}').`,
    });
  }
}

export function checkCliInventoryParity(
  rootDir = DEFAULT_ROOT,
  {
    readmeDoc = CLI_README_DOC,
    contributingDoc = CLI_CONTRIBUTING_DOC,
    bookPublishingDoc = CLI_BOOK_PUBLISHING_DOC,
  } = {}
) {
  const recordCommands = collectCliRecordCommands(rootDir);
  const embeddedGuides = collectCliEmbeddedGuides(rootDir);
  const bookSubcommands = collectCliBookSubcommands(rootDir);
  const violations = [];

  if (recordCommands.length > 0 || embeddedGuides.length > 0) {
    checkCliCountsInDoc(rootDir, readmeDoc, recordCommands, embeddedGuides, violations, {
      required: true,
    });
    if (contributingDoc) {
      checkCliCountsInDoc(rootDir, contributingDoc, recordCommands, embeddedGuides, violations, {
        required: false,
      });
    }
  }

  if (bookSubcommands.length > 0) {
    const absBookDoc = path.join(rootDir, bookPublishingDoc);
    if (!fs.existsSync(absBookDoc)) {
      violations.push({
        rule: 'missing-cli-inventory-doc',
        file: bookPublishingDoc,
        line: 1,
        message: `Doc '${bookPublishingDoc}' is missing for kinloom book subcommand parity verification.`,
      });
    } else {
      const lines = fs.readFileSync(absBookDoc, 'utf8').split(/\r?\n/);
      let activeFence = null;
      let summaryMatch = null;

      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        if (activeFence) {
          if (isFenceClose(line, activeFence)) {
            activeFence = null;
          }
          continue;
        }
        const openFence = parseFenceOpen(line);
        if (openFence) {
          activeFence = openFence;
          continue;
        }

        const match = BOOK_SUBCOMMANDS_SUMMARY_RE.exec(line);
        if (match) {
          summaryMatch = { idx, line, match };
          break;
        }
      }

      if (!summaryMatch) {
        violations.push({
          rule: 'missing-book-subcommand-summary',
          file: bookPublishingDoc,
          line: 1,
          message: `Doc '${bookPublishingDoc}' does not include a 'kinloom book' subcommand count and list summary (${bookSubcommands.length} subcommands in '${CLI_BOOK_PUBLISHING_SOURCE}').`,
        });
      } else {
        const lineNum = summaryMatch.idx + 1;
        const statedCount = parseCountToken(summaryMatch.match[1]);
        if (statedCount !== null && statedCount !== bookSubcommands.length) {
          violations.push({
            rule: 'stale-book-subcommand-count',
            file: bookPublishingDoc,
            line: lineNum,
            message: `Stated 'kinloom book' subcommand count in '${bookPublishingDoc}' is ${statedCount} ('${summaryMatch.match[1]}'), but '${CLI_BOOK_PUBLISHING_SOURCE}' defines ${bookSubcommands.length} subcommands (${bookSubcommands.join(', ')}).`,
          });
        }

        const colonOffset = summaryMatch.match.index + summaryMatch.match[0].length;
        const afterColon = sliceUntilSentenceEnd(summaryMatch.line.slice(colonOffset));
        const documentedSubcommands = extractInlineBacktickTokens(afterColon);
        const documentedSet = new Set(documentedSubcommands);
        const sourceSet = new Set(bookSubcommands);

        for (const subcommand of bookSubcommands) {
          if (!documentedSet.has(subcommand)) {
            violations.push({
              rule: 'missing-book-subcommand',
              file: bookPublishingDoc,
              line: lineNum,
              message: `Doc '${bookPublishingDoc}' omits 'kinloom book' subcommand '${subcommand}' defined in '${CLI_BOOK_PUBLISHING_SOURCE}'.`,
            });
          }
        }

        for (const subcommand of documentedSubcommands) {
          if (!sourceSet.has(subcommand)) {
            violations.push({
              rule: 'obsolete-book-subcommand',
              file: bookPublishingDoc,
              line: lineNum,
              message: `Doc '${bookPublishingDoc}' lists obsolete 'kinloom book' subcommand '${subcommand}' not present in '${CLI_BOOK_PUBLISHING_SOURCE}'.`,
            });
          }
        }
      }
    }
  }

  return violations;
}

export function checkDocsHubCoverage(rootDir = DEFAULT_ROOT) {
  const docsDir = path.join(rootDir, 'docs');
  if (!fs.existsSync(docsDir)) {
    return [];
  }

  const topLevelGuides = fs
    .readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'README.md')
    .map((entry) => normalizePosix(path.join('docs', entry.name)))
    .toSorted();

  if (topLevelGuides.length === 0) {
    return [];
  }

  const hubAbsPath = path.join(docsDir, 'README.md');
  if (!fs.existsSync(hubAbsPath)) {
    return [
      {
        rule: 'missing-docs-hub',
        file: 'docs/README.md',
        line: 1,
        message: "Documentation hub 'docs/README.md' does not exist.",
      },
    ];
  }

  const hubContent = fs.readFileSync(hubAbsPath, 'utf8');
  const hubLinks = extractMarkdownLinks(hubContent);
  const linkedPaths = new Set();

  for (const link of hubLinks) {
    const target = link.target;
    if (EXTERNAL_SCHEME_RE.test(target) || target.startsWith('//')) {
      continue;
    }
    const hashIdx = target.indexOf('#');
    const rawPath = hashIdx === -1 ? target : target.slice(0, hashIdx);
    const decodedPath = safeDecodeUri(rawPath.split('?')[0]);
    if (decodedPath.length === 0) {
      continue;
    }
    const resolvedTarget = decodedPath.startsWith('/')
      ? path.join(rootDir, decodedPath.slice(1))
      : path.resolve(path.dirname(hubAbsPath), decodedPath);
    linkedPaths.add(normalizePosix(path.relative(rootDir, resolvedTarget)));
  }

  const violations = [];
  for (const relGuide of topLevelGuides) {
    if (!linkedPaths.has(relGuide)) {
      violations.push({
        rule: 'unindexed-doc-guide',
        file: 'docs/README.md',
        line: 1,
        message: `Active guide '${relGuide}' is not linked from 'docs/README.md'. Add it to the appropriate index section.`,
      });
    }
  }

  return violations;
}

const COMPANION_GUIDE_STALE_UI_RULES = [
  {
    pattern: /\bSign in to edit\b/i,
    message: "Stale UI label 'Sign in to edit' in companion guide. Use 'Sign in for lasting access' instead.",
  },
  {
    pattern: /\bEdit Page\b/i,
    allowIf: (line) => /\bPlace Profiles?\b/i.test(line),
    message:
      "Stale UI label 'Edit Page' on Person Profiles in companion guide. Use 'Edit' for Person Profiles (reserve 'Edit Page' for Place Profiles).",
  },
  {
    pattern: /\bprofile header\b[^.\n]*\bExport GEDCOM\b/i,
    message:
      "Stale UI location for 'Export GEDCOM' in companion guide. Direct readers to More Actions instead of the profile header.",
  },
];

const COMPANION_GUIDE_PRIVACY_DRIFT_PATTERNS = [
  /\b(?:blank|missing|undated)\b[^.\n]{0,100}\b(?:treats?|treated|defaults?|defaulted|classif(?:y|ies|ied))\b[^.\n]{0,45}\b(?:as\s+(?:potentially\s+)?living|to\s+living)\b/i,
  /\b(?:conservatively\s+)?treats?\s+(?:that\s+)?undated\b[^.\n]{0,45}\bliving\b/i,
  /\b(?:birth\s+and\s+death\s+dates|birth\s+date[^.\n]{0,30}death\s+date)\b[^.\n]{0,60}\bblank\b[^.\n]{0,60}\b(?:as\s+(?:potentially\s+)?living|defaults?\s+to\s+living)\b/i,
];

export function checkCompanionGuideDrift(rootDir = DEFAULT_ROOT) {
  const guideDir = path.join(rootDir, 'docs', 'guide');
  if (!fs.existsSync(guideDir)) {
    return [];
  }

  const guideFiles = fs
    .readdirSync(guideDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => normalizePosix(path.join('docs', 'guide', entry.name)))
    .toSorted();

  const violations = [];
  for (const relFile of guideFiles) {
    const content = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
    const lines = content.split(/\r?\n/);
    let activeFence = null;

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (activeFence) {
        if (isFenceClose(line, activeFence)) {
          activeFence = null;
        }
        continue;
      }
      const open = parseFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }

      for (const rule of COMPANION_GUIDE_STALE_UI_RULES) {
        if (rule.pattern.test(line) && !rule.allowIf?.(line)) {
          violations.push({
            rule: 'companion-guide-stale-ui-label',
            file: relFile,
            line: idx + 1,
            message: rule.message,
          });
        }
      }

      for (const pattern of COMPANION_GUIDE_PRIVACY_DRIFT_PATTERNS) {
        if (pattern.test(line)) {
          violations.push({
            rule: 'companion-guide-privacy-drift',
            file: relFile,
            line: idx + 1,
            message:
              'Inverted blank-date privacy claim in companion guide. Blank birth and death dates default to deceased; direct maintainers to set Living status to Living person explicitly.',
          });
          break;
        }
      }
    }
  }

  return violations;
}

const HISTORICAL_DOC_FILES = new Set(['docs/architecture-scorecard.md', 'docs/ts-cli-migration-plan.md']);

function isArchivedOrHistoricalDoc(relFile) {
  if (relFile.startsWith('docs/plans/')) {
    return true;
  }
  if (HISTORICAL_DOC_FILES.has(relFile)) {
    return true;
  }
  return /^docs\/ux-[a-z0-9-]+-wave-\d+\.md$/i.test(relFile);
}

export const SITE_UPDATE_STALE_UI_RULES = [
  {
    pattern: /\bSafety Checkpoints\s*&\s*Rollback\b/i,
    message:
      "Stale site-update UI label 'Safety Checkpoints & Rollback'. Use 'Version Checkpoints & Rollback' instead.",
  },
  {
    pattern: /\bSave a backup checkpoint before updating\b/i,
    message:
      "Stale site-update UI label 'Save a backup checkpoint before updating'. Use 'Record a version checkpoint before updating' instead.",
  },
  {
    pattern: /\bAlways create a data backup checkpoint before updating\b/i,
    message:
      "Stale site-update UI label 'Always create a data backup checkpoint before updating'. Use 'Always record a version checkpoint before updating' instead.",
  },
  {
    pattern: /\bConfirm Restore\b/i,
    message:
      "Stale site-update UI label 'Confirm Restore'. Use the two-step 'Restore v…' confirmation label instead.",
  },
  {
    pattern: /\bAlso restore family archive data\b/i,
    message:
      "Removed site-update UI label 'Also restore family archive data'. Rollback restores the Kinloom app version only; direct readers to Export or D1 Time Travel for data recovery.",
  },
  {
    pattern: /\bpre-update backup checkpoints?\b/i,
    message:
      "Stale site-update phrase 'pre-update backup checkpoint'. Use 'pre-update version checkpoint' instead.",
  },
];

export const SITE_UPDATE_DATA_ROLLBACK_RULES = [
  {
    pattern: /\boptional\s+(?:local\s+)?(?:archive[- ]?)?data[- ]?snapshot\b/i,
    message:
      'Removed site-update claim promising an optional archive-data snapshot on checkpoints or rollback. Checkpoints roll back the Kinloom app version only; direct readers to Export or D1 Time Travel for data recovery.',
  },
  {
    pattern: /\boptional\s*\(\s*with\s+data\s+snapshot\s*\)/i,
    message:
      "Removed site-update claim 'Optional (with data snapshot)'. Checkpoints roll back the Kinloom app version only; direct readers to Export or D1 Time Travel for data recovery.",
  },
  {
    pattern:
      /\brestor(?:e|es|ing)\s+archive\s+data\s+to\s+(?:the\s+checkpoint(?:'s)?\s+)?(?:revision\s+)?snapshot\b/i,
    message:
      'Removed site-update claim that rollback restores archive data to a checkpoint snapshot. Checkpoints roll back the Kinloom app version only; direct readers to Export or D1 Time Travel for data recovery.',
  },
  {
    pattern: /\bdata[- ]?snapshot\s+rollback\b/i,
    message:
      'Removed site-update claim referencing archive-data snapshot rollback. Checkpoints roll back the Kinloom app version only; direct readers to Export or D1 Time Travel for data recovery.',
  },
  {
    pattern: /\blocal\s+rollback\s+snapshot\s+of\s+(?:core\s+)?(?:structured\s+)?archive\s+records\b/i,
    message:
      'Removed site-update claim describing checkpoints as a local rollback snapshot of archive records. Checkpoints store version metadata only; direct readers to Export or D1 Time Travel for data recovery.',
  },
];

export function checkSiteUpdateDocsDrift(rootDir = DEFAULT_ROOT) {
  const docFiles = walkMarkdownFiles(rootDir, 'docs')
    .filter((relFile) => !isArchivedOrHistoricalDoc(relFile))
    .toSorted();

  const violations = [];
  for (const relFile of docFiles) {
    const content = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
    const lines = content.split(/\r?\n/);
    let activeFence = null;

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (activeFence) {
        if (isFenceClose(line, activeFence)) {
          activeFence = null;
        }
        continue;
      }
      const open = parseFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }

      const maskedLine = maskInlineCode(line);
      for (const rule of SITE_UPDATE_STALE_UI_RULES) {
        if (rule.pattern.test(maskedLine)) {
          violations.push({
            rule: 'site-update-stale-ui-label',
            file: relFile,
            line: idx + 1,
            message: rule.message,
          });
        }
      }

      for (const rule of SITE_UPDATE_DATA_ROLLBACK_RULES) {
        if (rule.pattern.test(maskedLine)) {
          violations.push({
            rule: 'site-update-data-rollback-drift',
            file: relFile,
            line: idx + 1,
            message: rule.message,
          });
          break;
        }
      }
    }
  }

  return violations;
}

const VALID_SYNC_CHANGE_KINDS = new Set(['addition', 'story', 'research', 'fix', 'chore']);
const SYNC_TITLE_MIN_LENGTH = 5;
const SYNC_TITLE_MAX_LENGTH = 120;
const SHELL_FENCE_LANGS = new Set(['', 'bash', 'sh', 'shell', 'zsh']);
const NUMBER_WORDS = new Map([
  ['one', 1],
  ['two', 2],
  ['three', 3],
  ['four', 4],
  ['five', 5],
  ['six', 6],
  ['seven', 7],
  ['eight', 8],
  ['nine', 9],
  ['ten', 10],
  ['eleven', 11],
  ['twelve', 12],
  ['thirteen', 13],
  ['fourteen', 14],
  ['fifteen', 15],
  ['sixteen', 16],
  ['seventeen', 17],
  ['eighteen', 18],
  ['nineteen', 19],
  ['twenty', 20],
]);

export function collectCoreD1Migrations(rootDir = DEFAULT_ROOT) {
  const migrationsDir = path.join(rootDir, 'packages', 'worker', 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    return [];
  }
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .toSorted();
}

export function collectVerifyHelpSpec(rootDir = DEFAULT_ROOT) {
  const helpPath = path.join(rootDir, 'packages', 'cli', 'src', 'commands', 'ops', 'help.ts');
  if (!fs.existsSync(helpPath)) {
    return null;
  }
  const content = fs.readFileSync(helpPath, 'utf8');
  const match = /export\s+const\s+VERIFY_HELP\s*=\s*`([\s\S]*?)`;/.exec(content);
  if (!match) {
    return null;
  }
  const body = match[1];
  const optionsIdx = body.indexOf('\nOptions:');
  const invariantsSection = optionsIdx === -1 ? body : body.slice(0, optionsIdx);
  const optionsSection = optionsIdx === -1 ? body : body.slice(optionsIdx);

  const invariantNumbers = [];
  for (const m of invariantsSection.matchAll(/^\s*(\d+)\.\s+/gm)) {
    invariantNumbers.push(Number(m[1]));
  }

  const strictFlags = [];
  const seenFlags = new Set();
  for (const m of optionsSection.matchAll(/^\s*(--strict-[a-z0-9-]+)\b/gm)) {
    if (!seenFlags.has(m[1])) {
      seenFlags.add(m[1]);
      strictFlags.push(m[1]);
    }
  }

  return {
    invariantCount: invariantNumbers.length,
    strictFlags,
  };
}

function tokenizeShellCommand(commandText) {
  const tokens = [];
  let current = '';
  let quote = null;
  let hasToken = false;

  for (let i = 0; i < commandText.length; i += 1) {
    const ch = commandText[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < commandText.length) {
        current += commandText[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (ch === ';' || ch === '|' || ch === '#' || (ch === '&' && commandText[i + 1] === '&')) {
      break;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function extractInlineCodeSpans(line) {
  const spans = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line[i] !== '`') {
      i += 1;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < n && line[i + tickCount] === '`') {
      tickCount += 1;
    }
    const ticks = '`'.repeat(tickCount);
    const closeIdx = line.indexOf(ticks, i + tickCount);
    if (closeIdx === -1) {
      break;
    }
    spans.push(line.slice(i + tickCount, closeIdx));
    i = closeIdx + tickCount;
  }
  return spans;
}

function extractAdminSyncCommands(content) {
  const lines = content.split(/\r?\n/);
  const commands = [];
  let activeFence = null;
  let fenceLang = '';
  let logicalCmd = '';
  let logicalStartLine = 0;

  const flushLogical = () => {
    const trimmed = logicalCmd.trim();
    if (trimmed.length > 0 && !trimmed.startsWith('#')) {
      const syncMatch = /\bkinloom\s+sync\b/.exec(trimmed);
      if (syncMatch) {
        commands.push({
          line: logicalStartLine,
          command: trimmed.slice(syncMatch.index),
        });
      }
    }
    logicalCmd = '';
    logicalStartLine = 0;
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNum = idx + 1;

    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        flushLogical();
        activeFence = null;
        fenceLang = '';
        continue;
      }
      if (!SHELL_FENCE_LANGS.has(fenceLang)) {
        continue;
      }
      if (logicalStartLine === 0) {
        if (line.trim().length === 0) {
          continue;
        }
        logicalStartLine = lineNum;
      }
      const continues = /\\\s*$/.test(line);
      const part = continues ? line.replace(/\\\s*$/, ' ') : line;
      logicalCmd += part;
      if (!continues) {
        flushLogical();
      }
      continue;
    }

    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      fenceLang = (open.info.split(/\s+/)[0] ?? '').toLowerCase();
      continue;
    }

    for (const span of extractInlineCodeSpans(line)) {
      const syncMatch = /\bkinloom\s+sync\s+\S/.exec(span);
      if (syncMatch) {
        commands.push({
          line: lineNum,
          command: span.slice(syncMatch.index),
        });
      }
    }
  }

  flushLogical();
  return commands;
}

function validateSyncChangesetCommand(command) {
  const tokens = tokenizeShellCommand(command);
  // tokens[0] === 'kinloom', tokens[1] === 'sync'
  const args = tokens.slice(2);

  if (args.includes('--dry-run') || args.includes('-h') || args.includes('--help')) {
    return null;
  }

  let message;
  let kind;
  let title;
  let summary;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--summary') {
      summary = args[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--summary=')) {
      summary = arg.slice('--summary='.length);
    } else if (arg === '-m' || arg === '--message') {
      message = args[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--message=')) {
      message = arg.slice('--message='.length);
    } else if (arg === '--kind') {
      kind = args[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--kind=')) {
      kind = arg.slice('--kind='.length);
    } else if (arg === '--title') {
      title = args[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--title=')) {
      title = arg.slice('--title='.length);
    }
  }

  const validKindsList = [...VALID_SYNC_CHANGE_KINDS].join(', ');

  if (summary !== undefined) {
    return `Live 'kinloom sync' uses deprecated '--summary'. Replace it with '-m "<kind>: <title>"' or '--kind <kind> --title "<title>"' (valid kinds: ${validKindsList}).`;
  }

  if (message !== undefined) {
    const firstLine = message.split(/\r?\n/)[0]?.trim() ?? '';
    const prefixMatch = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(firstLine);
    if (!prefixMatch) {
      return `Live 'kinloom sync' -m/--message "${firstLine}" is missing a '<kind>: <title>' prefix (valid kinds: ${validKindsList}).`;
    }
    const parsedKind = prefixMatch[1].toLowerCase();
    const parsedTitle = prefixMatch[2].trim();
    if (!VALID_SYNC_CHANGE_KINDS.has(parsedKind)) {
      return `Live 'kinloom sync' -m/--message uses unknown change kind '${prefixMatch[1]}' (valid kinds: ${validKindsList}).`;
    }
    if (parsedTitle.length < SYNC_TITLE_MIN_LENGTH || parsedTitle.length > SYNC_TITLE_MAX_LENGTH) {
      return `Live 'kinloom sync' -m/--message title must be ${SYNC_TITLE_MIN_LENGTH}-${SYNC_TITLE_MAX_LENGTH} characters (got ${parsedTitle.length}).`;
    }
    return null;
  }

  if (kind !== undefined || title !== undefined) {
    if (!kind || !title) {
      return "Live 'kinloom sync' must pass both '--kind' and '--title' together (or use '-m \"<kind>: <title>\"').";
    }
    const normalizedKind = kind.trim().toLowerCase();
    if (!VALID_SYNC_CHANGE_KINDS.has(normalizedKind)) {
      return `Live 'kinloom sync' uses unknown '--kind' value '${kind}' (valid kinds: ${validKindsList}).`;
    }
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < SYNC_TITLE_MIN_LENGTH || trimmedTitle.length > SYNC_TITLE_MAX_LENGTH) {
      return `Live 'kinloom sync' '--title' must be ${SYNC_TITLE_MIN_LENGTH}-${SYNC_TITLE_MAX_LENGTH} characters (got ${trimmedTitle.length}).`;
    }
    return null;
  }

  return `Live 'kinloom sync' is missing required changeset flags. Pass '-m "<kind>: <title>"' or '--kind <kind> --title "<title>"' (valid kinds: ${validKindsList}), or '--dry-run' for read-only previews.`;
}

function parseAdminCountToken(raw) {
  const lower = raw.toLowerCase();
  if (NUMBER_WORDS.has(lower)) {
    return NUMBER_WORDS.get(lower);
  }
  const num = Number(raw);
  return Number.isInteger(num) ? num : null;
}

export function checkAdminRunbookParity(rootDir = DEFAULT_ROOT) {
  const adminDir = path.join(rootDir, 'docs', 'admin');
  if (!fs.existsSync(adminDir)) {
    return [];
  }

  const adminFiles = fs
    .readdirSync(adminDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => normalizePosix(path.join('docs', 'admin', entry.name)))
    .toSorted();

  const violations = [];

  // 1. Validate live `kinloom sync` examples across all docs/admin/*.md
  for (const relFile of adminFiles) {
    const content = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
    for (const cmd of extractAdminSyncCommands(content)) {
      const errorMessage = validateSyncChangesetCommand(cmd.command);
      if (errorMessage) {
        violations.push({
          rule: 'admin-sync-invalid-changeset',
          file: relFile,
          line: cmd.line,
          message: errorMessage,
        });
      }
    }
  }

  // 2. Verify `kinloom verify` invariant count and individual strict flags in docs/admin/operations.md
  const opsRelPath = 'docs/admin/operations.md';
  const opsAbsPath = path.join(rootDir, opsRelPath);
  const verifySpec = collectVerifyHelpSpec(rootDir);
  if (verifySpec && verifySpec.invariantCount > 0 && fs.existsSync(opsAbsPath)) {
    const opsLines = fs.readFileSync(opsAbsPath, 'utf8').split(/\r?\n/);
    let sectionStart = -1;
    let sectionEnd = opsLines.length;
    let activeFence = null;

    for (let i = 0; i < opsLines.length; i += 1) {
      const line = opsLines[i];
      if (activeFence) {
        if (isFenceClose(line, activeFence)) {
          activeFence = null;
        }
        continue;
      }
      const open = parseFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }
      if (sectionStart === -1) {
        if (/^###\s+.*kinloom verify\b/i.test(line)) {
          sectionStart = i;
        }
      } else if (/^#{2,3}\s+/.test(line)) {
        sectionEnd = i;
        break;
      }
    }

    if (sectionStart !== -1) {
      let numberedCount = 0;
      let sectionFence = null;
      const sectionTextLines = [];

      for (let i = sectionStart; i < sectionEnd; i += 1) {
        const line = opsLines[i];
        sectionTextLines.push(line);
        if (sectionFence) {
          if (isFenceClose(line, sectionFence)) {
            sectionFence = null;
          }
          continue;
        }
        const open = parseFenceOpen(line);
        if (open) {
          sectionFence = open;
          continue;
        }

        if (/^\s*\d+\.\s+/.test(line)) {
          numberedCount += 1;
        }

        const proseCountRe =
          /\b(?:all\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:archive\s+)?invariants?\b/gi;
        for (const m of line.matchAll(proseCountRe)) {
          const stated = parseAdminCountToken(m[1]);
          if (stated !== null && stated !== verifySpec.invariantCount) {
            violations.push({
              rule: 'admin-verify-invariant-count',
              file: opsRelPath,
              line: i + 1,
              message: `Stated 'kinloom verify' invariant count is ${stated}, but packages/cli/src/commands/ops/help.ts defines ${verifySpec.invariantCount} invariants.`,
            });
          }
        }
      }

      if (numberedCount !== verifySpec.invariantCount) {
        violations.push({
          rule: 'admin-verify-invariant-count',
          file: opsRelPath,
          line: sectionStart + 1,
          message: `Admin runbook lists ${numberedCount} 'kinloom verify' invariants, but packages/cli/src/commands/ops/help.ts defines ${verifySpec.invariantCount}.`,
        });
      }

      const sectionText = sectionTextLines.join('\n');
      for (const flag of verifySpec.strictFlags) {
        if (!sectionText.includes(flag)) {
          violations.push({
            rule: 'admin-verify-missing-strict-flag',
            file: opsRelPath,
            line: sectionStart + 1,
            message: `Admin runbook 'kinloom verify' section is missing strict flag '${flag}' defined in packages/cli/src/commands/ops/help.ts.`,
          });
        }
      }
    }
  }

  // 3. Verify core D1 migration count and latest filename in docs/admin/installation.md
  const installRelPath = 'docs/admin/installation.md';
  const installAbsPath = path.join(rootDir, installRelPath);
  const coreMigrations = collectCoreD1Migrations(rootDir);
  if (coreMigrations.length > 0 && fs.existsSync(installAbsPath)) {
    const expectedCount = coreMigrations.length;
    const latestMigration = coreMigrations[coreMigrations.length - 1];
    const installContent = fs.readFileSync(installAbsPath, 'utf8');
    const installLines = installContent.split(/\r?\n/);
    let reportedLatestMismatch = false;
    let firstMigrationLine = -1;

    for (let i = 0; i < installLines.length; i += 1) {
      const line = installLines[i];
      const lineNum = i + 1;

      if (firstMigrationLine === -1 && /0001_initial\.sql|Pending core migrations:/i.test(line)) {
        firstMigrationLine = lineNum;
      }

      const pendingMatch = /Pending core migrations:\s*(\d+)/i.exec(line);
      if (pendingMatch && Number(pendingMatch[1]) !== expectedCount) {
        violations.push({
          rule: 'admin-d1-migration-count',
          file: installRelPath,
          line: lineNum,
          message: `Stated pending core D1 migration count is ${pendingMatch[1]}, but packages/worker/migrations/ contains ${expectedCount} SQL migrations.`,
        });
      }

      const proseCountMatch = /\b(\d+)\s+core\s+(?:D1\s+)?migrations\b/i.exec(line);
      if (proseCountMatch && Number(proseCountMatch[1]) !== expectedCount) {
        violations.push({
          rule: 'admin-d1-migration-count',
          file: installRelPath,
          line: lineNum,
          message: `Stated core D1 migration count is ${proseCountMatch[1]}, but packages/worker/migrations/ contains ${expectedCount} SQL migrations.`,
        });
      }

      const rangeMatch = /0001_initial\.sql`?\s*(?:through|\.\.|to|-)\s*`?(\d+_[A-Za-z0-9_]+\.sql)\b/i.exec(
        line
      );
      if (rangeMatch && rangeMatch[1] !== latestMigration) {
        reportedLatestMismatch = true;
        violations.push({
          rule: 'admin-d1-migration-latest',
          file: installRelPath,
          line: lineNum,
          message: `Core D1 migration range ends at '${rangeMatch[1]}', but latest migration in packages/worker/migrations/ is '${latestMigration}'.`,
        });
      }
    }

    if (firstMigrationLine !== -1 && !reportedLatestMismatch && !installContent.includes(latestMigration)) {
      violations.push({
        rule: 'admin-d1-migration-latest',
        file: installRelPath,
        line: firstMigrationLine,
        message: `Admin installation runbook does not reference latest core D1 migration '${latestMigration}' from packages/worker/migrations/.`,
      });
    }
  }

  return violations;
}

function skipWhitespaceAndComments(source, startIdx) {
  let i = startIdx;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function advancePastInterfaceMember(body, startIdx) {
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let activeQuote = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = startIdx; i < body.length; i += 1) {
    const ch = body[i];
    const next = body[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (activeQuote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === activeQuote) {
        activeQuote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      activeQuote = ch;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === ';' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      return i + 1;
    }
  }
  return body.length;
}

export function extractExportedInterfaceMembers(source, interfaceName) {
  const needle = `export interface ${interfaceName}`;
  let searchFrom = 0;
  let openBrace = -1;

  while (searchFrom < source.length) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx === -1) {
      break;
    }
    const lineStart = source.lastIndexOf('\n', idx - 1) + 1;
    const prefix = source.slice(lineStart, idx);
    const afterChar = source[idx + needle.length];
    if (prefix.trim().length === 0 && !isIdentChar(afterChar)) {
      const braceIdx = source.indexOf('{', idx + needle.length);
      if (braceIdx !== -1) {
        openBrace = braceIdx;
      }
      break;
    }
    searchFrom = idx + needle.length;
  }

  if (openBrace === -1) {
    return [];
  }

  const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }

  const body = source.slice(openBrace + 1, closeBrace);
  const members = [];
  const seen = new Set();
  let i = 0;

  while (i < body.length) {
    i = skipWhitespaceAndComments(body, i);
    if (i >= body.length) {
      break;
    }
    if (body[i] === ';') {
      i += 1;
      continue;
    }

    let cursor = i;
    if (body.startsWith('readonly', cursor) && !isIdentChar(body[cursor + 8])) {
      const afterReadonly = skipWhitespaceAndComments(body, cursor + 8);
      if (afterReadonly < body.length && /[A-Za-z_$]/.test(body[afterReadonly])) {
        cursor = afterReadonly;
      }
    }

    const nameStart = cursor;
    while (cursor < body.length && isIdentChar(body[cursor])) {
      cursor += 1;
    }
    const memberName = body.slice(nameStart, cursor);
    cursor = skipWhitespaceAndComments(body, cursor);
    if (body[cursor] === '?') {
      cursor = skipWhitespaceAndComments(body, cursor + 1);
    }

    const delimiter = body[cursor];
    if (memberName.length > 0 && (delimiter === ':' || delimiter === '(' || delimiter === '<')) {
      if (!seen.has(memberName)) {
        seen.add(memberName);
        members.push(memberName);
      }
      i = advancePastInterfaceMember(body, cursor);
    } else {
      i = advancePastInterfaceMember(body, i + 1);
    }
  }

  return members;
}

function mentionsIdentifier(content, identifier) {
  if (!identifier) {
    return false;
  }
  let idx = content.indexOf(identifier);
  while (idx !== -1) {
    const before = idx > 0 ? content[idx - 1] : '';
    const after = idx + identifier.length < content.length ? content[idx + identifier.length] : '';
    if (!isIdentChar(before) && !isIdentChar(after)) {
      return true;
    }
    idx = content.indexOf(identifier, idx + 1);
  }
  return false;
}

export function collectServerPluginContractMembers(rootDir = DEFAULT_ROOT) {
  return SERVER_PLUGIN_CONTRACT_SOURCES.map((entry) => {
    const absPath = path.join(rootDir, entry.sourceFile);
    if (!fs.existsSync(absPath)) {
      return { ...entry, members: [] };
    }
    const source = fs.readFileSync(absPath, 'utf8');
    return {
      ...entry,
      members: extractExportedInterfaceMembers(source, entry.interfaceName),
    };
  });
}

export function checkServerPluginHookParity(
  rootDir = DEFAULT_ROOT,
  { referenceDoc = PLUGIN_REGISTRY_REFERENCE_DOC } = {}
) {
  const contracts = collectServerPluginContractMembers(rootDir);
  const activeContracts = contracts.filter((contract) => contract.members.length > 0);
  if (activeContracts.length === 0) {
    return [];
  }

  const absDocPath = path.join(rootDir, referenceDoc);
  if (!fs.existsSync(absDocPath)) {
    return [
      {
        rule: 'missing-server-plugin-hook-doc',
        file: referenceDoc,
        line: 1,
        message: `Canonical plugin reference doc '${referenceDoc}' is missing for server plugin hook parity verification.`,
      },
    ];
  }

  const docContent = fs.readFileSync(absDocPath, 'utf8');
  const violations = [];

  for (const contract of activeContracts) {
    for (const member of contract.members) {
      if (!mentionsIdentifier(docContent, member)) {
        violations.push({
          rule: 'missing-server-plugin-hook-member',
          file: referenceDoc,
          line: 1,
          message: `Canonical plugin reference '${referenceDoc}' does not document '${contract.interfaceName}.${member}' (defined in ${contract.sourceFile}).`,
        });
      }
    }
  }

  return violations;
}

const UI_PLUGIN_SLOTS_SOURCE = 'packages/ui/src/plugins/types.ts';
const UI_PLUGIN_SLOTS_INTERFACE = 'KinloomUiPluginSlots';
const UI_PLUGIN_SLOTS_PARITY_DOCS = [
  'docs/developers/plugin-api-reference.md',
  'docs/developers/plugin-authoring.md',
];
const UI_PLUGIN_SLOTS_COUNT_DOCS = [
  'docs/README.md',
  'docs/developers/plugin-api-reference.md',
  'docs/developers/plugin-authoring.md',
];
const UI_PLUGIN_SLOT_COUNT_RE =
  /\b(?:all|each\s+of\s+the)\s+(\d+)\s+(?:named\s+)?(?:UI\s+)?(?:plugin\s+)?slots?(?:\s+names?)?\b/gi;

export function collectUiPluginSlotNames(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, UI_PLUGIN_SLOTS_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  return extractExportedInterfaceMembers(source, UI_PLUGIN_SLOTS_INTERFACE);
}

export function checkUiPluginSlotParity(
  rootDir = DEFAULT_ROOT,
  { slotDocs = UI_PLUGIN_SLOTS_PARITY_DOCS, countDocs = UI_PLUGIN_SLOTS_COUNT_DOCS } = {}
) {
  const slotNames = collectUiPluginSlotNames(rootDir);
  if (slotNames.length === 0) {
    return [];
  }

  const violations = [];

  for (const docPath of slotDocs) {
    const absDocPath = path.join(rootDir, docPath);
    if (!fs.existsSync(absDocPath)) {
      violations.push({
        rule: 'missing-ui-plugin-slot-doc',
        file: docPath,
        line: 1,
        message: `Canonical plugin doc '${docPath}' is missing for UI plugin slot parity verification.`,
      });
      continue;
    }

    const docContent = fs.readFileSync(absDocPath, 'utf8');
    for (const slotName of slotNames) {
      if (!mentionsIdentifier(docContent, slotName)) {
        violations.push({
          rule: 'missing-ui-plugin-slot-member',
          file: docPath,
          line: 1,
          message: `Canonical plugin doc '${docPath}' does not document '${UI_PLUGIN_SLOTS_INTERFACE}.${slotName}' (defined in ${UI_PLUGIN_SLOTS_SOURCE}).`,
        });
      }
    }
  }

  for (const docPath of countDocs) {
    const absDocPath = path.join(rootDir, docPath);
    if (!fs.existsSync(absDocPath)) {
      continue;
    }

    const lines = fs.readFileSync(absDocPath, 'utf8').split(/\r?\n/);
    let activeFence = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (activeFence) {
        if (isFenceClose(line, activeFence)) {
          activeFence = null;
        }
        continue;
      }
      const open = parseFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }

      UI_PLUGIN_SLOT_COUNT_RE.lastIndex = 0;
      for (const match of line.matchAll(UI_PLUGIN_SLOT_COUNT_RE)) {
        const statedCount = Number.parseInt(match[1], 10);
        if (statedCount !== slotNames.length) {
          violations.push({
            rule: 'stale-ui-plugin-slot-count',
            file: docPath,
            line: i + 1,
            message: `Stated UI plugin slot count in '${docPath}' is ${statedCount}, but '${UI_PLUGIN_SLOTS_SOURCE}' defines ${slotNames.length} slots in ${UI_PLUGIN_SLOTS_INTERFACE}.`,
          });
        }
      }
    }
  }

  return violations;
}

const USER_ROLE_SCHEMA_SOURCE = 'packages/core/src/schemas/revisions.ts';
const SECURITY_HEADERS_SOURCE = 'packages/server/src/http/securityHeaders.ts';
const CORE_PACKAGE_JSON_SOURCE = 'packages/core/package.json';
const SERVER_ROUTER_SOURCE = 'packages/server/src/http/router.ts';
const USER_ROLE_PARITY_DOCS = ['docs/admin/access-and-privacy.md', 'SECURITY.md'];
const OG_SVG_ROUTE_PARITY_DOCS = ['SECURITY.md', 'docs/observability.md', 'docs/admin/access-and-privacy.md'];
const OG_PREVIEW_ENDPOINT_PARITY_DOCS = [
  'SECURITY.md',
  'docs/admin/access-and-privacy.md',
  'docs/onboarding-ux.md',
];
const OG_SVG_ROUTE_RE = /\/og\/[^\s`'"),;]+\.svg\b/i;
const OG_PREVIEW_ROUTE_RE = /\bGET\s+\/api\/og\/preview\b/;
const LEGACY_OG_SVG_REDIRECT_RE = /\blegacy\b/i;
const REDIRECT_QUALIFIER_RE = /\b(?:301|redirect(?:s|ed|ing)?)\b/i;

export function collectCoreMajorVersion(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, CORE_PACKAGE_JSON_SOURCE);
  if (!fs.existsSync(absPath)) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.version !== 'string') {
    return null;
  }
  const match = /^(\d+)\.\d+\.\d+/.exec(parsed.version.trim());
  if (!match) {
    return null;
  }
  return Number.parseInt(match[1], 10);
}

export function hasOgPreviewRouteRegistered(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, SERVER_ROUTER_SOURCE);
  if (!fs.existsSync(absPath)) {
    return false;
  }
  const source = stripJsComments(fs.readFileSync(absPath, 'utf8'));
  return /\bcreateOgPreviewRouteHandler\s*\(/.test(source);
}

function extractMarkdownSection(content, headingRe) {
  const lines = content.split(/\r?\n/);
  let activeFence = null;
  let sectionStartLine = null;
  const sectionLines = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (activeFence) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      activeFence = open;
      continue;
    }
    if (sectionStartLine === null) {
      if (headingRe.test(line)) {
        sectionStartLine = idx + 1;
      }
      continue;
    }
    if (/^##\s+/.test(line)) {
      break;
    }
    sectionLines.push({ lineNumber: idx + 1, text: line });
  }

  if (sectionStartLine === null) {
    return null;
  }
  return { startLine: sectionStartLine, lines: sectionLines };
}

export function collectUserRoles(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, USER_ROLE_SCHEMA_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  return extractExportedStringList(source, 'UserRoleSchema');
}

function extractExportedStringConstant(source, constName) {
  const re = new RegExp(`export\\s+const\\s+${constName}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`);
  const match = re.exec(source);
  if (!match) {
    return null;
  }
  return match[1] ?? match[2] ?? null;
}

function readQuotedStringLiteral(source, startIndex) {
  const quote = source[startIndex];
  if (quote !== "'" && quote !== '"') {
    return null;
  }
  let value = '';
  let i = startIndex + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      value += source[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value, endIndex: i + 1 };
    }
    value += ch;
    i += 1;
  }
  return null;
}

function extractBaseCspDirectives(source) {
  const declMatch = /\bconst\s+BASE_CSP_DIRECTIVES\s*=\s*\[/.exec(source);
  if (!declMatch) {
    return [];
  }
  const directives = [];
  let i = declMatch.index + declMatch[0].length;
  let arrayDepth = 1;
  let currentTuple = null;

  while (i < source.length && arrayDepth > 0) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? source.length : close + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const literal = readQuotedStringLiteral(source, i);
      if (!literal) {
        break;
      }
      if (arrayDepth === 2 && currentTuple !== null) {
        currentTuple.push(literal.value);
      }
      i = literal.endIndex;
      continue;
    }
    if (ch === '[') {
      arrayDepth += 1;
      if (arrayDepth === 2) {
        currentTuple = [];
      }
      i += 1;
      continue;
    }
    if (ch === ']') {
      if (arrayDepth === 2 && currentTuple && currentTuple.length >= 2) {
        directives.push([currentTuple[0], currentTuple[1]]);
      }
      if (arrayDepth === 2) {
        currentTuple = null;
      }
      arrayDepth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }

  return directives;
}

export function collectSecurityHeaderPolicies(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, SECURITY_HEADERS_SOURCE);
  if (!fs.existsSync(absPath)) {
    return null;
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const baseCspDirectives = extractBaseCspDirectives(source);
  const applicationCsp =
    baseCspDirectives.length > 0
      ? baseCspDirectives.map(([directive, value]) => `${directive} ${value}`).join('; ')
      : null;
  const objectSrcFromBase = baseCspDirectives.find(([directive]) => directive === 'object-src')?.[1] ?? null;
  const objectSrcMatch = /\[\s*['"]object-src['"]\s*,\s*(?:"([^"]+)"|'([^']+)')\s*\]/.exec(source);
  const objectSrc =
    objectSrcFromBase ?? (objectSrcMatch ? (objectSrcMatch[1] ?? objectSrcMatch[2] ?? null) : null);
  const mediaCsp = extractExportedStringConstant(source, 'MEDIA_CONTENT_SECURITY_POLICY');
  const pdfMediaCsp = extractExportedStringConstant(source, 'PDF_MEDIA_CONTENT_SECURITY_POLICY');
  const pdfFrameOptions = /['"]SAMEORIGIN['"]/.test(source) ? 'SAMEORIGIN' : null;
  return {
    applicationCsp,
    objectSrc,
    mediaCsp,
    pdfMediaCsp,
    pdfFrameOptions,
  };
}

export function checkSecurityAndAccessDocsParity(rootDir = DEFAULT_ROOT) {
  const violations = [];
  const roles = collectUserRoles(rootDir);
  const policies = collectSecurityHeaderPolicies(rootDir);
  const coreMajor = collectCoreMajorVersion(rootDir);
  const ogPreviewRegistered = hasOgPreviewRouteRegistered(rootDir);
  const contentCache = new Map();
  const reportedMissingDocs = new Set();

  function readDoc(relFile) {
    if (!contentCache.has(relFile)) {
      const absFile = path.join(rootDir, relFile);
      contentCache.set(relFile, fs.existsSync(absFile) ? fs.readFileSync(absFile, 'utf8') : null);
    }
    return contentCache.get(relFile);
  }

  if (roles.length > 0) {
    for (const relFile of USER_ROLE_PARITY_DOCS) {
      const content = readDoc(relFile);
      if (content === null) {
        reportedMissingDocs.add(relFile);
        violations.push({
          rule: 'missing-security-doc',
          file: relFile,
          line: 1,
          message: `Required access/security doc '${relFile}' is missing for UserRoleSchema parity verification.`,
        });
        continue;
      }
      for (const role of roles) {
        if (!mentionsToken(content, role)) {
          violations.push({
            rule: 'missing-user-role-doc',
            file: relFile,
            line: 1,
            message: `Doc '${relFile}' does not document UserRoleSchema role '${role}' (defined in ${USER_ROLE_SCHEMA_SOURCE}).`,
          });
        }
      }
    }
  }

  if (policies !== null) {
    if (policies.applicationCsp) {
      const accessPrivacyDoc = 'docs/admin/access-and-privacy.md';
      const accessPrivacyContent = readDoc(accessPrivacyDoc);
      if (accessPrivacyContent === null) {
        if (roles.length === 0) {
          violations.push({
            rule: 'missing-security-doc',
            file: accessPrivacyDoc,
            line: 1,
            message: `Required security doc '${accessPrivacyDoc}' is missing for Application CSP parity verification.`,
          });
        }
      } else {
        const lines = accessPrivacyContent.split(/\r?\n/);
        let activeFence = null;
        let applicationCspLine = null;
        let documentedApplicationCsp = null;
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx];
          if (activeFence) {
            if (isFenceClose(line, activeFence)) {
              activeFence = null;
            }
            continue;
          }
          const open = parseFenceOpen(line);
          if (open) {
            activeFence = open;
            continue;
          }
          const appCspMatch = /\*\*Application CSP:\*\*\s*`([^`]+)`/.exec(line);
          if (appCspMatch) {
            applicationCspLine = idx + 1;
            documentedApplicationCsp = appCspMatch[1];
            break;
          }
        }

        if (documentedApplicationCsp !== null) {
          if (documentedApplicationCsp !== policies.applicationCsp) {
            violations.push({
              rule: 'stale-security-header-doc',
              file: accessPrivacyDoc,
              line: applicationCspLine,
              message: `${accessPrivacyDoc} Application CSP does not match BASE_CSP_DIRECTIVES in ${SECURITY_HEADERS_SOURCE}. Expected '${policies.applicationCsp}'.`,
            });
          }
        } else if (!accessPrivacyContent.includes(policies.applicationCsp)) {
          violations.push({
            rule: 'stale-security-header-doc',
            file: accessPrivacyDoc,
            line: 1,
            message: `${accessPrivacyDoc} must document Application CSP '${policies.applicationCsp}' from ${SECURITY_HEADERS_SOURCE}.`,
          });
        }
      }
    }

    const securityContent = readDoc('SECURITY.md');
    if (securityContent === null) {
      reportedMissingDocs.add('SECURITY.md');
      violations.push({
        rule: 'missing-security-doc',
        file: 'SECURITY.md',
        line: 1,
        message: "Required security doc 'SECURITY.md' is missing for security header parity verification.",
      });
    } else {
      if (policies.objectSrc) {
        const expectedObjectSrc = `object-src ${policies.objectSrc}`;
        if (!securityContent.includes(expectedObjectSrc)) {
          violations.push({
            rule: 'stale-security-header-doc',
            file: 'SECURITY.md',
            line: 1,
            message: `SECURITY.md must document '${expectedObjectSrc}' to match ${SECURITY_HEADERS_SOURCE}.`,
          });
        }

        const lines = securityContent.split(/\r?\n/);
        let activeFence = null;
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx];
          if (activeFence) {
            if (isFenceClose(line, activeFence)) {
              activeFence = null;
            }
            continue;
          }
          const open = parseFenceOpen(line);
          if (open) {
            activeFence = open;
            continue;
          }
          const objectSrcDirectiveRe = /\bobject-src\s+('[^']+'|[A-Za-z0-9:*./-]+)/g;
          let match;
          while ((match = objectSrcDirectiveRe.exec(line)) !== null) {
            const documentedValue = match[1];
            if (documentedValue !== policies.objectSrc) {
              violations.push({
                rule: 'stale-security-header-doc',
                file: 'SECURITY.md',
                line: idx + 1,
                message: `SECURITY.md states 'object-src ${documentedValue}', but ${SECURITY_HEADERS_SOURCE} sets '${expectedObjectSrc}'.`,
              });
            }
          }
        }
      }

      if (policies.mediaCsp && !securityContent.includes(policies.mediaCsp)) {
        violations.push({
          rule: 'stale-security-header-doc',
          file: 'SECURITY.md',
          line: 1,
          message: `SECURITY.md must document media CSP '${policies.mediaCsp}' from ${SECURITY_HEADERS_SOURCE}.`,
        });
      }

      if (policies.pdfMediaCsp && !securityContent.includes(policies.pdfMediaCsp)) {
        violations.push({
          rule: 'stale-security-header-doc',
          file: 'SECURITY.md',
          line: 1,
          message: `SECURITY.md must document PDF media CSP exception '${policies.pdfMediaCsp}' from ${SECURITY_HEADERS_SOURCE}.`,
        });
      }

      if (policies.pdfFrameOptions && !mentionsToken(securityContent, policies.pdfFrameOptions)) {
        violations.push({
          rule: 'stale-security-header-doc',
          file: 'SECURITY.md',
          line: 1,
          message: `SECURITY.md must document PDF framing header '${policies.pdfFrameOptions}' from ${SECURITY_HEADERS_SOURCE}.`,
        });
      }
    }
  }

  if (coreMajor !== null) {
    const securityContent = readDoc('SECURITY.md');
    if (securityContent === null) {
      if (!reportedMissingDocs.has('SECURITY.md')) {
        reportedMissingDocs.add('SECURITY.md');
        violations.push({
          rule: 'missing-security-doc',
          file: 'SECURITY.md',
          line: 1,
          message: `Required security doc 'SECURITY.md' is missing for supported release-line parity verification (expected '${coreMajor}.x' from ${CORE_PACKAGE_JSON_SOURCE}).`,
        });
      }
    } else {
      const expectedReleaseLine = `${coreMajor}.x`;
      const section = extractMarkdownSection(securityContent, /^##\s+Supported versions\b/i);
      if (section === null) {
        violations.push({
          rule: 'stale-security-supported-version',
          file: 'SECURITY.md',
          line: 1,
          message: `SECURITY.md must include a '## Supported versions' section documenting the current '${expectedReleaseLine}' release line from ${CORE_PACKAGE_JSON_SOURCE}.`,
        });
      } else {
        const tableRows = [];
        const proseLines = [];
        for (const entry of section.lines) {
          const trimmed = entry.text.trim();
          if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
            const cells = trimmed
              .slice(1, -1)
              .split('|')
              .map((cell) => cell.trim());
            const isSeparator = cells.every((cell) => /^:?-{2,}:?$/.test(cell));
            const isHeader =
              cells.length >= 2 && /^version$/i.test(cells[0]) && /^supported$/i.test(cells[1]);
            if (!isSeparator && !isHeader && cells.length >= 2) {
              tableRows.push({
                lineNumber: entry.lineNumber,
                versionCell: cells[0],
                supportedCell: cells[1],
              });
            }
          } else if (trimmed.length > 0) {
            proseLines.push(entry);
          }
        }

        const expectedLineRe = new RegExp(`(?:^|[^0-9])${coreMajor}\\.x\\b`);
        let hasSupportedExpectedLine = false;

        if (tableRows.length > 0) {
          for (const row of tableRows) {
            if (/\byes\b/i.test(row.supportedCell)) {
              if (expectedLineRe.test(row.versionCell)) {
                hasSupportedExpectedLine = true;
              } else {
                const otherMatch = /(?:^|[^0-9])(\d+)\.x\b/.exec(row.versionCell);
                if (otherMatch && Number.parseInt(otherMatch[1], 10) !== coreMajor) {
                  violations.push({
                    rule: 'stale-security-supported-version',
                    file: 'SECURITY.md',
                    line: row.lineNumber,
                    message: `SECURITY.md marks '${otherMatch[1]}.x' as supported, but ${CORE_PACKAGE_JSON_SOURCE} is on the '${expectedReleaseLine}' release line.`,
                  });
                }
              }
            }
          }
        } else {
          hasSupportedExpectedLine = proseLines.some((entry) => expectedLineRe.test(entry.text));
        }

        for (const entry of proseLines) {
          const activeClaimRe = /\b(?:current|latest)\s+`?(\d+)\.x`?/gi;
          let match;
          while ((match = activeClaimRe.exec(entry.text)) !== null) {
            const claimedMajor = Number.parseInt(match[1], 10);
            if (claimedMajor !== coreMajor) {
              violations.push({
                rule: 'stale-security-supported-version',
                file: 'SECURITY.md',
                line: entry.lineNumber,
                message: `SECURITY.md references '${claimedMajor}.x' as the active release line, but ${CORE_PACKAGE_JSON_SOURCE} is on '${expectedReleaseLine}'.`,
              });
            }
          }
        }

        if (!hasSupportedExpectedLine) {
          violations.push({
            rule: 'stale-security-supported-version',
            file: 'SECURITY.md',
            line: section.startLine,
            message: `SECURITY.md '## Supported versions' must mark '${expectedReleaseLine}' as supported to match ${CORE_PACKAGE_JSON_SOURCE}.`,
          });
        }
      }
    }
  }

  if (ogPreviewRegistered) {
    for (const relFile of OG_PREVIEW_ENDPOINT_PARITY_DOCS) {
      const content = readDoc(relFile);
      if (content === null) {
        if (!reportedMissingDocs.has(relFile)) {
          reportedMissingDocs.add(relFile);
          violations.push({
            rule: 'missing-security-doc',
            file: relFile,
            line: 1,
            message: `Required doc '${relFile}' is missing for GET /api/og/preview parity verification (${SERVER_ROUTER_SOURCE} registers createOgPreviewRouteHandler).`,
          });
        }
        continue;
      }
      if (!OG_PREVIEW_ROUTE_RE.test(content)) {
        violations.push({
          rule: 'missing-og-preview-doc',
          file: relFile,
          line: 1,
          message: `Doc '${relFile}' must document 'GET /api/og/preview' while ${SERVER_ROUTER_SOURCE} registers createOgPreviewRouteHandler.`,
        });
      }
    }
  }

  for (const relFile of OG_SVG_ROUTE_PARITY_DOCS) {
    const content = readDoc(relFile);
    if (content === null) {
      continue;
    }
    const lines = content.split(/\r?\n/);
    let activeFence = null;
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (activeFence) {
        if (isFenceClose(line, activeFence)) {
          activeFence = null;
        }
        continue;
      }
      const open = parseFenceOpen(line);
      if (open) {
        activeFence = open;
        continue;
      }
      if (OG_SVG_ROUTE_RE.test(line)) {
        const isQualifiedLegacyRedirect =
          LEGACY_OG_SVG_REDIRECT_RE.test(line) && REDIRECT_QUALIFIER_RE.test(line);
        if (!isQualifiedLegacyRedirect) {
          violations.push({
            rule: 'stale-og-svg-route',
            file: relFile,
            line: idx + 1,
            message: `Doc '${relFile}' lists a stale '/og/*.svg' route without qualifying it as a legacy 301 redirect. Use '/og/person/:id.png' as the canonical route.`,
          });
        }
      }
    }
  }

  return violations;
}

function stripLeadingComments(text) {
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) {
      i += 1;
    }
    if (text[i] === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    break;
  }
  return text.slice(i).trim();
}

function splitTopLevelObjectEntries(block) {
  const entries = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let activeQuote = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i];
    const next = block[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (activeQuote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === activeQuote) {
        activeQuote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      activeQuote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      const piece = stripLeadingComments(block.slice(start, i));
      if (piece.length > 0) {
        entries.push(piece);
      }
      start = i + 1;
    }
  }

  const tail = stripLeadingComments(block.slice(start));
  if (tail.length > 0) {
    entries.push(tail);
  }
  return entries;
}

function parseZodObjectEntries(source, schemaName) {
  const declRe = new RegExp(`\\bexport\\s+const\\s+${schemaName}\\s*=\\s*z\\.object\\s*\\(\\s*\\{`);
  const match = declRe.exec(source);
  if (!match) {
    return [];
  }
  const openBrace = match.index + match[0].length - 1;
  const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }
  const block = source.slice(openBrace + 1, closeBrace);
  const rawEntries = splitTopLevelObjectEntries(block);
  const parsed = [];

  for (const raw of rawEntries) {
    const propMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*([\s\S]+)$/.exec(raw);
    if (!propMatch) {
      continue;
    }
    const name = propMatch[1];
    const expr = propMatch[2].trim();
    const boolDefaultMatch = /\bz\.boolean\s*\(\s*\)\s*\.default\s*\(\s*(true|false)\s*\)/.exec(expr);
    const booleanDefault = boolDefaultMatch ? boolDefaultMatch[1] === 'true' : undefined;
    const refSchemaMatch = /^([A-Za-z_$][A-Za-z0-9_$]*Schema)\b/.exec(expr);
    const referencedSchema = refSchemaMatch ? refSchemaMatch[1] : null;
    parsed.push({ name, expr, booleanDefault, referencedSchema });
  }

  return parsed;
}

export function collectSiteConfigSchemaInventory(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, SITE_CONFIG_SCHEMA_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const topEntries = parseZodObjectEntries(source, 'KinloomSiteConfigSchema');
  const inventory = [];

  for (const entry of topEntries) {
    if (entry.referencedSchema) {
      const nestedEntries = parseZodObjectEntries(source, entry.referencedSchema);
      if (nestedEntries.length > 0) {
        for (const nested of nestedEntries) {
          inventory.push({
            key: `${entry.name}.${nested.name}`,
            booleanDefault: nested.booleanDefault,
          });
        }
        continue;
      }
    }
    inventory.push({
      key: entry.name,
      booleanDefault: entry.booleanDefault,
    });
  }

  return inventory;
}

export function collectWorkerEnvProperties(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, WORKER_ENV_TYPES_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const source = fs.readFileSync(absPath, 'utf8');
  const match = /\bexport\s+interface\s+KinloomWorkerEnv\s*\{/.exec(source);
  if (!match) {
    return [];
  }
  const openBrace = match.index + match[0].length - 1;
  const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }
  const block = source.slice(openBrace + 1, closeBrace);
  const props = [];
  const seen = new Set();

  for (const rawLine of block.split(/\r?\n/)) {
    const cleaned = stripLeadingComments(rawLine);
    const propMatch = /^(?:readonly\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\??\s*:/.exec(cleaned);
    if (propMatch) {
      const name = propMatch[1];
      if (!seen.has(name)) {
        seen.add(name);
        props.push(name);
      }
    }
  }

  return props;
}

function splitMarkdownTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (inner[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += inner[i];
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownTableSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function extractAdminConfigTableEntries(content) {
  const lines = content.split(/\r?\n/);
  const entries = new Map();
  let fence = null;
  let configSectionLine = 1;
  let workerSectionLine = 1;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      fence = open;
      continue;
    }

    if (/^##\s+`kinloom\.config\.yaml`\s+reference\b/i.test(line)) {
      configSectionLine = idx + 1;
      continue;
    }
    if (/^##\s+Cloudflare Worker bindings and environment variables\b/i.test(line)) {
      workerSectionLine = idx + 1;
      continue;
    }

    const cells = splitMarkdownTableCells(line);
    if (!cells || cells.length < 3 || isMarkdownTableSeparator(cells)) {
      continue;
    }
    const keyTokens = extractInlineBacktickTokens(cells[0]);
    if (keyTokens.length === 0) {
      continue;
    }
    const rawKey = keyTokens[0];
    const normalizedKey = rawKey.endsWith('[]') ? rawKey.slice(0, -2) : rawKey;
    if (!entries.has(normalizedKey)) {
      entries.set(normalizedKey, {
        line: idx + 1,
        rawKey,
        cells,
      });
    }
  }

  return { entries, configSectionLine, workerSectionLine };
}

const OG_PATH_AND_CACHE_SOURCE = 'packages/server/src/http/routes/og/ogPathAndCache.ts';
const LIGHTBOX_DEEP_LINK_SOURCE = 'packages/core/src/lightboxDeepLink.ts';

function resolveLightboxCalloutQueryParam(rootDir) {
  const absPath = path.join(rootDir, LIGHTBOX_DEEP_LINK_SOURCE);
  if (!fs.existsSync(absPath)) {
    return 'callout';
  }
  const cleaned = stripJsComments(fs.readFileSync(absPath, 'utf8'));
  const match = /LIGHTBOX_CALLOUT_QUERY_PARAM[ \t]*=[ \t]*['"]([A-Za-z0-9_-]+)['"]/.exec(cleaned);
  return match ? match[1] : 'callout';
}

function dynamicOgKindToRoutePath(kind) {
  if (kind === 'person' || kind === 'place' || kind === 'media') {
    return `/og/${kind}/:id.png`;
  }
  if (kind === 'story' || kind === 'recipe') {
    return `/og/${kind}/:slug.png`;
  }
  return `/og/${kind}.png`;
}

export function collectParameterizedDynamicOgRoutes(rootDir = DEFAULT_ROOT) {
  const absPath = path.join(rootDir, OG_PATH_AND_CACHE_SOURCE);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const cleaned = stripJsComments(fs.readFileSync(absPath, 'utf8'));
  const fnIdx = cleaned.indexOf('function computeNormalizedOgQueryHash(');
  if (fnIdx === -1) {
    return [];
  }
  const openParen = cleaned.indexOf('(', fnIdx);
  const closeParen = findMatchingDelimiter(cleaned, openParen, '(', ')');
  if (closeParen === -1) {
    return [];
  }
  const openBrace = cleaned.indexOf('{', closeParen);
  if (openBrace === -1) {
    return [];
  }
  const closeBrace = findMatchingDelimiter(cleaned, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }

  const fnBody = cleaned.slice(openBrace + 1, closeBrace);
  const lightboxCalloutParam = resolveLightboxCalloutQueryParam(rootDir);
  const routes = [];
  const kindRe = /\bkind === ['"]([a-z0-9_-]+)['"]/g;

  for (let match = kindRe.exec(fnBody); match !== null; match = kindRe.exec(fnBody)) {
    const kind = match[1];
    const branchOpen = fnBody.indexOf('{', match.index + match[0].length);
    if (branchOpen === -1) {
      continue;
    }
    const branchClose = findMatchingDelimiter(fnBody, branchOpen, '{', '}');
    if (branchClose === -1) {
      continue;
    }
    const branchBody = fnBody.slice(branchOpen + 1, branchClose);
    const params = [];
    const seen = new Set();
    let pushIdx = branchBody.indexOf('entries.push([');
    while (pushIdx !== -1) {
      const tupleStart = pushIdx + 'entries.push(['.length;
      const commaIdx = branchBody.indexOf(',', tupleStart);
      if (commaIdx !== -1) {
        const rawKey = branchBody.slice(tupleStart, commaIdx).trim();
        let paramName = null;
        if (
          (rawKey.startsWith("'") && rawKey.endsWith("'")) ||
          (rawKey.startsWith('"') && rawKey.endsWith('"'))
        ) {
          paramName = rawKey.slice(1, -1);
        } else if (rawKey === 'LIGHTBOX_CALLOUT_QUERY_PARAM') {
          paramName = lightboxCalloutParam;
        }
        if (paramName && !seen.has(paramName)) {
          seen.add(paramName);
          params.push(paramName);
        }
      }
      pushIdx = branchBody.indexOf('entries.push([', tupleStart);
    }
    if (params.length > 0) {
      routes.push({
        kind,
        routePath: dynamicOgKindToRoutePath(kind),
        params,
      });
    }
  }

  return routes;
}

function extractDocumentedParameterizedOgRoutes(descriptionCell) {
  const tokens = extractInlineBacktickTokens(descriptionCell);
  const routes = new Map();
  for (const token of tokens) {
    if (!token.startsWith('/og/')) {
      continue;
    }
    const qIdx = token.indexOf('?');
    if (qIdx === -1) {
      continue;
    }
    const routePath = token.slice(0, qIdx);
    const query = token.slice(qIdx + 1);
    let paramSet = routes.get(routePath);
    if (!paramSet) {
      paramSet = new Set();
      routes.set(routePath, paramSet);
    }
    for (const segment of query.split('&')) {
      const eqIdx = segment.indexOf('=');
      const paramName = (eqIdx === -1 ? segment : segment.slice(0, eqIdx)).trim();
      if (paramName) {
        paramSet.add(paramName);
      }
    }
  }
  return routes;
}

export function checkAdminConfigParity(rootDir = DEFAULT_ROOT) {
  const siteConfigEntries = collectSiteConfigSchemaInventory(rootDir);
  const workerEnvProps = collectWorkerEnvProperties(rootDir);
  const dynamicOgRoutes = collectParameterizedDynamicOgRoutes(rootDir);
  if (siteConfigEntries.length === 0 && workerEnvProps.length === 0 && dynamicOgRoutes.length === 0) {
    return [];
  }

  const docAbsPath = path.join(rootDir, ADMIN_CONFIG_REFERENCE_DOC);
  if (!fs.existsSync(docAbsPath)) {
    return [
      {
        rule: 'missing-admin-config-doc',
        file: ADMIN_CONFIG_REFERENCE_DOC,
        line: 1,
        message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' is missing.`,
      },
    ];
  }

  const content = fs.readFileSync(docAbsPath, 'utf8');
  const { entries, configSectionLine, workerSectionLine } = extractAdminConfigTableEntries(content);
  const violations = [];

  for (const item of siteConfigEntries) {
    const documented = entries.get(item.key);
    if (!documented) {
      violations.push({
        rule: 'missing-site-config-key-doc',
        file: ADMIN_CONFIG_REFERENCE_DOC,
        line: configSectionLine,
        message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' does not document KinloomSiteConfigSchema key '${item.key}' (${SITE_CONFIG_SCHEMA_SOURCE}).`,
      });
      continue;
    }

    if (item.booleanDefault !== undefined) {
      const defaultCell = documented.cells[2] ?? '';
      const defaultMatch = /\bdefault\s+`?(true|false)`?\b/i.exec(defaultCell);
      const documentedBool = defaultMatch ? defaultMatch[1].toLowerCase() === 'true' : null;
      if (documentedBool !== item.booleanDefault) {
        violations.push({
          rule: 'mismatched-config-default-doc',
          file: ADMIN_CONFIG_REFERENCE_DOC,
          line: documented.line,
          message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' documents '${item.key}' with '${defaultCell}', but '${SITE_CONFIG_SCHEMA_SOURCE}' defaults it to '${item.booleanDefault}'.`,
        });
      }
    }
  }

  for (const envName of workerEnvProps) {
    if (!entries.has(envName)) {
      violations.push({
        rule: 'missing-worker-env-doc',
        file: ADMIN_CONFIG_REFERENCE_DOC,
        line: workerSectionLine,
        message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' does not document KinloomWorkerEnv property '${envName}' (${WORKER_ENV_TYPES_SOURCE}).`,
      });
    }
  }

  if (dynamicOgRoutes.length > 0) {
    const dynamicOgDoc = entries.get('brand.dynamicOg');
    if (!dynamicOgDoc) {
      for (const route of dynamicOgRoutes) {
        const expectedPattern = `${route.routePath}?${route.params.map((p) => `${p}=`).join('&')}`;
        violations.push({
          rule: 'missing-dynamic-og-route-doc',
          file: ADMIN_CONFIG_REFERENCE_DOC,
          line: configSectionLine,
          message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' does not document parameterized dynamic Open Graph route '${expectedPattern}' (${OG_PATH_AND_CACHE_SOURCE}).`,
        });
      }
    } else {
      const documentedRoutes = extractDocumentedParameterizedOgRoutes(dynamicOgDoc.cells[3] ?? '');
      for (const route of dynamicOgRoutes) {
        const documentedParams = documentedRoutes.get(route.routePath);
        const missingParams = route.params.filter((param) => !documentedParams?.has(param));
        if (missingParams.length > 0) {
          const expectedPattern = `${route.routePath}?${route.params.map((p) => `${p}=`).join('&')}`;
          violations.push({
            rule: 'missing-dynamic-og-route-doc',
            file: ADMIN_CONFIG_REFERENCE_DOC,
            line: dynamicOgDoc.line,
            message: `Admin configuration reference '${ADMIN_CONFIG_REFERENCE_DOC}' is missing parameterized dynamic Open Graph route documentation for '${expectedPattern}' (missing query param(s): ${missingParams.join(', ')}; source: ${OG_PATH_AND_CACHE_SOURCE}).`,
          });
        }
      }
    }
  }

  return violations;
}

const CLI_LIVE_UTILITY_SOURCE = 'packages/cli/src/cli/liveAndUtilityCommands.ts';
const CLI_SYNTHETIC_PROBE_SOURCE = 'packages/cli/src/plugins/syntheticProbe.ts';
const CLI_SCREENSHOTS_SOURCE = 'packages/cli/src/cli/screenshotsCommand.ts';
const STARTER_AGENTS_DOC = 'templates/starter/AGENTS.md';
const OBSERVABILITY_DOC = 'docs/observability.md';
const UI_SCREENSHOTS_DOC = 'docs/ui-screenshots.md';

function extractSafeParseArgsOptionKeys(source, functionName) {
  const cleaned = stripJsComments(source);
  const fnRe = new RegExp(`\\bfunction\\s+${functionName}\\s*\\(`);
  const fnMatch = fnRe.exec(cleaned);
  if (!fnMatch) {
    return [];
  }
  const rest = cleaned.slice(fnMatch.index);
  const nextFnRe = /\n(?:export\s+)?(?:async\s+)?function\s+/;
  const nextFnMatch = nextFnRe.exec(rest.slice(fnMatch[0].length));
  const fnSlice = nextFnMatch ? rest.slice(0, fnMatch[0].length + nextFnMatch.index) : rest;

  const parseIdx = fnSlice.indexOf('safeParseArgs(');
  if (parseIdx === -1) {
    return [];
  }
  const openParen = parseIdx + 'safeParseArgs'.length;
  const closeParen = findMatchingDelimiter(fnSlice, openParen, '(', ')');
  if (closeParen === -1) {
    return [];
  }
  const callBody = fnSlice.slice(openParen + 1, closeParen);
  const optionsMatch = /\boptions\s*:\s*\{/.exec(callBody);
  if (!optionsMatch) {
    return [];
  }
  const openBrace = optionsMatch.index + optionsMatch[0].length - 1;
  const closeBrace = findMatchingDelimiter(callBody, openBrace, '{', '}');
  if (closeBrace === -1) {
    return [];
  }
  const optionsBlock = callBody.slice(openBrace + 1, closeBrace);
  const entries = splitTopLevelObjectEntries(optionsBlock);
  const keys = [];
  const seen = new Set();

  for (const entry of entries) {
    const keyMatch = /^(?:(['"])([A-Za-z0-9-]+)\1|([A-Za-z_$][A-Za-z0-9_$]*))\s*:/.exec(entry);
    if (!keyMatch) {
      continue;
    }
    const key = keyMatch[2] ?? keyMatch[3];
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }

  return keys;
}

export function collectCliFlagInventory(rootDir = DEFAULT_ROOT) {
  const readFlags = (relSource, fnName) => {
    const absPath = path.join(rootDir, relSource);
    if (!fs.existsSync(absPath)) {
      return [];
    }
    return extractSafeParseArgsOptionKeys(fs.readFileSync(absPath, 'utf8'), fnName);
  };

  return {
    verifyLive: readFlags(CLI_LIVE_UTILITY_SOURCE, 'runVerifyLive'),
    probe: readFlags(CLI_SYNTHETIC_PROBE_SOURCE, 'parseProbeCommandArgs'),
    screenshots: readFlags(CLI_SCREENSHOTS_SOURCE, 'runScreenshots'),
  };
}

function extractCommandFlagsFromSnippet(snippet, subcommand) {
  const marker = `kinloom ${subcommand}`;
  const flags = [];
  let searchFrom = 0;

  while (searchFrom < snippet.length) {
    const idx = snippet.indexOf(marker, searchFrom);
    if (idx === -1) {
      break;
    }
    const afterStart = idx + marker.length;
    if (afterStart < snippet.length && !/\s/.test(snippet[afterStart])) {
      searchFrom = afterStart;
      continue;
    }
    const tail = snippet.slice(afterStart);
    const stopIdx = tail.search(/(?:&&|\|\||[;|])/);
    const cmdArgs = stopIdx === -1 ? tail : tail.slice(0, stopIdx);
    const flagRe = /(?:^|\s)--([a-z0-9][a-z0-9-]*)(?==|\s|$)/g;
    let match = flagRe.exec(cmdArgs);
    while (match !== null) {
      flags.push(match[1]);
      match = flagRe.exec(cmdArgs);
    }
    searchFrom = afterStart + (stopIdx === -1 ? tail.length : stopIdx);
  }

  return flags;
}

function extractMarkdownSectionTableFlags(content, sectionHeadingRe) {
  const lines = content.split(/\r?\n/);
  let fence = null;
  let inSection = false;
  let sectionLine = 1;
  const flags = new Set();

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (fence) {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = parseFenceOpen(line);
    if (open) {
      fence = open;
      continue;
    }

    if (!inSection) {
      if (sectionHeadingRe.test(line)) {
        inSection = true;
        sectionLine = idx + 1;
      }
      continue;
    }

    if (/^#{1,6}\s+/.test(line)) {
      break;
    }

    const cells = splitMarkdownTableCells(line);
    if (!cells || cells.length < 2 || isMarkdownTableSeparator(cells)) {
      continue;
    }
    const tokens = extractInlineBacktickTokens(cells[0]);
    for (const token of tokens) {
      const flagMatch = /^--([a-z0-9][a-z0-9-]*)(?:\s|$)/.exec(token.trim());
      if (flagMatch) {
        flags.add(flagMatch[1]);
      }
    }
  }

  return { sectionLine, flags };
}

export function checkCliFlagParity(rootDir = DEFAULT_ROOT) {
  const inventory = collectCliFlagInventory(rootDir);
  const violations = [];

  if (inventory.verifyLive.length > 0) {
    const validVerifyLiveFlags = new Set([...inventory.verifyLive, 'help']);
    const starterAbsPath = path.join(rootDir, STARTER_AGENTS_DOC);
    if (!fs.existsSync(starterAbsPath)) {
      violations.push({
        rule: 'missing-cli-flag-doc-file',
        file: STARTER_AGENTS_DOC,
        line: 1,
        message: `Starter playbook '${STARTER_AGENTS_DOC}' is missing for CLI flag parity verification.`,
      });
    } else {
      const lines = fs.readFileSync(starterAbsPath, 'utf8').split(/\r?\n/);
      let fence = null;
      let inVerifyLiveContinuation = false;

      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        if (fence) {
          if (isFenceClose(line, fence)) {
            fence = null;
            inVerifyLiveContinuation = false;
            continue;
          }
          const flags = inVerifyLiveContinuation
            ? extractCommandFlagsFromSnippet(`kinloom verify-live ${line}`, 'verify-live')
            : extractCommandFlagsFromSnippet(line, 'verify-live');
          for (const flag of flags) {
            if (!validVerifyLiveFlags.has(flag)) {
              violations.push({
                rule: 'unknown-cli-flag-doc',
                file: STARTER_AGENTS_DOC,
                line: idx + 1,
                message: `Starter playbook '${STARTER_AGENTS_DOC}' passes unknown flag '--${flag}' to 'kinloom verify-live' (${CLI_LIVE_UTILITY_SOURCE}).`,
              });
            }
          }
          const startsVerifyLive = line.includes('kinloom verify-live');
          inVerifyLiveContinuation =
            (inVerifyLiveContinuation || startsVerifyLive) && line.trimEnd().endsWith('\\');
          continue;
        }
        const open = parseFenceOpen(line);
        if (open) {
          fence = open;
          inVerifyLiveContinuation = false;
          continue;
        }

        const inlineSnippets = extractInlineBacktickTokens(line);
        for (const snippet of inlineSnippets) {
          const flags = extractCommandFlagsFromSnippet(snippet, 'verify-live');
          for (const flag of flags) {
            if (!validVerifyLiveFlags.has(flag)) {
              violations.push({
                rule: 'unknown-cli-flag-doc',
                file: STARTER_AGENTS_DOC,
                line: idx + 1,
                message: `Starter playbook '${STARTER_AGENTS_DOC}' passes unknown flag '--${flag}' to 'kinloom verify-live' (${CLI_LIVE_UTILITY_SOURCE}).`,
              });
            }
          }
        }
      }
    }
  }

  const tableChecks = [
    {
      command: 'kinloom probe',
      flags: inventory.probe,
      source: CLI_SYNTHETIC_PROBE_SOURCE,
      doc: OBSERVABILITY_DOC,
      sectionHeadingRe: /^###\s+Synthetic probe options and CLI flags\b/i,
    },
    {
      command: 'kinloom screenshots',
      flags: inventory.screenshots,
      source: CLI_SCREENSHOTS_SOURCE,
      doc: UI_SCREENSHOTS_DOC,
      sectionHeadingRe: /^##\s+CLI options\b/i,
    },
  ];

  for (const spec of tableChecks) {
    if (spec.flags.length === 0) {
      continue;
    }
    const docAbsPath = path.join(rootDir, spec.doc);
    if (!fs.existsSync(docAbsPath)) {
      violations.push({
        rule: 'missing-cli-flag-doc-file',
        file: spec.doc,
        line: 1,
        message: `Guide '${spec.doc}' is missing for '${spec.command}' flag parity verification.`,
      });
      continue;
    }
    const content = fs.readFileSync(docAbsPath, 'utf8');
    const { sectionLine, flags: documentedFlags } = extractMarkdownSectionTableFlags(
      content,
      spec.sectionHeadingRe
    );
    for (const flag of spec.flags) {
      if (!documentedFlags.has(flag)) {
        violations.push({
          rule: 'missing-cli-flag-doc',
          file: spec.doc,
          line: sectionLine,
          message: `Guide '${spec.doc}' does not document '${spec.command}' flag '--${flag}' (${spec.source}).`,
        });
      }
    }
  }

  return violations;
}

const FEED_ACCESS_PRIVACY_DOC = 'docs/admin/access-and-privacy.md';
const INSTALLATION_DOC = 'docs/admin/installation.md';
const PODCAST_FEEDS_DOC = 'docs/podcast-feeds.md';
const PRERENDER_STATIC_SOURCE = 'packages/cli/src/commands/prerenderStatic.ts';
const KINLOOM_APP_SOURCE = 'packages/ui/src/KinloomApp.tsx';
const CORE_SEO_SOURCE = 'packages/core/src/seo.ts';

const STATIC_FEED_OUTPUT_RE = /path\.join\(\s*distDir\s*,\s*['"]([a-z0-9._-]+\.(?:ics|xml))['"]\s*\)/g;
const STATIC_PODCAST_HTML_RE = /path\.join\(\s*distDir\s*,\s*['"]podcast['"]\s*,\s*['"]index\.html['"]\s*\)/;
const STATIC_PODCAST_OG_RE = /path\.join\(\s*distDir\s*,\s*['"]og['"]\s*,\s*['"]podcast\.png['"]\s*\)/;
const REMOVED_PODCAST_SHARE_HELPERS = ['buildNarrativeAudioShareUrl', 'buildPodcastShowcaseUrl'];
const EXPORTED_PODCAST_JSONLD_RE = /\bexport\s+function\s+buildPodcastSeriesJsonLd\b/;
const PODCAST_ROUTE_DOC_RE = /(?:^|[^A-Za-z0-9_/.-])\/podcast(?=$|[^A-Za-z0-9_/-])/;

function collectStaticFeedOutputs(rootDir) {
  const sourcePath = path.join(rootDir, PRERENDER_STATIC_SOURCE);
  if (!fs.existsSync(sourcePath)) {
    return [];
  }
  const source = stripJsComments(fs.readFileSync(sourcePath, 'utf8'));
  const outputs = new Set();
  for (const match of source.matchAll(STATIC_FEED_OUTPUT_RE)) {
    const filename = match[1];
    if (filename && filename !== 'sitemap.xml') {
      outputs.add(filename);
    }
  }
  return [...outputs].sort();
}

function collectStaticPodcastPrerenderOutputs(rootDir) {
  const sourcePath = path.join(rootDir, PRERENDER_STATIC_SOURCE);
  if (!fs.existsSync(sourcePath)) {
    return [];
  }
  const source = stripJsComments(fs.readFileSync(sourcePath, 'utf8'));
  const outputs = [];
  if (STATIC_PODCAST_HTML_RE.test(source)) {
    outputs.push('dist/podcast/index.html');
  }
  if (STATIC_PODCAST_OG_RE.test(source)) {
    outputs.push('dist/og/podcast.png');
  }
  return outputs.toSorted();
}

export function checkFeedDocsParity(rootDir = DEFAULT_ROOT) {
  const staticFeedOutputs = collectStaticFeedOutputs(rootDir);
  const staticPodcastPrerenderOutputs = collectStaticPodcastPrerenderOutputs(rootDir);
  const appPath = path.join(rootDir, KINLOOM_APP_SOURCE);
  const hasPodcastRoute =
    fs.existsSync(appPath) &&
    (() => {
      const appSource = stripJsComments(fs.readFileSync(appPath, 'utf8'));
      return appSource.includes('path="/podcast"') || appSource.includes("path='/podcast'");
    })();
  const seoPath = path.join(rootDir, CORE_SEO_SOURCE);
  const hasPodcastJsonLd =
    fs.existsSync(seoPath) &&
    EXPORTED_PODCAST_JSONLD_RE.test(stripJsComments(fs.readFileSync(seoPath, 'utf8')));
  const podcastDocPath = path.join(rootDir, PODCAST_FEEDS_DOC);

  if (
    staticFeedOutputs.length === 0 &&
    staticPodcastPrerenderOutputs.length === 0 &&
    !hasPodcastRoute &&
    !hasPodcastJsonLd &&
    !fs.existsSync(podcastDocPath)
  ) {
    return [];
  }

  const violations = [];

  const accessDocPath = path.join(rootDir, FEED_ACCESS_PRIVACY_DOC);
  if (staticFeedOutputs.length > 0 && fs.existsSync(accessDocPath)) {
    const content = fs.readFileSync(accessDocPath, 'utf8');
    for (const filename of staticFeedOutputs) {
      if (!content.includes(filename)) {
        violations.push({
          rule: 'missing-feed-doc-artifact',
          file: FEED_ACCESS_PRIVACY_DOC,
          line: 1,
          message: `Doc '${FEED_ACCESS_PRIVACY_DOC}' does not document static feed output '${filename}' (${PRERENDER_STATIC_SOURCE}).`,
        });
      }
    }
  }

  const installationDocPath = path.join(rootDir, INSTALLATION_DOC);
  if (staticPodcastPrerenderOutputs.length > 0 && fs.existsSync(installationDocPath)) {
    const content = fs.readFileSync(installationDocPath, 'utf8');
    for (const outputPath of staticPodcastPrerenderOutputs) {
      if (!content.includes(outputPath)) {
        violations.push({
          rule: 'missing-prerender-doc-artifact',
          file: INSTALLATION_DOC,
          line: 1,
          message: `Doc '${INSTALLATION_DOC}' does not document static podcast prerender output '${outputPath}' (${PRERENDER_STATIC_SOURCE}).`,
        });
      }
    }
  }

  if (fs.existsSync(podcastDocPath)) {
    const content = fs.readFileSync(podcastDocPath, 'utf8');
    for (const filename of staticFeedOutputs.filter((name) => name.endsWith('.xml'))) {
      if (!content.includes(filename)) {
        violations.push({
          rule: 'missing-podcast-doc-feature',
          file: PODCAST_FEEDS_DOC,
          line: 1,
          message: `Doc '${PODCAST_FEEDS_DOC}' does not document static podcast feed output '${filename}' (${PRERENDER_STATIC_SOURCE}).`,
        });
      }
    }
    for (const outputPath of staticPodcastPrerenderOutputs) {
      if (!content.includes(outputPath)) {
        violations.push({
          rule: 'missing-podcast-doc-feature',
          file: PODCAST_FEEDS_DOC,
          line: 1,
          message: `Doc '${PODCAST_FEEDS_DOC}' does not document static podcast prerender output '${outputPath}' (${PRERENDER_STATIC_SOURCE}).`,
        });
      }
    }
    if (hasPodcastRoute && !PODCAST_ROUTE_DOC_RE.test(content)) {
      violations.push({
        rule: 'missing-podcast-doc-feature',
        file: PODCAST_FEEDS_DOC,
        line: 1,
        message: `Doc '${PODCAST_FEEDS_DOC}' does not document the '/podcast' route (${KINLOOM_APP_SOURCE}).`,
      });
    }
    if (hasPodcastJsonLd && !content.includes('buildPodcastSeriesJsonLd')) {
      violations.push({
        rule: 'missing-podcast-doc-feature',
        file: PODCAST_FEEDS_DOC,
        line: 1,
        message: `Doc '${PODCAST_FEEDS_DOC}' does not document 'buildPodcastSeriesJsonLd' (${CORE_SEO_SOURCE}).`,
      });
    }
    for (const removedHelper of REMOVED_PODCAST_SHARE_HELPERS) {
      if (mentionsToken(content, removedHelper)) {
        violations.push({
          rule: 'stale-podcast-doc-helper',
          file: PODCAST_FEEDS_DOC,
          line: 1,
          message: `Doc '${PODCAST_FEEDS_DOC}' references removed sharing helper '${removedHelper}'; use ShareInviteModal, buildNarrativeAudioTargetPath, and buildPlainUrl instead.`,
        });
      }
    }
  }

  return violations;
}

export function runDocsCheck({ rootDir = DEFAULT_ROOT, typecheckSnippets = false } = {}) {
  const checkedFiles = collectCheckedDocFiles(rootDir);
  const docsOnlyFiles = checkedFiles.filter((file) => file.startsWith('docs/'));
  const linkViolations = checkMarkdownLinks(rootDir, checkedFiles);
  const emailViolations = checkSyntheticEmailDomains(rootDir, docsOnlyFiles);
  const inventoryViolations = checkDocInventoryParity(rootDir);
  const pluginRegistryViolations = checkPluginRegistryParity(rootDir);
  const serverPluginHookViolations = checkServerPluginHookParity(rootDir);
  const uiPluginSlotViolations = checkUiPluginSlotParity(rootDir);
  const cliInventoryViolations = checkCliInventoryParity(rootDir);
  const cliFlagViolations = checkCliFlagParity(rootDir);
  const hubCoverageViolations = checkDocsHubCoverage(rootDir);
  const companionGuideViolations = checkCompanionGuideDrift(rootDir);
  const siteUpdateDocsViolations = checkSiteUpdateDocsDrift(rootDir);
  const securityAndAccessViolations = checkSecurityAndAccessDocsParity(rootDir);
  const adminRunbookViolations = checkAdminRunbookParity(rootDir);
  const adminConfigViolations = checkAdminConfigParity(rootDir);
  const feedDocsViolations = checkFeedDocsParity(rootDir);
  const snippetResult = typecheckSnippets
    ? typecheckDocSnippets(rootDir)
    : { snippetCount: 0, violations: [] };

  const violations = [
    ...linkViolations,
    ...emailViolations,
    ...inventoryViolations,
    ...pluginRegistryViolations,
    ...serverPluginHookViolations,
    ...uiPluginSlotViolations,
    ...cliInventoryViolations,
    ...cliFlagViolations,
    ...hubCoverageViolations,
    ...companionGuideViolations,
    ...siteUpdateDocsViolations,
    ...securityAndAccessViolations,
    ...adminRunbookViolations,
    ...adminConfigViolations,
    ...feedDocsViolations,
    ...snippetResult.violations,
  ];
  return {
    ok: violations.length === 0,
    checkedFiles,
    docsOnlyFiles,
    snippetCount: snippetResult.snippetCount,
    violations,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const typecheckSnippets = args.has('--typecheck-snippets');
  const result = runDocsCheck({ rootDir: DEFAULT_ROOT, typecheckSnippets });

  if (!result.ok) {
    console.error(`Docs check FAILED with ${result.violations.length} violation(s):\n`);
    for (const v of result.violations) {
      console.error(`  [${v.rule}] ${v.file}:${v.line}: ${v.message}`);
    }
    process.exit(1);
  }

  const snippetSuffix = typecheckSnippets ? `, ${result.snippetCount} TypeScript snippet(s) compiled` : '';
  console.log(
    `Docs check PASSED (${result.checkedFiles.length} markdown files, 0 broken links or anchors, 0 disallowed email domains, 0 inventory drift issues, 0 unindexed docs/*.md guides${snippetSuffix}).`
  );
}
