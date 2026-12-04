import type { EmbeddedGuide } from '../types.js';

export const MILITARY_GUIDE: EmbeddedGuide = {
  id: 'military',
  command: 'military',
  category: 'federal-general',
  summary:
    'Search VA Nationwide Gravesite Locator, BIRLS Death File, NARA AAD military files, and DANFS ship histories',
  body: `# U.S. Military Historical Records

Search open U.S. military burial, enlistment, casualty, and naval ship history records via \`kinloom military\`. No API key or login is required.

## CLI usage (\`kinloom military\`)

### Search VA Nationwide Gravesite Locator (\`graves\` / \`va\` / \`burials\`)

Queries the Department of Veterans Affairs Nationwide Gravesite Locator (\`https://gravelocator.cem.va.gov/ngl/\`) for veteran burial locations, rank, branch, war period, vital dates, and national cemetery plots.

\`\`\`bash
kinloom military graves --last Lincoln --first Robert --limit 10
kinloom military graves --last Alder --first Arthur --death-year 1995 --json
\`\`\`

### Search VA BIRLS Death File (\`birls\`)

Queries the open VA BIRLS Death File (19.5M deceased veterans via Reclaim the Records at \`https://www.birls.org\`) by surname, given name, middle name, and service dates.

\`\`\`bash
kinloom military birls --last Mercer --first Alden --limit 10 --json
\`\`\`

### Search NARA AAD military files (\`aad\`)

Delegates directly to Kinloom's NARA Access to Archival Databases client (WWII Army Enlistment \`WR26\`, WWII POW \`WR25\`, Korean casualties \`WR28\`, Vietnam casualties \`WR29\`).

\`\`\`bash
kinloom military aad --db wwii-enlistment --query "Alder Arthur" --limit 10
\`\`\`

### Search DANFS naval ship histories (\`ships\` / \`danfs\`)

Searches digitized *Dictionary of American Naval Fighting Ships* (DANFS) volumes on Internet Archive and builds direct NHHC DANFS alphabetical index links.

\`\`\`bash
kinloom military ships "USS Enterprise" --limit 5
kinloom military danfs --query "USS Yorktown" --json
\`\`\`

## Living Privacy Rule

Follow the **Living Privacy Rule**: never publish living veterans' personal details, birth dates, or addresses in a public archive.`,
};
