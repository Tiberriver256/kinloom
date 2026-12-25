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

function stripOuterParens(text) {
  let s = text.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let quote = null;
    let wrapsEntire = true;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0 && i < s.length - 1) {
          wrapsEntire = false;
          break;
        }
      }
    }
    if (!wrapsEntire || depth !== 0) {
      break;
    }
    s = s.slice(1, -1).trim();
  }
  return s;
}

function decodeUnicodeEscape(raw, index) {
  if (raw[index] === 'u' && index + 4 < raw.length) {
    const hex = raw.slice(index + 1, index + 5);
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      return { char: String.fromCharCode(Number.parseInt(hex, 16)), advance: 5 };
    }
  }
  return null;
}

function unescapeQuotedLiteral(raw, quote) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const unicode = decodeUnicodeEscape(raw, i + 1);
      if (unicode) {
        out += unicode.char;
        i += unicode.advance;
        continue;
      }
      const next = raw[i + 1];
      if (next === 'n') {
        out += '\n';
      } else if (next === 'r') {
        out += '\r';
      } else if (next === 't') {
        out += '\t';
      } else if (next === quote || next === '\\') {
        out += next;
      } else {
        out += next;
      }
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractSimpleQuotedLiteral(expr) {
  const s = stripOuterParens(expr);
  if (s.length < 2) {
    return null;
  }
  const quote = s[0];
  if ((quote !== '"' && quote !== "'") || s[s.length - 1] !== quote) {
    return null;
  }
  for (let i = 1; i < s.length - 1; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === quote) {
      return null;
    }
  }
  return unescapeQuotedLiteral(s.slice(1, -1), quote);
}

/**
 * Splits a top-level ternary expression `cond ? consequent : alternate`
 * while respecting nested quotes, template literals, parens, brackets, and braces.
 */
function splitTopLevelTernary(expr) {
  const s = stripOuterParens(expr);
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote = null;
  let questionIdx = -1;
  let ternaryDepth = 0;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (quote === '`' && ch === '$' && s[i + 1] === '{') {
        // Advance past template interpolation `${ ... }`
        let tplDepth = 1;
        let innerQuote = null;
        i += 2;
        while (i < s.length && tplDepth > 0) {
          const c = s[i];
          if (innerQuote) {
            if (c === '\\') {
              i += 1;
            } else if (c === innerQuote) {
              innerQuote = null;
            }
          } else if (c === '"' || c === "'" || c === '`') {
            innerQuote = c;
          } else if (c === '{') {
            tplDepth += 1;
          } else if (c === '}') {
            tplDepth -= 1;
          }
          i += 1;
        }
        i -= 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (ch === '?' && s[i + 1] !== '.' && s[i + 1] !== '?' && s[i - 1] !== '?') {
        if (questionIdx === -1) {
          questionIdx = i;
        }
        ternaryDepth += 1;
      } else if (ch === ':' && questionIdx !== -1) {
        ternaryDepth -= 1;
        if (ternaryDepth === 0) {
          return {
            consequent: s.slice(questionIdx + 1, i).trim(),
            alternate: s.slice(i + 1).trim(),
          };
        }
      }
    }
  }
  return null;
}

const MAX_BRANCH_COMBINATIONS = 16;

function combineBranchLists(existing, addition) {
  const out = [];
  for (const a of existing) {
    for (const b of addition) {
      out.push(`${a}${b}`);
      if (out.length >= MAX_BRANCH_COMBINATIONS) {
        return out;
      }
    }
  }
  return out;
}

/**
 * Extracts static text segments (and nested static/ternary interpolations)
 * from a JS template literal `` `...` ``.
 */
