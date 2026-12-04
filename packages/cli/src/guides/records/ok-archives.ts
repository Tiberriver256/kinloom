import type { EmbeddedGuide } from '../types.js';

export const OK_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'ok-archives',
  command: 'ok-archives',
  category: 'state-archives',
  summary: 'Search Gateway to Oklahoma History (OpenSearch/OAI-PMH) and OK2Explore vital indexes',
  body: `# Oklahoma Historical Archives (Gateway to Oklahoma History and OK2Explore)

Search the Gateway to Oklahoma History (OpenSearch JSON and OAI-PMH XML) and OK2Explore Oklahoma birth and death indexes via \`kinloom ok-archives\`. No API key or login is required.

## CLI usage (\`kinloom ok-archives\`)

### Search Gateway to Oklahoma History (\`search\` / \`gateway\` / \`opensearch\`)

\`\`\`bash
kinloom ok-archives search "Alden Mercer" --limit 10
kinloom ok-archives gateway --query "Tulsa" --json
\`\`\`

### Harvest via OAI-PMH (\`oai\` / \`oai-pmh\` / \`harvest\`)

\`\`\`bash
kinloom ok-archives oai --set newspapers --limit 10 --json
\`\`\`

### Search OK2Explore vital indexes (\`vitals\` / \`ok2explore\` / \`vital\`)

\`\`\`bash
kinloom ok-archives vitals --surname Mercer --given Alden --type death --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: respect Oklahoma vital record privacy windows and exclude living people's private details from public archives.`,
};
