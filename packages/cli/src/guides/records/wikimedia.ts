import type { EmbeddedGuide } from '../types.js';

export const WIKIMEDIA_GUIDE: EmbeddedGuide = {
  id: 'wikimedia',
  command: 'wikimedia',
  category: 'federal-general',
  summary: 'Search Wikimedia Commons historical media files, extmetadata, and license verification',
  body: `# Wikimedia Commons

Search open-access Wikimedia Commons files and verify public-domain or Creative Commons license metadata via \`kinloom wikimedia\`. No API key or login is required.

## CLI usage (\`kinloom wikimedia\`)

### Search Wikimedia Commons files (\`search\` / \`find\`)

Queries namespace 6 (\`File:\`) on Wikimedia Commons for historical photographs, maps, gravestones, town views, and ships.

\`\`\`bash
kinloom wikimedia search "Springfield Depot 1905" --limit 10
kinloom wikimedia find --query "Grand Rapids Michigan 1898" --json
\`\`\`

### Inspect file metadata and license (\`file\` / \`info\` / \`get\`)

Fetches \`imageinfo\`, \`extmetadata\`, author, date, dimensions, license short name, and a reusable attribution snippet.

\`\`\`bash
kinloom wikimedia file "File:Example_Courthouse_1892.jpg" --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify vital dates before attaching portraits or biographical media and restrict public archive portraits to deceased people.`,
};
