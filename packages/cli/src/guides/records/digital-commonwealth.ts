import type { EmbeddedGuide } from '../types.js';

export const DIGITAL_COMMONWEALTH_GUIDE: EmbeddedGuide = {
  id: 'digital-commonwealth',
  command: 'digital-commonwealth',
  category: 'state-archives',
  summary: 'Search Digital Commonwealth (Massachusetts) historical collections and items',
  body: `# Digital Commonwealth (Massachusetts)

Search digitized Massachusetts photographs, manuscripts, town histories, maps, and archival collections at Digital Commonwealth via \`kinloom digital-commonwealth\`. No API key or login is required.

## CLI usage (\`kinloom digital-commonwealth\`)

### Search Digital Commonwealth collections (\`search\`)

\`\`\`bash
kinloom digital-commonwealth search "Alden Mercer" --county Suffolk --from 1860 --to 1920
kinloom digital-commonwealth search --query "Boston" --limit 10 --json
\`\`\`

### Inspect a Digital Commonwealth item (\`item\` / \`get\` / \`show\`)

\`\`\`bash
kinloom digital-commonwealth item commonwealth:example123 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: confirm vital dates before attaching digitized photographs or records to public archive pages.`,
};
