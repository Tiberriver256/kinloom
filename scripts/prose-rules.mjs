/**
 * Canonical prose rule manifest shared by:
 * - `scripts/check-prose.mjs` (repository Markdown & UI source linter)
 * - `scripts/check-user-guide.mjs` (End-User Guide MDX contract linter)
 * - `scripts/sync-vale.mjs` (generates and verifies `.vale/styles/Kinloom/*.yml`)
 *
 * Edit this file to add or update Kinloom documentation prose rules, then run
 * `npm run vale:sync` to keep `.vale/styles/Kinloom/*.yml` in sync.
 */

/**
 * Converts literal spaces outside `[...]` character classes into `\s+` for JS RegExp matching,
 * using a linear scan so multi-space or line-wrapped phrases match identically to Vale.
 */
function spaceToRegexWhitespace(valePattern) {
  let out = '';
  let inCharClass = false;
  for (let i = 0; i < valePattern.length; i += 1) {
    const ch = valePattern[i];
    if (ch === '\\' && i + 1 < valePattern.length) {
      out += ch + valePattern[i + 1];
      i += 1;
      continue;
    }
    if (ch === '[' && !inCharClass) {
      inCharClass = true;
      out += ch;
      continue;
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false;
      out += ch;
      continue;
    }
    if (ch === ' ' && !inCharClass) {
      out += '\\s+';
      continue;
    }
    out += ch;
  }
  return out;
}

