#!/usr/bin/env node
/**
 * Automated CI WCAG 2.2 SC 2.5.3 (Label in Name) static regression guard.
 *
 * Scans TSX components for interactive controls or wrapped form inputs that
 * define a static `aria-label` override which omits or alters their visible
 * text label (WCAG Failure F96).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const DEFAULT_SCAN_ROOTS = ['packages/ui/src'];

const INTERACTIVE_TAGS = new Set(['button', 'a', 'Link']);
const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'radio', 'tab']);
const FORM_CONTROL_TAGS = new Set(['input', 'select', 'textarea']);

const HTML_ENTITY_MAP = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function collapseWhitespace(text) {
  return text.replace(/[\s\u00A0]+/g, ' ').trim();
}

export function normalizeText(text) {
  return collapseWhitespace(
    text.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (entity) => HTML_ENTITY_MAP[entity])
  );
}

/**
 * Strips leading/trailing punctuation and purely decorative glyphs while
 * keeping alphanumeric words so icon-only buttons (e.g. `×`, `→`, `▾`) are
 * not treated as visible text labels.
 */
function hasMeaningfulVisibleWords(text) {
  return /[a-zA-Z0-9]{2,}/.test(text);
}

function compareNormalizedLabels(normalizedVisible, normalizedAria) {
  const normVisible = normalizedVisible.toLowerCase();
  if (!hasMeaningfulVisibleWords(normVisible)) {
    return true;
  }
  const normAria = normalizedAria.toLowerCase();
  if (normAria.includes(normVisible)) {
    return true;
  }
  // Per WCAG 2.5.3 Note 1, leading/trailing punctuation and symbols (e.g. `:`, `/`, `→`) are ignored.
  const trimmedPunctuation = normVisible.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '').trim();
  if (
    trimmedPunctuation.length > 0 &&
    hasMeaningfulVisibleWords(trimmedPunctuation) &&
    normAria.includes(trimmedPunctuation)
  ) {
    return true;
  }
  return false;
}

export function visibleLabelMatchesAriaName(visibleLabel, ariaLabel) {
  return compareNormalizedLabels(normalizeText(visibleLabel), normalizeText(ariaLabel));
}

function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function walkTsxFiles(rootRel, rootDir, out = []) {
  const abs = path.join(rootDir, rootRel);
  if (!fs.existsSync(abs)) {
    return out;
  }
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
      continue;
    }
    const nextRel = path.join(rootRel, entry.name);
    if (entry.isDirectory()) {
      walkTsxFiles(nextRel, rootDir, out);
    } else if (
      entry.name.endsWith('.tsx') &&
      !/\.(test|spec)\.tsx$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(nextRel.replaceAll(path.sep, '/'));
    }
  }
  return out;
}

/**
 * Advances past a JSX opening tag starting at `<`, respecting quoted strings
 * and nested `{ ... }` JSX expression containers.
 */
function findTagEnd(source, startIndex) {
  let i = startIndex + 1;
  const n = source.length;
  let braceDepth = 0;
  let quote = null;

  while (i < n) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '>') {
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Finds the matching closing `</tagName>` for an opening tag whose `>` is at
 * `openTagEnd`, tracking nested tags of the same name.
 */
function findMatchingCloseTag(source, tagName, openTagEnd) {
  const openRe = new RegExp(`<${tagName}(?=[\\s/>])`, 'g');
  const closeRe = new RegExp(`</${tagName}\\s*>`, 'g');
  let depth = 1;
  let pos = openTagEnd + 1;

  while (pos < source.length) {
    openRe.lastIndex = pos;
    closeRe.lastIndex = pos;
    const nextOpen = openRe.exec(source);
    const nextClose = closeRe.exec(source);
    if (!nextClose) {
      return -1;
    }
    if (nextOpen && nextOpen.index < nextClose.index) {
      const endIdx = findTagEnd(source, nextOpen.index);
      if (endIdx === -1) {
        return -1;
      }
      if (source[endIdx - 1] !== '/') {
        depth += 1;
      }
      pos = endIdx + 1;
    } else {
      depth -= 1;
      if (depth === 0) {
        return nextClose.index;
      }
      pos = nextClose.index + nextClose[0].length;
    }
  }
  return -1;
}

function extractStaticAttr(attrsText, attrName) {
  const doubleRe = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`);
  const mDouble = doubleRe.exec(attrsText);
  if (mDouble) {
    return mDouble[1];
  }
  const singleRe = new RegExp(`\\b${attrName}\\s*=\\s*'([^']*)'`);
  const mSingle = singleRe.exec(attrsText);
  if (mSingle) {
    return mSingle[1];
  }
  const exprDoubleRe = new RegExp(`\\b${attrName}\\s*=\\s*\\{\\s*"([^"]*)"\\s*\\}`);
  const mExprDouble = exprDoubleRe.exec(attrsText);
  if (mExprDouble) {
    return mExprDouble[1];
  }
  const exprSingleRe = new RegExp(`\\b${attrName}\\s*=\\s*\\{\\s*'([^']*)'\\s*\\}`);
  const mExprSingle = exprSingleRe.exec(attrsText);
  if (mExprSingle) {
    return mExprSingle[1];
  }
  return null;
}

