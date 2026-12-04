import type { EmbeddedGuide } from '../types.js';

export const NO_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'no-archives',
  command: 'no-archives',
  category: 'international',
  summary: 'Search National Library of Norway (Nasjonalbiblioteket) and Digitalarkivet person records',
  body: `# Norwegian Archives (Nasjonalbiblioteket and Digitalarkivet)

Search digitized Norwegian books, newspapers, and photographs at Nasjonalbiblioteket and historical person indexes at Digitalarkivet via \`kinloom no-archives\`. No API key or login is required.

## CLI usage (\`kinloom no-archives\`)

### Search Nasjonalbiblioteket (\`nb\` / \`library\` / \`books\` / \`newspapers\` / \`photos\` / \`catalog\`)

\`\`\`bash
kinloom no-archives nb "Nils Lindholm" --limit 10
kinloom no-archives newspapers --query "Lindholm" --json
\`\`\`

### Search Digitalarkivet person index (\`persons\` / \`digitalarkivet\` / \`person\` / \`search\` / \`da\`)

\`\`\`bash
kinloom no-archives persons --surname Lindholm --given Nils --limit 10
kinloom no-archives digitalarkivet --surname Lindholm --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: respect Norwegian census and parish privacy windows (100 years for censuses and vital registers) and restrict public archive entries to deceased people.`,
};
