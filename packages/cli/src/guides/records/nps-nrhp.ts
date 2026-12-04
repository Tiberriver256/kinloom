import type { EmbeddedGuide } from '../types.js';

export const NPS_NRHP_GUIDE: EmbeddedGuide = {
  id: 'nps-nrhp',
  command: 'nps-nrhp',
  category: 'federal-general',
  summary: 'Search National Park Service National Register of Historic Places (NRHP) properties',
  body: `# National Register of Historic Places (NPS NRHP)

Search National Park Service National Register of Historic Places listings, historic districts, and nomination references via \`kinloom nps-nrhp\`. No API key or login is required.

## CLI usage (\`kinloom nps-nrhp\`)

### Search NRHP properties (\`search\` / \`find\`)

Filter by property name, U.S. state (postal code, full name, or FIPS code), and county.

\`\`\`bash
kinloom nps-nrhp search "Mercer Mill" --state PA --county Lancaster --limit 10
kinloom nps-nrhp find --query "Historic District" --state VA --json
\`\`\`

### Look up a listing by reference number (\`ref\` / \`get\` / \`lookup\`)

\`\`\`bash
kinloom nps-nrhp ref 75001610 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify whether a historic home is still occupied by living relatives before recording street addresses in public archives.`,
};
