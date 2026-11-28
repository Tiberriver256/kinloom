import fs from 'node:fs';
import path from 'node:path';
import { fastLocaleCompare } from '@kinloom/core';
import type { VerifyExtensionColorHit, VerifyExtensionThemeTokensResult } from './types.js';

const SKIPPED_EXTENSION_DIRS = new Set(['vendor', 'node_modules', 'dist', '.git']);
const ALLOW_COLOR_COMMENT_RE = /(?:^|[^A-Za-z0-9_-])kinloom-allow-color(?:$|[^A-Za-z0-9_-])/i;
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'lch', 'lab']);
const SKIPPED_FUNCTIONS = new Set(['var', 'url']);

function isIdentChar(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 95
  );
}

function isHexDigit(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

function consumeBlockComment(
  cssText: string,
  startIndex: number,
  startLine: number,
  allowedLines: Set<number>
): { nextIndex: number; line: number } {
  let i = startIndex + 2;
  let line = startLine;
  while (i < cssText.length) {
    if (cssText[i] === '*' && cssText[i + 1] === '/') {
      i += 2;
      break;
    }
    if (cssText[i] === '\n') {
      line += 1;
    }
    i += 1;
  }
  const commentBody = cssText.slice(startIndex + 2, i - (cssText.slice(i - 2, i) === '*/' ? 2 : 0));
  if (ALLOW_COLOR_COMMENT_RE.test(commentBody)) {
    for (let ln = startLine; ln <= line; ln += 1) {
      allowedLines.add(ln);
    }
  }
  return { nextIndex: i, line };
}

function consumeStringLiteral(
  cssText: string,
  startIndex: number,
  startLine: number
): { nextIndex: number; line: number } {
  const quote = cssText[startIndex];
  let i = startIndex + 1;
  let line = startLine;
  while (i < cssText.length) {
    const ch = cssText[i];
    if (ch === '\\') {
      if (cssText[i + 1] === '\r' && cssText[i + 2] === '\n') {
        line += 1;
        i += 3;
      } else {
        if (cssText[i + 1] === '\n') {
          line += 1;
        }
        i += 2;
      }
      continue;
    }
    if (ch === quote) {
      i += 1;
      break;
    }
    if (ch === '\n') {
      line += 1;
    }
    i += 1;
  }
  return { nextIndex: i, line };
}

function consumeBalancedParens(
  cssText: string,
  openParenIndex: number,
  startLine: number,
  allowedLines: Set<number>
): { nextIndex: number; line: number } {
  let i = openParenIndex + 1;
  let line = startLine;
  let depth = 1;
  while (i < cssText.length && depth > 0) {
    const ch = cssText[i];
    if (ch === '/' && cssText[i + 1] === '*') {
      const res = consumeBlockComment(cssText, i, line, allowedLines);
      i = res.nextIndex;
      line = res.line;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const res = consumeStringLiteral(cssText, i, line);
      i = res.nextIndex;
      line = res.line;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    } else if (ch === '\n') {
      line += 1;
    }
    i += 1;
  }
  return { nextIndex: i, line };
}

// Look ahead past comments, strings, and nested parens/brackets to distinguish
// nested ID selectors (`.a:hover #bed { ... }`) from declaration values (`color: #bed;`).
function nextUnnestedDelimiterIsOpenBrace(
  cssText: string,
  startIndex: number,
  initialParenDepth: number
): boolean {
  let i = startIndex;
  let pDepth = initialParenDepth;
  let bDepth = 0;
  const dummyAllowed = new Set<number>();
  while (i < cssText.length) {
    const ch = cssText[i];
    if (ch === '/' && cssText[i + 1] === '*') {
      i = consumeBlockComment(cssText, i, 1, dummyAllowed).nextIndex;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = consumeStringLiteral(cssText, i, 1).nextIndex;
      continue;
    }
    if (ch === '(') {
      pDepth += 1;
    } else if (ch === ')' && pDepth > 0) {
      pDepth -= 1;
    } else if (ch === '[') {
      bDepth += 1;
    } else if (ch === ']' && bDepth > 0) {
      bDepth -= 1;
    } else if (pDepth === 0 && bDepth === 0) {
      if (ch === '{') {
        return true;
      }
      if (ch === ';' || ch === '}') {
        return false;
      }
    }
    i += 1;
  }
  return false;
}

export function scanCssForHardcodedColors(cssText: string, relativeFile: string): VerifyExtensionColorHit[] {
  const rawHits: VerifyExtensionColorHit[] = [];
  const allowedLines = new Set<number>();
  let line = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let inDeclarationValue = false;
  let i = 0;

  while (i < cssText.length) {
    const ch = cssText[i];

    if (ch === '/' && cssText[i + 1] === '*') {
      const res = consumeBlockComment(cssText, i, line, allowedLines);
      i = res.nextIndex;
      line = res.line;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const res = consumeStringLiteral(cssText, i, line);
      i = res.nextIndex;
      line = res.line;
      continue;
    }

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }

    if (ch === ')') {
      if (parenDepth > 0) {
        parenDepth -= 1;
      }
      i += 1;
      continue;
    }

    if (parenDepth === 0) {
      if (ch === '{') {
        braceDepth += 1;
        inDeclarationValue = false;
        i += 1;
        continue;
      }
      if (ch === '}') {
        if (braceDepth > 0) {
          braceDepth -= 1;
        }
        inDeclarationValue = false;
        i += 1;
        continue;
      }
      if (ch === ';') {
        inDeclarationValue = false;
        i += 1;
        continue;
      }
      if (ch === ':' && braceDepth > 0) {
        inDeclarationValue = true;
        i += 1;
        continue;
      }
    }

    if (ch === '#' && braceDepth > 0 && inDeclarationValue) {
      let hexEnd = i + 1;
      while (isHexDigit(cssText[hexEnd])) {
        hexEnd += 1;
      }
      const hexLen = hexEnd - (i + 1);
      if (
        (hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8) &&
        !isIdentChar(cssText[hexEnd]) &&
        !nextUnnestedDelimiterIsOpenBrace(cssText, hexEnd, parenDepth)
      ) {
        rawHits.push({
          file: relativeFile,
          line,
          literal: cssText.slice(i, hexEnd),
        });
        i = hexEnd;
        continue;
      }
    }

    if (isIdentChar(ch)) {
      const identStart = i;
      while (isIdentChar(cssText[i])) {
        i += 1;
      }
      if (cssText[i] === '(') {
        const fnName = cssText.slice(identStart, i).toLowerCase();
        if (SKIPPED_FUNCTIONS.has(fnName)) {
          const res = consumeBalancedParens(cssText, i, line, allowedLines);
          i = res.nextIndex;
          line = res.line;
          continue;
        }
        if (COLOR_FUNCTIONS.has(fnName)) {
          const fnStartLine = line;
          const res = consumeBalancedParens(cssText, i, line, allowedLines);
          rawHits.push({
            file: relativeFile,
            line: fnStartLine,
            literal: cssText.slice(identStart, res.nextIndex),
          });
          i = res.nextIndex;
          line = res.line;
          continue;
        }
      }
      continue;
    }

    i += 1;
  }

  return rawHits.filter((hit) => !allowedLines.has(hit.line));
}

