import type { EmbeddedGuide } from '../types.js';

export const STYLE_AUDIT_GUIDE: EmbeddedGuide = {
  id: 'style-audit',
  command: 'style-audit',
  category: 'ops',
  summary: 'Audit docs, biographies, and UI copy against Kinloom technical writing and editorial style rules',
  body: `# Style Audit (\`kinloom style-audit\`)

Run deterministic prose, editorial, and technical writing checks across documentation, family biographies, and archival UI copy. Use \`style-audit\` locally before committing or in CI to catch terminology drift, broken links, and style regressions.

## Running an Audit

Select a profile matched to the content you are checking (\`all\` is the default):

\`\`\`bash
kinloom style-audit
kinloom style-audit --profile docs
kinloom style-audit --profile biography
kinloom context <personId> --audit
\`\`\`

Use \`kinloom context <personId> --audit\` for a single-shot profile audit combining scoped quote-aware \`style-audit\` findings with YAML line numbers, local media verification, lifespan and chronology anomaly checks, and a raw pre-scrub living-person privacy scan.

| Profile | Target Content | Rules Enforced |
| --- | --- | --- |
| \`all\` | Full repository or archive | Combines \`docs\` and \`biography\` rulesets |
| \`docs\` | Technical docs, guides, READMEs | Minimizing words (\`simply\`, \`easily\`, \`just\`, \`quick\`, \`quickly\`), heading depth \`<= ###\`, section length, input-neutral UI verbs, synthetic PII, code-block hygiene |
| \`biography\` | Biographies, narratives, archival copy | GPS three-layer terms (flags \`primary source\` / \`secondary source\`), archival dates, ubiquitous language, and public biography editorial rules (\`kinloom/archival-filing-chatter\`, \`kinloom/leaked-internal-id\`, \`kinloom/researcher-meta-chatter\`, \`kinloom/inline-code-in-biography\`) |

## Common Flags & Output Formats

Combine flags to add link/email verification or emit machine-readable CI reports:

\`\`\`bash
kinloom style-audit --profile docs --check-links --check-emails
kinloom style-audit --profile all --json
kinloom style-audit --profile all --sarif
kinloom style-audit --profile biography --include-quotes
kinloom style-audit --profile biography --report-only
\`\`\`

- \`--check-links\`: Verifies internal relative links and heading anchors across Markdown files.
- \`--check-emails\`: Rejects real or disallowed email domains in documentation examples (enforcing synthetic \`@example.com\` addresses).
- \`--include-quotes\`: Audits quote-exempt rules (\`kinloom/archival-dates\`, \`kinloom/inclusive-language\`, \`kinloom/genealogy-terminology\`, and \`kinloom/ubiquitous-language\`) inside verbatim quotations and Markdown blockquotes.
- \`--json\`: Emits structured JSON findings for scripts and dashboards.
- \`--sarif\`: Emits OASIS SARIF 2.1.0 output for GitHub Code Scanning and baseline diffing.
- \`--report-only\`: Prints findings and exits \`0\` without failing the command—useful when onboarding an existing archive.

## Verbatim Quotations & Archival Transcriptions

By default, \`kinloom style-audit\` preserves verbatim historical quotations—such as gravestone inscriptions, letters, newspaper clippings, and Markdown blockquotes—so archival transcriptions stay faithful to original wording and punctuation:

- **Skipped inside quotes by default**: \`kinloom/archival-dates\`, \`kinloom/inclusive-language\`, \`kinloom/genealogy-terminology\`, and \`kinloom/ubiquitous-language\`.
- **Recognized quote spans**: Straight double quotes (\`"..."\`), curly double quotes (\`“...”\`), curly single quotes (\`‘...’\`), paired straight single quotes (\`'...'\`), and Markdown blockquotes (\`> ...\`). Quote spans reset at blank lines so an unclosed quote never suppresses later paragraphs.
- **Apostrophes preserved as prose**: Contractions and possessives (\`don't\`, \`John's\`, \`father's\`, \`parents'\`) are not treated as quote delimiters, so surrounding prose continues to be audited normally.
- **Always audited**: Structural rules (\`kinloom/generic-heading\`, \`kinloom/empty-table-cell\`), technical writing rules (\`kinloom/minimizing-words\`, \`kinloom/input-neutral-ui\`, \`kinloom/anthropomorphism\`), and custom \`forbidTerms\` continue to check all prose.

Pass \`--include-quotes\` (or set \`"includeQuotes": true\` in \`.kinloom/style-audit.json\`) to enforce quote-exempt rules inside quoted transcriptions as well.

## Public Biography vs. Research Notes

The \`--profile biography\` ruleset separates public biography prose from scholarly apparatus so family stories stay focused on the subject's life:

- **Flagged in public biography prose:** Archival record-group or catalog IDs and census filing coordinates (\`kinloom/archival-filing-chatter\`), bare internal IDs outside \`[^...]\` footnote markers (\`kinloom/leaked-internal-id\`), biographer discovery or proof-process commentary (\`kinloom/researcher-meta-chatter\`), and Markdown inline backtick spans (\`kinloom/inline-code-in-biography\`).
- **Exempt by design:** Inline footnote citations (\`[^src_...]\`), \`extensions.research_notes\` fields, and \`narratives.yaml\` entries with \`kind: research_note\` stay exempt so researchers can document NAIDs, record groups, census coordinates, and negative searches where they belong.

## Custom Rules (\`.kinloom/style-audit.json\`)

Extend or tune rules per repository or family archive by placing a \`.kinloom/style-audit.json\` file at the project root:

\`\`\`json
{
  "profile": "all",
  "ignore": ["docs/archive/**", "vendor/**"],
  "rules": {
    "no-minimizing-words": "error",
    "gps-terminology": "error",
    "max-section-words": { "level": "warn", "maxWords": 400 }
  }
}
\`\`\`

- Keep archive-specific exceptions scoped to exact paths in \`ignore\` rather than disabling core GPS or privacy rules globally.

## Vale Integration (\`init-vale\`)

Scaffold a Kinloom-aligned Vale configuration (\`.vale.ini\` and local rule styles) for real-time editor diagnostics and CI prose linting:

\`\`\`bash
kinloom style-audit init-vale
\`\`\`

Run \`vale docs/\` after scaffolding to check prose in your editor or terminal alongside \`kinloom style-audit\`.

## Exporting & Editing Local Standards Guides

Export bundled standards guides into your local workspace to review, customize for a family archive, or share with collaborators:

\`\`\`bash
kinloom guide export --standards
kinloom guide edit editorial-style
\`\`\`

- \`kinloom guide export --standards\` writes editable Markdown copies of \`design-standards\`, \`editorial-style\`, and \`tech-writing\` into your workspace.
- \`kinloom guide edit <topic>\` opens the local override copy for a guide so archive maintainers can tailor house conventions without modifying \`@kinloom/cli\`.

## Related Guides

- \`kinloom guide editorial-style\` — Institutional editorial & archival copy standards (116 rules)
- \`kinloom guide tech-writing\` — Technical writing standards across four audience pillars (112 rules)
- \`kinloom guide design-standards\` — Paper & Ink design tokens, contrast rules, and 12-metric rubric
- \`kinloom guide design-audit\` — Deterministic UI/UX design audit runner`,
};
