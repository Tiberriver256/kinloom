import type { EmbeddedGuide } from '../types.js';

export const NY_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'ny-archives',
  command: 'ny-archives',
  category: 'state-archives',
  summary: 'Search New York State Archives Digital Collections and NYS Historic Newspapers',
  body: `# New York State Archives and Historic Newspapers

Search open New York historical records and newspapers via \`kinloom ny-archives\`. No API key or login is required.

## CLI usage (\`kinloom ny-archives\`)

### Search NY State Archives Digital Collections (\`search\`)

\`\`\`bash
kinloom ny-archives search "Albany" --limit 10
kinloom ny-archives search --query "Erie Canal" --json
\`\`\`

### Search NYS Historic Newspapers (\`newspapers\` / \`news\`)

Queries \`https://nyshistoricnewspapers.org/search/pages/results/\` (ChronAm-compatible JSON/HTML). When an anti-bot verification gate appears, \`kinloom ny-archives newspapers\` refuses to bypass it and prints the direct search URL for manual inspection in a browser.

\`\`\`bash
kinloom ny-archives newspapers "Arthur Alder" --from 1880 --to 1910 --county Albany
kinloom ny-archives news --query "Clara Mercer" --json
\`\`\`

### Build offline New York research URLs (\`urls\`)

\`\`\`bash
kinloom ny-archives urls "Arthur Alder" --from 1880 --to 1910 --county Albany --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify vital dates and restrict public archive citations and scans to deceased individuals.`,
};
