import type { EmbeddedGuide } from '../types.js';

export const HI_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'hi-archives',
  command: 'hi-archives',
  category: 'state-archives',
  summary: 'Search UH Manoa eVols DSpace repository and Digital Archives of Hawaii',
  body: `# Hawaii Historical Archives (UH Manoa eVols and Digital Archives of Hawaii)

Search the University of Hawaii at Manoa eVols open DSpace repository and the Digital Archives of Hawaii catalog via \`kinloom hi-archives\`. No API key or login is required.

## CLI usage (\`kinloom hi-archives\`)

### Search UH Manoa eVols DSpace (\`evols\` / \`dspace\` / \`manoa\`)

\`\`\`bash
kinloom hi-archives evols "Honolulu Directory" --limit 10
kinloom hi-archives dspace --query "Clara Vance" --json
\`\`\`

### Search Digital Archives of Hawaii (\`digital-archives\` / \`dah\` / \`state-archives\` / \`search\`)

\`\`\`bash
kinloom hi-archives digital-archives "Alden Mercer" --limit 10 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: verify vital dates and exclude living people's private details from public archive citations.`,
};