function extractTemplateLiteralBranches(expr) {
  const s = stripOuterParens(expr);
  if (s.length < 2 || s[0] !== '`' || s[s.length - 1] !== '`') {
    return null;
  }

  let branches = [''];
  let i = 1;
  const end = s.length - 1;

  while (i < end) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < end) {
      const unicode = decodeUnicodeEscape(s, i + 1);
      if (unicode) {
        branches = branches.map((b) => `${b}${unicode.char}`);
        i += unicode.advance + 1;
        continue;
      }
      const next = s[i + 1];
      const decoded = next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next;
      branches = branches.map((b) => `${b}${decoded}`);
      i += 2;
      continue;
    }
    if (ch === '`') {
      // Unescaped backtick before the end means this is not a single template literal
      return null;
    }
    if (ch === '$' && s[i + 1] === '{') {
      let depth = 1;
      let innerQuote = null;
      const exprStart = i + 2;
      i += 2;
      while (i < end && depth > 0) {
        const c = s[i];
        if (innerQuote) {
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === innerQuote) {
            innerQuote = null;
          }
          i += 1;
          continue;
        }
        if (c === '"' || c === "'" || c === '`') {
          innerQuote = c;
        } else if (c === '{') {
          depth += 1;
        } else if (c === '}') {
          depth -= 1;
        }
        i += 1;
      }
      if (depth !== 0) {
        return null;
      }
      const innerExpr = s.slice(exprStart, i - 1).trim();
      const innerBranches = extractExpressionStringBranches(innerExpr);
      if (innerBranches && innerBranches.length > 0) {
        branches = combineBranchLists(branches, innerBranches);
      } else {
        // Dynamic interpolation: separate adjacent static segments with a space
        branches = branches.map((b) => `${b} `);
      }
      continue;
    }
    branches = branches.map((b) => `${b}${ch}`);
    i += 1;
  }

  return branches.map((b) => collapseWhitespace(b));
}

function splitTopLevelArgs(argsText) {
  const args = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote = null;
  let start = 0;

  for (let i = 0; i < argsText.length; i += 1) {
    const ch = argsText[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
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
      args.push(argsText.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = argsText.slice(start).trim();
  if (tail.length > 0) {
    args.push(tail);
  }
  return args;
}

/**
 * Recognizes `buildAccessibleName(visible, context?, options?)` calls and
 * extracts candidate accessible names when the first argument has static or
 * ternary string branches. Returns `{ matched: true, branches }` where
 * `branches` is `null` when the first argument is a dynamic identifier.
 */
function parseBuildAccessibleNameCall(expr) {
  const s = stripOuterParens(expr);
  if (!s.startsWith('buildAccessibleName(') || !s.endsWith(')')) {
    return null;
  }
  const inner = s.slice('buildAccessibleName('.length, -1);
  // Confirm the opening `(` of buildAccessibleName matches the final `)`
  let depth = 1;
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return null;
      }
    }
  }
  if (depth !== 1) {
    return null;
  }

  const args = splitTopLevelArgs(inner);
  if (args.length === 0) {
    return { matched: true, branches: null };
  }
  return { matched: true, branches: null };
}

function extractExpressionStringBranches(expr, { allowJsx = false, skipTags = new Set() } = {}) {
  const s = stripOuterParens(expr);
  if (s.length === 0) {
    return null;
  }

  const buildCall = parseBuildAccessibleNameCall(s);
  if (buildCall) {
    return buildCall.branches;
  }

  const simpleQuoted = extractSimpleQuotedLiteral(s);
  if (simpleQuoted !== null) {
    return [simpleQuoted];
  }

  const templateBranches = extractTemplateLiteralBranches(s);
  if (templateBranches !== null) {
    return templateBranches;
  }

  const ternary = splitTopLevelTernary(s);
  if (ternary) {
    const left = extractExpressionStringBranches(ternary.consequent, { allowJsx, skipTags });
    const right = extractExpressionStringBranches(ternary.alternate, { allowJsx, skipTags });
    const merged = [];
    if (left) {
      merged.push(...left);
    }
    if (right) {
      merged.push(...right);
    }
    return merged.length > 0 ? merged.slice(0, MAX_BRANCH_COMBINATIONS) : null;
  }

  if (allowJsx && s.startsWith('<')) {
    const jsxBranches = extractVisibleTextCandidates(s, { skipTags });
    return jsxBranches.length > 0 ? jsxBranches : null;
  }

  return null;
}

