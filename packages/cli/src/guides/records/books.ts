import type { EmbeddedGuide } from '../types.js';

export const BOOKS_GUIDE: EmbeddedGuide = {
  id: 'books',
  command: 'books',
  category: 'federal-general',
  summary: 'Search Internet Archive digitized books, run search-inside OCR queries, and read leaf OCR text',
  body: `# Internet Archive Digitized Books

Search digitized books, county histories, and biographies on Internet Archive (\`mediatype:texts\`), run Search-Inside OCR queries via \`fulltext/inside.php\`, and fetch clean per-leaf OCR text with \`kinloom books\`. No API key or sign-in is required for open items.

## CLI usage (\`kinloom books\`)

### Search digitized books (\`search\`)

\`\`\`bash
kinloom books search "Abraham Lincoln" --limit 10
kinloom books search "county history" --creator "Arthur Alder" --year 1885 --json
\`\`\`

### Search inside one book (\`search-inside\` / \`inside\`)

\`search-inside\` resolves the item's \`d1\`/\`d2\` host and \`dir\` via \`https://archive.org/metadata/<id>\`, then calls Internet Archive's open \`fulltext/inside.php\` endpoint to return matching leaf numbers, page numbers, OCR snippets, and direct page image URLs.

\`\`\`bash
kinloom books search-inside lifeofabrahamlin00arnouoft "Springfield" --limit 10
kinloom books inside lifeofabrahamlin00arnouoft "Springfield" --json
\`\`\`

### Fetch leaf OCR text and page image URL (\`page\` / \`ocr\`)

\`\`\`bash
kinloom books page lifeofabrahamlin00arnouoft 15
kinloom books page lifeofabrahamlin00arnouoft 15 --json
\`\`\`

## Living Privacy Rule and verification

Follow the **Living Privacy Rule** before staging book excerpts or scans into a Kinloom archive: never store personal details or portraits of living people. Verify OCR text against the linked page scan (\`image_url\`) before recording citations in \`research/people/<person_id>/patch.json\`.`,
};
