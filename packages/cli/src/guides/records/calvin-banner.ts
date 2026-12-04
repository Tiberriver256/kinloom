import type { EmbeddedGuide } from '../types.js';

export const CALVIN_BANNER_GUIDE: EmbeddedGuide = {
  id: 'calvin-banner',
  command: 'calvin-banner',
  category: 'state-archives',
  summary: 'Match Calvin University Heritage Hall "The Banner" obituary and marriage index PDFs',
  body: `# Calvin University Heritage Hall Banner Indexes

List and deterministically match *The Banner* obituary and marriage index PDFs published by Calvin University Heritage Hall via \`kinloom calvin-banner\`. Pair matched PDF URLs with \`kinloom pdf-grep\` to search inside each index volume. No API key or login is required.

## CLI usage (\`kinloom calvin-banner\`)

### List indexed Banner PDFs (\`index\`)

\`\`\`bash
kinloom calvin-banner index --from 1900 --to 1940 --limit 20
kinloom calvin-banner index --json
\`\`\`

### Match exact Banner PDFs for a surname and year (\`match-pdfs\`)

\`\`\`bash
kinloom calvin-banner match-pdfs --surname Bakker --year 1924 --json
kinloom calvin-banner match-pdfs Bakker --all-years --urls-only
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify death dates before publishing *Banner* obituary or anniversary excerpts in public archives.`,
};
