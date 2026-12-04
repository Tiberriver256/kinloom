import type { EmbeddedGuide } from '../types.js';

export const VT_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'vt-archives',
  command: 'vt-archives',
  category: 'state-archives',
  summary: 'Search Vermont State Archives Preservica records and Vermont Historical Society collections',
  body: `# Vermont State Archives and Historical Society

Search Vermont State Archives Preservica records and Vermont Historical Society collections via \`kinloom vt-archives\`. No API key or login is required.

## CLI usage (\`kinloom vt-archives\`)

### Search Vermont State Archives Preservica (\`preservica\` / \`search\` / \`vsara\`)

\`\`\`bash
kinloom vt-archives preservica "Alden Mercer" --limit 10
kinloom vt-archives vsara --query "Montpelier" --json
\`\`\`

### Search Vermont Historical Society (\`vhs\` / \`history\` / \`vermont-history\`)

\`\`\`bash
kinloom vt-archives vhs "Clara Vance" --limit 10 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify death dates before citing Vermont archival records in public family archives.`,
};
