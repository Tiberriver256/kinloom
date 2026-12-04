import type { EmbeddedGuide } from '../types.js';

export const IN_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'in-archives',
  command: 'in-archives',
  category: 'state-archives',
  summary: 'Search Indiana Archives and Records Administration (IARA) digital catalog and indexes',
  body: `# Indiana Digital Archives (IARA)

Search Indiana Archives and Records Administration (IARA) indexes for military, probate, naturalization, land, and institutional records via \`kinloom in-archives\`. No API key or login is required.

## CLI usage (\`kinloom in-archives\`)

### Search Indiana Digital Archives (\`search\`)

\`\`\`bash
kinloom in-archives search --surname Mercer --collection military --limit 10
kinloom in-archives search --county Wayne --collection probate --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: restrict public citations and uploaded scans to deceased people and never publish living relatives' personal data.`,
};
