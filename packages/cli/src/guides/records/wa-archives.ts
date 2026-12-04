import type { EmbeddedGuide } from '../types.js';

export const WA_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'wa-archives',
  command: 'wa-archives',
  category: 'state-archives',
  summary: 'Search Washington State Digital Archives vital, census, naturalization, and land records',
  body: `# Washington State Digital Archives

Search Washington State Digital Archives death, birth, marriage, census, naturalization, and land indexes via \`kinloom wa-archives\`. No API key or login is required.

## CLI usage (\`kinloom wa-archives\`)

### Search Washington State Digital Archives (\`search\`)

\`\`\`bash
kinloom wa-archives search --surname Mercer --collection deaths --start-year 1900 --end-year 1925
kinloom wa-archives search --surname Vance --given Clara --county King --collection marriages --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: confirm death dates before citing Washington vital, census, or naturalization records in public archives.`,
};
