import type { EmbeddedGuide } from '../types.js';

export const DPLA_GUIDE: EmbeddedGuide = {
  id: 'dpla',
  command: 'dpla',
  category: 'federal-general',
  summary: 'Search Digital Public Library of America (DPLA) items across U.S. partner hubs and archives',
  body: `# Digital Public Library of America (DPLA)

Search millions of open digitized photographs, manuscripts, maps, and directories aggregated from U.S. state hubs and libraries via \`kinloom dpla\`.

## Authentication

Set \`DPLA_API_KEY\` in your environment or pass \`--api-key\`. Request a free API key from DPLA with \`curl -X POST https://api.dp.la/v2/api_key/researcher@example.org\`. API keys are redacted from logs and error messages.

## CLI usage (\`kinloom dpla\`)

### Search DPLA items (\`search\` / \`find\`)

Filter by free-text query, partner hub, state, and year range.

\`\`\`bash
kinloom dpla search "Alden Mercer" --state Michigan --from 1880 --to 1920 --limit 10
kinloom dpla find --query "Clara Vance" --json
\`\`\`

### Fetch a single DPLA item (\`item\` / \`get\` / \`show\`)

\`\`\`bash
kinloom dpla item <dpla-item-id> --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: confirm vital dates before copying item metadata or images into public archive entries and omit living people's private details.`,
};
