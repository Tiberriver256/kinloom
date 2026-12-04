import type { EmbeddedGuide } from '../types.js';

export const WMGS_GUIDE: EmbeddedGuide = {
  id: 'wmgs',
  command: 'wmgs',
  category: 'state-archives',
  summary: 'Search Western Michigan Genealogical Society (WMGS), KDL, MIGenWeb Kent, and Oakland archives',
  body: `# Western Michigan Genealogical Society (WMGS) and County Partners

Search Western Michigan Genealogical Society newspaper and Kent County marriage indexes, Kent District Library Digital Archives, MIGenWeb Kent County, and Oakland County partners via \`kinloom wmgs\`. No API key or login is required.

## CLI usage (\`kinloom wmgs\`)

### Search WMGS indexes (\`newspapers\` and \`marriages\`)

\`\`\`bash
kinloom wmgs newspapers --surname Bakker --limit 10
kinloom wmgs marriages --surname Mercer --json
\`\`\`

### Browse West and Oakland Michigan county archives (\`kdl\`, \`migenweb\`, \`oakland\`)

\`\`\`bash
kinloom wmgs kdl "Grand Rapids" --limit 10 --json
kinloom wmgs migenweb "Kent" --limit 10
kinloom wmgs oakland "Milford" --limit 10 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: restrict public citations and uploaded scans to deceased people and never publish living relatives' vital dates.`,
};