function collectExtensionCssFiles(repoDir: string, currentDir: string, out: string[]): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_EXTENSION_DIRS.has(entry.name)) {
        collectExtensionCssFiles(repoDir, fullPath, out);
      }
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.css')) {
      const relPosix = path.relative(repoDir, fullPath).split(path.sep).join('/');
      out.push(relPosix);
    }
  }
}

export function checkExtensionThemeTokens(repoDir: string): VerifyExtensionThemeTokensResult {
  const extensionsDir = path.join(repoDir, 'extensions');
  try {
    if (!fs.statSync(extensionsDir).isDirectory()) {
      return { ok: true, filesScanned: 0, hits: [] };
    }
  } catch {
    return { ok: true, filesScanned: 0, hits: [] };
  }

  const cssFiles: string[] = [];
  collectExtensionCssFiles(repoDir, extensionsDir, cssFiles);
  cssFiles.sort(fastLocaleCompare);

  const hits: VerifyExtensionColorHit[] = [];
  for (const relPath of cssFiles) {
    const fullPath = path.join(repoDir, ...relPath.split('/'));
    const content = fs.readFileSync(fullPath, 'utf8');
    hits.push(...scanCssForHardcodedColors(content, relPath));
  }

  return {
    ok: hits.length === 0,
    filesScanned: cssFiles.length,
    hits,
  };
}
