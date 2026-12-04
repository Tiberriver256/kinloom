import type { EmbeddedGuide } from '../types.js';

export const OH_ARCHIVES_GUIDE: EmbeddedGuide = {
  id: 'oh-archives',
  command: 'oh-archives',
  category: 'state-archives',
  summary: 'Search Ohio Memory CONTENTdm collections and Rutherford B. Hayes Ohio Obituary Index',
  body: `# Ohio Historical Archives (Ohio Memory and Hayes Obituary Index)

Search Ohio Memory digital collections via CONTENTdm and the Rutherford B. Hayes Presidential Library Ohio Obituary Index via \`kinloom oh-archives\`. No API key or login is required.

## CLI usage (\`kinloom oh-archives\`)

### Search Ohio Memory CONTENTdm (\`memory\`)

\`\`\`bash
kinloom oh-archives memory "Alden Mercer" --limit 10
kinloom oh-archives memory --query "Franklin County" --api dmwebservices --json
\`\`\`

### Search Rutherford B. Hayes Ohio Obituary Index (\`obituaries\` / \`obits\` / \`hayes\`)

\`\`\`bash
kinloom oh-archives obituaries --surname Mercer --given Alden --limit 10 --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: confirm vital dates before citing Ohio obituaries or digitized records in public archives.`,
};
