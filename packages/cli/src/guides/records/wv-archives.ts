import type { EmbeddedGuide } from '../types.js';

export const WV_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'wv-archives',
  command: 'wv-archives',
  category: 'state-archives',
  summary: 'Search West Virginia Vital Research Records (births, deaths, marriages)',
  body: `# West Virginia Vital Research Records

Search West Virginia Division of Culture and History Vital Research Records for historical births, deaths, and marriages via \`kinloom wv-archives\`. No API key or login is required.

## CLI usage (\`kinloom wv-archives\`)

### Search West Virginia births, deaths, and marriages (\`births\`, \`deaths\`, \`marriages\`)

\`\`\`bash
kinloom wv-archives births --surname Mercer --county Kanawha --year 1895 --limit 10
kinloom wv-archives deaths --surname Vance --given Clara --json
kinloom wv-archives marriages --surname Mercer --year 1904 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify death dates before citing West Virginia vital records and never expose living relatives' birth details in public archives.`,
};