function escapeYamlSingleQuoted(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function escapeYamlDoubleQuoted(value) {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function formatYamlKey(key) {
  if (/^[A-Za-z0-9_ -]+$/.test(key)) {
    return key;
  }
  return escapeYamlSingleQuoted(key);
}

function formatYamlValue(value) {
  if (/^[A-Za-z0-9_ ()&-]+$/.test(value) && !value.startsWith(' ') && !value.endsWith(' ')) {
    return value;
  }
  return escapeYamlSingleQuoted(value);
}

export const PROSE_RULE_MANIFEST = {
  minimizingWords: {
    rule: 'kinloom/minimizing-words',
    valeFile: 'MinimizingWords.yml',
    extends: 'existence',
    severity: 'warning',
    ignorecase: true,
    valeMessage: "Avoid minimizing word '%s'; state the step directly without assuming difficulty.",
    tokens: ['simply', 'easily', 'just', 'quick', 'quickly', 'obviously', 'trivial', 'trivially'],
    formatMessage: (match) =>
      `Avoid minimizing word '${match[0]}'; state the step directly without assuming difficulty.`,
  },
  inclusiveLanguage: {
    rule: 'kinloom/inclusive-language',
    valeFile: 'InclusiveLanguage.yml',
    extends: 'substitution',
    severity: 'error',
    ignorecase: true,
    action: { name: 'replace' },
    valeMessage: "Use '%s' instead of '%s' for inclusive, bias-free language.",
    swaps: [
      { pattern: 'whitelist', replacement: 'allowlist' },
      { pattern: 'whitelisted', replacement: 'allowlisted' },
      { pattern: 'whitelisting', replacement: 'allowlisting' },
      { pattern: 'blacklist', replacement: 'denylist' },
      { pattern: 'blacklisted', replacement: 'denylisted' },
      { pattern: 'blacklisting', replacement: 'denylisting' },
      { pattern: 'sanity[- ]check', replacement: 'verification check' },
      { pattern: '(?:the )?elderly', replacement: 'older adults' },
      { pattern: 'senior citizens?', replacement: 'older adults' },
      { pattern: 'wheelchair[- ]bound', replacement: 'uses a wheelchair' },
    ],
    formatMessage: (match, swap) =>
      `Use '${swap.replacement}' instead of '${match[0]}' for inclusive language.`,
  },
  genealogyTerminology: {
    rule: 'kinloom/genealogy-terminology',
    valeFile: 'GenealogyTerminology.yml',
    extends: 'substitution',
    severity: 'warning',
    ignorecase: true,
    valeMessage: "Use GPS 3-layer source terminology ('%s') instead of '%s'.",
    swaps: [
      {
        pattern: 'primary[- ]sources?',
        replacement: 'original source (or primary information)',
        jsMessage: (match) =>
          `Use GPS 3-layer source terminology ('original source' or 'primary information') instead of '${match[0]}'.`,
      },
      {
        pattern: 'secondary[- ]sources?',
        replacement: 'derivative source or authored work (or secondary information)',
        jsMessage: (match) =>
          `Use GPS 3-layer source terminology ('derivative source' or 'authored work') instead of '${match[0]}'.`,
      },
    ],
  },
  inputNeutralUi: {
    rule: 'kinloom/input-neutral-ui',
    valeFile: 'InputNeutralUI.yml',
    extends: 'substitution',
    severity: 'warning',
    ignorecase: true,
    action: { name: 'replace' },
    exceptions: ['double-tap'],
    valeMessage: "Use input-neutral UI phrasing ('%s') instead of '%s'.",
    swaps: [
      {
        pattern: 'click on',
        replacement: 'select',
        jsMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
      },
      {
        pattern: 'click to',
        replacement: 'select',
        jsMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
      },
      {
        pattern: 'tap on',
        replacement: 'select',
        jsMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
      },
      {
        pattern: 'tap to',
        replacement: 'select',
        jsMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
      },
      {
        pattern: 'type into',
        replacement: 'enter in',
        jsMessage: (match) => `Use input-neutral phrasing 'enter in' instead of '${match[0]}'.`,
      },
      {
        pattern: 'click here',
        replacement: 'descriptive link text',
        jsMessage: (match) => `Use descriptive link text instead of '${match[0]}'.`,
      },
      {
        pattern: 'double-click',
        replacement: 'select',
        jsMessage: (match) => `Use input-neutral verb 'select' instead of '${match[0]}'.`,
      },
    ],
  },
  ubiquitousLanguage: {
    rule: 'kinloom/ubiquitous-language',
    valeFile: 'UbiquitousLanguage.yml',
    extends: 'substitution',
    severity: 'warning',
    ignorecase: true,
    action: { name: 'replace' },
    valeMessage: "Use canonical Kinloom term '%s' instead of '%s'.",
    swaps: [
      { pattern: 'reading rooms?', replacement: 'Source Reader' },
      { pattern: 'archival media', replacement: 'Photos & Documents' },
      { pattern: 'person dossiers?', replacement: 'Person Profile' },
      { pattern: 'place dossiers?', replacement: 'Place Profile' },
    ],
    formatMessage: (match, swap) =>
      `Use canonical Kinloom term '${swap.replacement}' instead of '${match[0]}'.`,
  },
  anthropomorphism: {
    rule: 'kinloom/anthropomorphism',
    valeFile: 'Anthropomorphism.yml',
    extends: 'existence',
    severity: 'warning',
    ignorecase: true,
    valeMessage: "Describe system mechanics objectively instead of anthropomorphizing ('%s').",
    tokens: [
      '(?:Kinloom|the (?:system|app|application|compiler|parser|filter|privacy filter|worker|CLI))\\s+(?:thinks|knows|wants|decides|tries|believes|remembers|understands|feels)',
    ],
    formatMessage: (match) =>
      `Describe system mechanics objectively instead of anthropomorphizing ('${match[0]}').`,
  },
  genericHeading: {
    rule: 'kinloom/generic-heading',
    valeFile: 'GenericHeading.yml',
    extends: 'existence',
    severity: 'warning',
    ignorecase: true,
    scope: 'heading',
    nonword: true,
    valeMessage: "Replace generic heading '%s' with a specific, topic-anchored heading.",
    headings: ['Overview', 'Introduction', 'Known limitations'],
  },
  emptyTableCell: {
    rule: 'kinloom/empty-table-cell',
    valeFile: 'EmptyTableCell.yml',
    extends: 'existence',
    severity: 'warning',
    scope: 'raw',
    nonword: true,
    valeMessage:
      "Markdown table row has an empty cell ('%s'). Use 'None' or '—' instead of leaving blank cells.",
    tokens: ['\\|[ \\t]+\\|'],
  },
};

/**
 * Compiled line-level prose rules consumed by `scripts/check-prose.mjs`.
 */
export const PROSE_RULES = [
  {
    rule: PROSE_RULE_MANIFEST.minimizingWords.rule,
    severity: PROSE_RULE_MANIFEST.minimizingWords.severity,
    pattern: new RegExp(`\\b(${PROSE_RULE_MANIFEST.minimizingWords.tokens.join('|')})\\b`, 'gi'),
    formatMessage: PROSE_RULE_MANIFEST.minimizingWords.formatMessage,
  },
  ...PROSE_RULE_MANIFEST.inclusiveLanguage.swaps.map((swap) => ({
    rule: PROSE_RULE_MANIFEST.inclusiveLanguage.rule,
    severity: PROSE_RULE_MANIFEST.inclusiveLanguage.severity,
    pattern: new RegExp(`\\b(${spaceToRegexWhitespace(swap.pattern)})\\b`, 'gi'),
    formatMessage: (match) => PROSE_RULE_MANIFEST.inclusiveLanguage.formatMessage(match, swap),
  })),
  ...PROSE_RULE_MANIFEST.genealogyTerminology.swaps.map((swap) => ({
    rule: PROSE_RULE_MANIFEST.genealogyTerminology.rule,
    severity: PROSE_RULE_MANIFEST.genealogyTerminology.severity,
    pattern: new RegExp(`\\b(${spaceToRegexWhitespace(swap.pattern)})\\b`, 'gi'),
    formatMessage: swap.jsMessage,
  })),
  ...PROSE_RULE_MANIFEST.inputNeutralUi.swaps.map((swap) => ({
    rule: PROSE_RULE_MANIFEST.inputNeutralUi.rule,
    severity: PROSE_RULE_MANIFEST.inputNeutralUi.severity,
    pattern: new RegExp(`(?<!double-)\\b(${spaceToRegexWhitespace(swap.pattern)})\\b`, 'gi'),
    formatMessage: swap.jsMessage,
  })),
  ...PROSE_RULE_MANIFEST.ubiquitousLanguage.swaps.map((swap) => ({
    rule: PROSE_RULE_MANIFEST.ubiquitousLanguage.rule,
    severity: PROSE_RULE_MANIFEST.ubiquitousLanguage.severity,
    pattern: new RegExp(`\\b(${spaceToRegexWhitespace(swap.pattern)})\\b`, 'gi'),
    formatMessage: (match) => PROSE_RULE_MANIFEST.ubiquitousLanguage.formatMessage(match, swap),
  })),
  {
    rule: PROSE_RULE_MANIFEST.anthropomorphism.rule,
    severity: PROSE_RULE_MANIFEST.anthropomorphism.severity,
    pattern: new RegExp(
      `\\b(${PROSE_RULE_MANIFEST.anthropomorphism.tokens.map(spaceToRegexWhitespace).join('|')})\\b`,
      'gi'
    ),
    formatMessage: PROSE_RULE_MANIFEST.anthropomorphism.formatMessage,
  },
];

export const GENERIC_HEADINGS = PROSE_RULE_MANIFEST.genericHeading.headings.map((h) => h.toLowerCase());

export const GENERIC_HEADING_RE = new RegExp(
  `^\\s{0,3}(#{2,6})\\s+(${PROSE_RULE_MANIFEST.genericHeading.headings
    .map((h) => spaceToRegexWhitespace(h.toLowerCase()))
    .join('|')})\\s*#*\\s*$`,
  'i'
);

/**
 * Strict User Guide prose rules derived directly from the canonical manifest.
 * User Guide pages also run `lintMarkdownProse` plus user-guide-only contract rules.
 */
export const USER_GUIDE_SHARED_PROSE_RULES = [
  {
    rule: 'user-guide/minimizing-word',
    pattern: new RegExp(`\\b(${PROSE_RULE_MANIFEST.minimizingWords.tokens.join('|')})\\b`, 'gi'),
    message: (m) => `Avoid minimizing word '${m[0]}' in user guide prose.`,
  },
  {
    rule: 'user-guide/input-neutral-verb',
    pattern: new RegExp(
      `(?<!double-)\\b(${[
        ...PROSE_RULE_MANIFEST.inputNeutralUi.swaps.map((s) => spaceToRegexWhitespace(s.pattern)),
        'click',
      ].join('|')})\\b`,
      'gi'
    ),
    message: (m) => `Use input-neutral wording ('select' or 'enter in') instead of '${m[0]}'.`,
  },
  {
    rule: 'user-guide/gps-terminology',
    pattern: new RegExp(
      `\\b(${PROSE_RULE_MANIFEST.genealogyTerminology.swaps
        .map((s) => spaceToRegexWhitespace(s.pattern))
        .join('|')})\\b`,
      'gi'
    ),
    message: (m) =>
      `Use GPS 3-layer terminology ('Original Source', 'Derivative Source', or 'Authored Source') instead of '${m[0]}'.`,
  },
];

function renderValeRuleYaml(ruleDef) {
  const lines = [
    '# Generated from scripts/prose-rules.mjs via scripts/sync-vale.mjs — do not edit by hand.',
    `extends: ${ruleDef.extends}`,
    `message: ${escapeYamlDoubleQuoted(ruleDef.valeMessage)}`,
  ];

  if (ruleDef.ignorecase) {
    lines.push('ignorecase: true');
  }
  lines.push(`level: ${ruleDef.severity}`);
  if (ruleDef.scope) {
    lines.push(`scope: ${ruleDef.scope}`);
  }
  if (ruleDef.nonword) {
    lines.push('nonword: true');
  }
  if (ruleDef.action) {
    lines.push('action:');
    lines.push(`  name: ${ruleDef.action.name}`);
  }
  if (Array.isArray(ruleDef.exceptions) && ruleDef.exceptions.length > 0) {
    lines.push('exceptions:');
    for (const exception of ruleDef.exceptions) {
      const needsQuotes = /[^A-Za-z0-9_-]/.test(exception);
      lines.push(`  - ${needsQuotes ? escapeYamlSingleQuoted(exception) : exception}`);
    }
  }

  if (ruleDef.extends === 'substitution') {
    lines.push('swap:');
    for (const swap of ruleDef.swaps) {
      lines.push(`  ${formatYamlKey(swap.pattern)}: ${formatYamlValue(swap.replacement)}`);
    }
  } else if (ruleDef.headings) {
    lines.push('tokens:');
    for (const heading of ruleDef.headings) {
      const token = `^${spaceToRegexWhitespace(heading)}$`;
      lines.push(`  - ${escapeYamlSingleQuoted(token)}`);
    }
  } else if (ruleDef.tokens) {
    lines.push('tokens:');
    for (const token of ruleDef.tokens) {
      const needsQuotes = /[^A-Za-z0-9_-]/.test(token);
      lines.push(`  - ${needsQuotes ? escapeYamlSingleQuoted(token) : token}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Generates all `.vale/styles/Kinloom/*.yml` files deterministically from `PROSE_RULE_MANIFEST`.
 * @returns {Map<string, string>} Map of filename (e.g. `'InputNeutralUI.yml'`) to YAML content.
 */
export function buildValeStyleFiles() {
  const files = new Map();
  const orderedRules = Object.values(PROSE_RULE_MANIFEST).toSorted((a, b) =>
    a.valeFile.localeCompare(b.valeFile)
  );
  for (const ruleDef of orderedRules) {
    files.set(ruleDef.valeFile, renderValeRuleYaml(ruleDef));
  }
  return files;
}

/**
 * Splits prose text into sentences while normalizing common abbreviations (`e.g.`, `i.e.`,
 * `U.S.`, `Est.`, etc.), version strings, general decimals, file extensions, and numbered
 * labels (`1.`, `2.`, `3.`) so they do not trigger false sentence boundaries.
 */
export function splitSentences(text) {
  const normalized = text
    .replace(/\be\.g\./gi, 'eg')
    .replace(/\bi\.e\./gi, 'ie')
    .replace(/\bU\.S\./g, 'US')
    .replace(/\bU\.K\./g, 'UK')
    .replace(/\b(?:Dr|Mr|Mrs|Ms|St|Jr|Sr|vs|etc|ca|approx|Est)\./gi, (m) => m.slice(0, -1))
    .replace(/\bv\d+(?:\.\d+)*/gi, 'version')
    .replace(/\b\d+\.\d+(?:\.\d+)*/g, 'num')
    .replace(/(^|[\s(])(\d{1,2})\.(?=\s)/g, '$1$2')
    .replace(/\.[a-z0-9]{2,4}\b/gi, 'ext')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) {
    return [];
  }
  return normalized
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'([])/)
    .map((s) => s.trim())
    .filter(Boolean);
}
