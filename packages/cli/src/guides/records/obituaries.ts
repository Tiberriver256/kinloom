import type { EmbeddedGuide } from '../types.js';

export const OBITUARIES_GUIDE: EmbeddedGuide = {
  id: 'obituaries',
  command: 'obituaries',
  category: 'federal-general',
  summary: 'Inspect open public memorial URLs and search open historical obituary texts',
  body: `# Open Public Obituaries and Memorials

Extract normalized metadata from open public funeral-home memorial pages, search open historical obituary texts on Internet Archive, and generate offline research links via \`kinloom obituaries\`.

## CLI usage (\`kinloom obituaries\`)

### Inspect a public memorial URL (\`inspect\` / \`fetch\` / \`parse\`)

Fetches an \`https://\` public memorial page (blocking private network hosts) and extracts JSON-LD \`Person\`, OpenGraph title/description/image tags, vital dates, text excerpts, and portrait URLs. If a site presents an anti-bot or CAPTCHA challenge, Kinloom stops and never attempts to bypass it.

\`\`\`bash
kinloom obituaries inspect "https://memorial.example.org/obituaries/arthur-alder"
kinloom obituaries inspect "https://memorial.example.org/obituaries/arthur-alder" --json
\`\`\`

### Search open historical obituary texts (\`search\`)

\`\`\`bash
kinloom obituaries search "Abraham Lincoln" --year 1865 --limit 5
kinloom obituaries search --query "Arthur Alder" --json
\`\`\`

### Build offline obituary portal URLs (\`urls\`)

\`\`\`bash
kinloom obituaries urls "Arthur Alder" --city Springfield --state IL --year 1998 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: modern obituaries frequently list living survivors, spouses, children, and residences. Redact all living relatives and never copy survivor lists or living-person portraits into a public archive.`,
};
