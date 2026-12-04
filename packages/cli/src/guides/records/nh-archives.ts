import type { EmbeddedGuide } from '../types.js';

export const NH_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'nh-archives',
  command: 'nh-archives',
  category: 'state-archives',
  summary: 'Search New Hampshire Historical Society catalog and vital/deed research guides',
  body: `# New Hampshire Historical Society and Archives

Search the New Hampshire Historical Society (NHHS) Collections Catalog and retrieve structured research links for pre-1900 vital cards and Rockingham/Strafford deeds via \`kinloom nh-archives\`. No API key or login is required.

## CLI usage (\`kinloom nh-archives\`)

### Search NHHS Collections Catalog (\`search\` / \`catalog\` / \`nhhs\`)

\`\`\`bash
kinloom nh-archives search "Concord" --limit 10
kinloom nh-archives catalog --query "Alden Mercer" --json
\`\`\`

### Retrieve NHHS and county deed research guides (\`guides\` / \`research\` / \`offline\`)

\`\`\`bash
kinloom nh-archives guides --county Rockingham --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify death dates before citing New Hampshire vital or deed records in public archives.`,
};
