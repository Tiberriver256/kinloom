import type { EmbeddedGuide } from '../types.js';

export const NL_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'nl-archives',
  command: 'nl-archives',
  category: 'international',
  summary:
    'Search Dutch regional and national archives (Zeeuws Archief, Stadsarchief Rotterdam, Nationaal Archief OAI-PMH)',
  body: `# Dutch Regional and National Archives

Search Zeeuws Archief (Zeeuwen Gezocht / Archieven.nl), Stadsarchief Rotterdam, and Nationaal Archief OAI-PMH endpoints via \`kinloom nl-archives\`. No API key or login is required.

## CLI usage (\`kinloom nl-archives\`)

### Search Zeeuws Archief and Archieven.nl (\`zeeland\` / \`zeeuws\` / \`zeeuwen\` / \`archieven\`)

\`\`\`bash
kinloom nl-archives zeeland "Hendrik Bakker" --limit 10
kinloom nl-archives zeeuwen --query "Bakker" --json
\`\`\`

### Search Stadsarchief Rotterdam (\`rotterdam\` / \`stadsarchief\` / \`sr\`)

\`\`\`bash
kinloom nl-archives rotterdam "Hendrik Bakker" --limit 10 --json
\`\`\`

### Query Nationaal Archief OAI-PMH (\`nationaal\` / \`na\` / \`oai\` / \`stamboeken\` / \`actoren\`)

Queries Nationaal Archief and Actorenregister OAI-PMH XML feeds for military stamboeken, inventories, and archival descriptions.

\`\`\`bash
kinloom nl-archives nationaal --query "Bakker" --limit 10 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: respect Dutch civil privacy windows (100 years for births, 75 years for marriages, 50 years for deaths) and never publish living people's personal details.`,
};