function isHiddenByAttributes(attrsText) {
  return (
    /\baria-hidden\s*=\s*(?:"true"|'true'|\{\s*true\s*\})/.test(attrsText) ||
    /\bclassName\s*=\s*(?:"[^"]*\bvisually-hidden\b[^"]*"|'[^']*\bvisually-hidden\b[^']*')/.test(attrsText)
  );
}

/**
 * Extracts static visible text inside a JSX fragment, skipping subtrees marked
 * `aria-hidden="true"` or `visually-hidden`, as well as `<select>`/`<option>`
 * internals when inspecting a wrapping `<label>`.
 */
function extractStaticVisibleText(innerJsx, { skipTags = new Set() } = {}) {
  const parts = [];
  let i = 0;
  const n = innerJsx.length;

  while (i < n) {
    const ch = innerJsx[i];
    if (ch === '{') {
      // Skip JSX expressions; only static text is checked deterministically
      let depth = 1;
      let quote = null;
      i += 1;
      while (i < n && depth > 0) {
        const c = innerJsx[i];
        if (quote) {
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === quote) {
            quote = null;
          }
          i += 1;
          continue;
        }
        if (c === '"' || c === "'" || c === '`') {
          quote = c;
        } else if (c === '{') {
          depth += 1;
        } else if (c === '}') {
          depth -= 1;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '<') {
      if (innerJsx.startsWith('</', i)) {
        const closeEnd = innerJsx.indexOf('>', i);
        i = closeEnd === -1 ? n : closeEnd + 1;
        continue;
      }
      const tagMatch = /^<([A-Za-z][A-Za-z0-9_.-]*)/.exec(innerJsx.slice(i));
      if (!tagMatch) {
        i += 1;
        continue;
      }
      const childTag = tagMatch[1];
      const tagEnd = findTagEnd(innerJsx, i);
      if (tagEnd === -1) {
        break;
      }
      const selfClosing = innerJsx[tagEnd - 1] === '/';
      const attrs = innerJsx.slice(i + 1 + childTag.length, selfClosing ? tagEnd - 1 : tagEnd);

      if (selfClosing) {
        i = tagEnd + 1;
        continue;
      }

      const shouldSkipSubtree =
        isHiddenByAttributes(attrs) || skipTags.has(childTag) || childTag === 'svg' || childTag === 'title';

      if (shouldSkipSubtree) {
        const closeStart = findMatchingCloseTag(innerJsx, childTag, tagEnd);
        if (closeStart === -1) {
          i = tagEnd + 1;
        } else {
          const closeEnd = innerJsx.indexOf('>', closeStart);
          i = closeEnd === -1 ? n : closeEnd + 1;
        }
        continue;
      }

      i = tagEnd + 1;
      continue;
    }

    // Collect raw text until next `<` or `{`
    const start = i;
    while (i < n && innerJsx[i] !== '<' && innerJsx[i] !== '{') {
      i += 1;
    }
    const chunk = normalizeText(innerJsx.slice(start, i));
    if (chunk.length > 0) {
      parts.push(chunk);
    }
  }

  return collapseWhitespace(parts.join(' '));
}

export function scanSourceForLabelInNameViolations(source, filePath = '<input>') {
  const violations = [];
  const tagPattern = /<([A-Za-z][A-Za-z0-9_.-]*)(?=[\s/>])/g;
  let match;

  while ((match = tagPattern.exec(source)) !== null) {
    const tagName = match[1];
    const startIndex = match.index;
    const tagEnd = findTagEnd(source, startIndex);
    if (tagEnd === -1) {
      continue;
    }
    const selfClosing = source[tagEnd - 1] === '/';
    const attrs = source.slice(startIndex + 1 + tagName.length, selfClosing ? tagEnd - 1 : tagEnd);

    // Check 1: Interactive control with static aria-label and static visible text children
    const roleAttr = extractStaticAttr(attrs, 'role');
    const isInteractive =
      INTERACTIVE_TAGS.has(tagName) || (roleAttr !== null && INTERACTIVE_ROLES.has(roleAttr));
    if (isInteractive && !selfClosing) {
      const ariaLabel = extractStaticAttr(attrs, 'aria-label');
      if (ariaLabel !== null) {
        const closeStart = findMatchingCloseTag(source, tagName, tagEnd);
        if (closeStart !== -1) {
          const inner = source.slice(tagEnd + 1, closeStart);
          const visibleText = extractStaticVisibleText(inner);
          if (!compareNormalizedLabels(visibleText, normalizeText(ariaLabel))) {
            violations.push({
              file: filePath,
              line: lineNumberAt(source, startIndex),
              kind: 'interactive-aria-label-mismatch',
              tag: tagName,
              visibleText,
              ariaLabel,
            });
          }
        }
      }
    }

    // Check 2: Wrapping <label> containing a form control with a mismatched static aria-label
    if (tagName === 'label' && !selfClosing) {
      const closeStart = findMatchingCloseTag(source, 'label', tagEnd);
      if (closeStart !== -1) {
        const inner = source.slice(tagEnd + 1, closeStart);
        const labelVisibleText = extractStaticVisibleText(inner, {
          skipTags: FORM_CONTROL_TAGS,
        });
        if (hasMeaningfulVisibleWords(labelVisibleText)) {
          const controlRe = /<(input|select|textarea)(?=[\s/>])/g;
          let ctrlMatch;
          while ((ctrlMatch = controlRe.exec(inner)) !== null) {
            const ctrlTag = ctrlMatch[1];
            const ctrlEnd = findTagEnd(inner, ctrlMatch.index);
            if (ctrlEnd === -1) {
              continue;
            }
            const ctrlSelfClosing = inner[ctrlEnd - 1] === '/';
            const ctrlAttrs = inner.slice(
              ctrlMatch.index + 1 + ctrlTag.length,
              ctrlSelfClosing ? ctrlEnd - 1 : ctrlEnd
            );
            const ctrlAriaLabel = extractStaticAttr(ctrlAttrs, 'aria-label');
            if (
              ctrlAriaLabel !== null &&
              !compareNormalizedLabels(labelVisibleText, normalizeText(ctrlAriaLabel))
            ) {
              violations.push({
                file: filePath,
                line: lineNumberAt(source, tagEnd + 1 + ctrlMatch.index),
                kind: 'labeled-control-aria-label-mismatch',
                tag: ctrlTag,
                visibleText: labelVisibleText,
                ariaLabel: ctrlAriaLabel,
              });
            }
          }
        }
      }
    }
  }

  return violations;
}

export function runLabelInNameAudit({ rootDir = ROOT_DIR, scanRoots = DEFAULT_SCAN_ROOTS } = {}) {
  const files = [];
  for (const rel of scanRoots) {
    walkTsxFiles(rel, rootDir, files);
  }
  const violations = [];
  for (const relFile of files) {
    const absFile = path.join(rootDir, relFile);
    const source = fs.readFileSync(absFile, 'utf8');
    violations.push(...scanSourceForLabelInNameViolations(source, relFile));
  }
  return {
    ok: violations.length === 0,
    filesScanned: files.length,
    violations,
  };
}

function main() {
  const audit = runLabelInNameAudit();
  for (const v of audit.violations) {
    console.error(
      `FAIL [label-in-name] ${v.file}:${v.line} <${v.tag}> visible="${v.visibleText}" aria-label="${v.ariaLabel}" (${v.kind})`
    );
  }
  if (!audit.ok) {
    console.error(
      `Found ${audit.violations.length} WCAG 2.2 SC 2.5.3 (Label in Name) violation(s) across ${audit.filesScanned} TSX files.`
    );
    process.exit(1);
  }
  console.log(
    `All ${audit.filesScanned} TSX files passed Kinloom WCAG 2.2 SC 2.5.3 (Label in Name) static checks.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