/**
 * Finds the raw attribute value expression for `attrName` in a JSX opening tag's
 * attributes text, handling `"..."`, `'...'`, and balanced `{ ... }`.
 */
function findAttrValue(attrsText, attrName) {
  const attrRe = new RegExp(`(?:^|[\\s])${attrName}\\s*=\\s*`, 'g');
  const match = attrRe.exec(attrsText);
  if (!match) {
    return null;
  }
  const valueStart = match.index + match[0].length;
  if (valueStart >= attrsText.length) {
    return null;
  }
  const first = attrsText[valueStart];
  if (first === '"' || first === "'") {
    let i = valueStart + 1;
    while (i < attrsText.length) {
      if (attrsText[i] === '\\') {
        i += 2;
        continue;
      }
      if (attrsText[i] === first) {
        return { kind: 'string', value: unescapeQuotedLiteral(attrsText.slice(valueStart + 1, i), first) };
      }
      i += 1;
    }
    return null;
  }
  if (first === '{') {
    let depth = 1;
    let quote = null;
    let i = valueStart + 1;
    while (i < attrsText.length && depth > 0) {
      const ch = attrsText[i];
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
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      i += 1;
    }
    if (depth !== 0) {
      return null;
    }
    return { kind: 'expr', value: attrsText.slice(valueStart + 1, i - 1).trim() };
  }
  return null;
}

function extractStaticAttr(attrsText, attrName) {
  const found = findAttrValue(attrsText, attrName);
  if (!found) {
    return null;
  }
  if (found.kind === 'string') {
    return found.value;
  }
  const branches = extractExpressionStringBranches(found.value);
  if (!branches || branches.length === 0) {
    return null;
  }
  return branches.length === 1 ? branches[0] : branches;
}

function extractAttrBranches(attrsText, attrName) {
  const result = extractStaticAttr(attrsText, attrName);
  if (result === null) {
    return null;
  }
  return Array.isArray(result) ? result : [result];
}

function isHiddenByAttributes(attrsText) {
  return (
    /\baria-hidden\s*=\s*(?:"true"|'true'|\{\s*true\s*\})/.test(attrsText) ||
    /\bclassName\s*=\s*(?:"[^"]*\bvisually-hidden\b[^"]*"|'[^']*\bvisually-hidden\b[^']*')/.test(attrsText)
  );
}

/**
 * Extracts static visible text candidates inside a JSX fragment, including
 * string/template branches from ternary JSX expressions, while skipping subtrees
 * marked `aria-hidden="true"` or `visually-hidden`, as well as `<select>`/`<option>`
 * internals when inspecting a wrapping `<label>`.
 */
function extractVisibleTextCandidates(innerJsx, { skipTags = new Set() } = {}) {
  let candidates = [''];
  let i = 0;
  const n = innerJsx.length;

  while (i < n) {
    const ch = innerJsx[i];
    if (ch === '{') {
      let depth = 1;
      let quote = null;
      const exprStart = i + 1;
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
      const exprText = innerJsx.slice(exprStart, Math.max(exprStart, i - 1)).trim();
      const exprBranches = extractExpressionStringBranches(exprText, { allowJsx: true, skipTags });
      if (exprBranches && exprBranches.length > 0) {
        const normalizedBranches = exprBranches.map((b) => normalizeText(b));
        candidates = combineBranchLists(
          candidates,
          normalizedBranches.map((b) => (b.length > 0 ? ` ${b}` : ''))
        );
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
      candidates = candidates.map((c) => (c.length > 0 ? `${c} ${chunk}` : chunk));
    }
  }

  const deduped = [];
  const seen = new Set();
  for (const c of candidates) {
    const normalized = collapseWhitespace(c);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      deduped.push(normalized);
    }
  }
  return deduped;
}

function extractStaticVisibleText(innerJsx, options = {}) {
  const candidates = extractVisibleTextCandidates(innerJsx, options);
  return candidates.length <= 1 ? (candidates[0] ?? '') : candidates;
}

