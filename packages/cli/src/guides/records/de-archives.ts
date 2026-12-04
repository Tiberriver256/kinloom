import type { EmbeddedGuide } from '../types.js';

export const DE_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'de-archives',
  command: 'de-archives',
  category: 'state-archives',
  summary: 'Search Delaware Public Archives SydneyPlus portal and colonial deed/probate guides',
  body: `# Delaware Public Archives

Search the Delaware Public Archives SydneyPlus portal and list Delaware Digital Archives guides and colonial deed/probate paths via \`kinloom de-archives\`. No API key or login is required.

## CLI usage (\`kinloom de-archives\`)

### Search Delaware Public Archives SydneyPlus Portal (\`search\` / \`portal\` / \`sydneyplus\`)

\`\`\`bash
kinloom de-archives search "Alden Mercer" --limit 10
kinloom de-archives portal --query "New Castle" --json
\`\`\`

### List Delaware archival and colonial guides (\`guides\` / \`digital-archives\` / \`collections\`)

\`\`\`bash
kinloom de-archives guides --county "New Castle" --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: restrict public citations and uploaded scans to deceased people and omit living people's vital details.`,
};