function findLabelMismatches(visibleCandidates, ariaCandidates) {
  const mismatches = [];
  const normalizedAria = ariaCandidates.map((a) => ({ raw: a, norm: normalizeText(a) }));

  if (normalizedAria.length === 1) {
    const aria = normalizedAria[0];
    for (const visible of visibleCandidates) {
      if (!compareNormalizedLabels(visible, aria.norm)) {
        mismatches.push({ visibleText: visible, ariaLabel: aria.raw });
      }
    }
    return mismatches;
  }

  if (visibleCandidates.length === 1) {
    const visible = visibleCandidates[0];
    for (const aria of normalizedAria) {
      if (!compareNormalizedLabels(visible, aria.norm)) {
        mismatches.push({ visibleText: visible, ariaLabel: aria.raw });
      }
    }
    return mismatches;
  }

  if (visibleCandidates.length === normalizedAria.length) {
    for (let idx = 0; idx < visibleCandidates.length; idx += 1) {
      const visible = visibleCandidates[idx];
      const aria = normalizedAria[idx];
      if (!compareNormalizedLabels(visible, aria.norm)) {
        mismatches.push({ visibleText: visible, ariaLabel: aria.raw });
      }
    }
    return mismatches;
  }

  for (const visible of visibleCandidates) {
    const matchedAny = normalizedAria.some((aria) => compareNormalizedLabels(visible, aria.norm));
    if (!matchedAny) {
      mismatches.push({ visibleText: visible, ariaLabel: normalizedAria[0].raw });
    }
  }
  return mismatches;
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

    // Check 1: Interactive control with static/template/ternary aria-label and visible text children
    const roleAttr = extractStaticAttr(attrs, 'role');
    const isInteractive =
      INTERACTIVE_TAGS.has(tagName) || (typeof roleAttr === 'string' && INTERACTIVE_ROLES.has(roleAttr));
    if (isInteractive && !selfClosing) {
      const ariaLabelCandidates = extractAttrBranches(attrs, 'aria-label');
      if (ariaLabelCandidates !== null) {
        const closeStart = findMatchingCloseTag(source, tagName, tagEnd);
        if (closeStart !== -1) {
          const inner = source.slice(tagEnd + 1, closeStart);
          const visibleResult = extractStaticVisibleText(inner);
          const visibleCandidates = Array.isArray(visibleResult) ? visibleResult : [visibleResult];
          for (const mismatch of findLabelMismatches(visibleCandidates, ariaLabelCandidates)) {
            violations.push({
              file: filePath,
              line: lineNumberAt(source, startIndex),
              kind: 'interactive-aria-label-mismatch',
              tag: tagName,
              visibleText: mismatch.visibleText,
              ariaLabel: mismatch.ariaLabel,
            });
          }
        }
      }
    }

    // Check 2: Wrapping <label> containing a form control with a mismatched aria-label
    if (tagName === 'label' && !selfClosing) {
      const closeStart = findMatchingCloseTag(source, 'label', tagEnd);
      if (closeStart !== -1) {
        const inner = source.slice(tagEnd + 1, closeStart);
        const labelVisibleResult = extractStaticVisibleText(inner, {
          skipTags: FORM_CONTROL_TAGS,
        });
        const labelVisibleCandidates = Array.isArray(labelVisibleResult)
          ? labelVisibleResult
          : [labelVisibleResult];
        if (labelVisibleCandidates.some((v) => hasMeaningfulVisibleWords(v))) {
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
            const ctrlAriaCandidates = extractAttrBranches(ctrlAttrs, 'aria-label');
            if (ctrlAriaCandidates !== null) {
              for (const mismatch of findLabelMismatches(labelVisibleCandidates, ctrlAriaCandidates)) {
                violations.push({
                  file: filePath,
                  line: lineNumberAt(source, tagEnd + 1 + ctrlMatch.index),
                  kind: 'labeled-control-aria-label-mismatch',
                  tag: ctrlTag,
                  visibleText: mismatch.visibleText,
                  ariaLabel: mismatch.ariaLabel,
                });
              }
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
