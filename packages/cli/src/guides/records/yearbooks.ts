import type { EmbeddedGuide } from '../types.js';

export const YEARBOOKS_GUIDE: EmbeddedGuide = {
  id: 'yearbooks',
  command: 'yearbooks',
  aliases: ['yb'],
  category: 'federal-general',
  summary: 'Search open-access U.S. & Canadian school yearbooks and run GPS conflation checks',
  body: `# Yearbooks (Open-Access U.S. & Canadian School Yearbooks)

Search open-access U.S. and Canadian high school and college yearbooks, build categorized portal links, and run local Genealogical Proof Standard (GPS) anti-conflation checks via \`kinloom yearbooks\` (alias \`kinloom yb\`). No API key or login is required for CLI queries.

## Open-access archives vs closed commercial platforms

Keep open-access public archives separate from closed commercial platforms:

- **Open-access public archives and indexes:** The Ancestor Hunt, Internet Archive, FamilySearch Digital Library (free account), Cyndi's List, DigitalNC, The Portal to Texas History, California Revealed / Calisphere, and local county or city public libraries.
- **Open-source research dataset:** UC Berkeley / TTIC *"A Century of Portraits"* (MIT-licensed historical U.S. high-school portrait dataset, 1905-2013, for code and historical analysis).
- **Closed commercial platforms (for example Classmates.com):** Subscription or account-walled commercial services with separate licensing and copyright terms. Never scrape commercial platforms or redistribute paywalled scans in public archives.

## Recommended search order

Work through open-access yearbook sources in this order:

1. **The Ancestor Hunt (state and provincial directory):** Find free online high school and college yearbook links for all 50 U.S. states, DC, and 13 Canadian provinces/territories.
2. **Internet Archive (metadata + OCR full-text):** Search digitized yearbook collections and OCR text, then inspect exact pages with \`kinloom ia lookup\` and \`kinloom ia page\`.
3. **FamilySearch Digital Library:** Search free digitized regional yearbooks and school annuals (free account needed to view pages).
4. **Cyndi's List (\`schools/yearbooks/\`):** Browse topic and state indexes for school histories, alumni rosters, and smaller local collections.
5. **State and regional open portals:**
   - **DigitalNC** for North Carolina yearbooks (\`https://www.digitalnc.org/collections/yearbooks/\`; open in a browser because \`lib.digitalnc.org\` is WAF-protected and is not scraped by the CLI).
   - **The Portal to Texas History (UNT)** for Texas yearbooks (queried automatically by \`kinloom yearbooks search --state TX\`).
   - **California Revealed / Calisphere** for California public-library yearbooks (plus the open Internet Archive mirror at \`https://archive.org/details/californiarevealed\` when the main web portal shows a bot verification check).
6. **County and city public libraries:** Check local history rooms, library digital collections, and WorldCat holdings for unindexed annuals.
7. **UC Berkeley / TTIC *"A Century of Portraits"*:** Use the MIT-licensed dataset only for historical or code research, never as a substitute for primary school citations.

## CLI usage (\`kinloom yearbooks\` / \`kinloom yb\`)

All network subcommands (\`directory\`, \`search\`, \`fulltext\`) write SHA-256 disk caches under \`~/.cache/kinloom-yearbooks/\` (override via \`KINLOOM_YEARBOOKS_CACHE_DIR\`) with a 168-hour default TTL (\`--cache-ttl-hours\` or \`KINLOOM_YEARBOOKS_CACHE_TTL_HOURS\`). Pass \`--refresh\` to bypass cache reads.

### 1. Browse The Ancestor Hunt state directories (\`directory\`)

\`\`\`bash
# List state and provincial yearbook index pages
kinloom yearbooks directory --limit 25

# Fetch and filter a state yearbook index by city or school
kinloom yearbooks directory --state TX --city Austin --school "Lincoln High"
kinloom yb directory --state "North Carolina" --city Raleigh --json
\`\`\`

### 2. Search Internet Archive and Portal to Texas History (\`search\`)

Pass \`--birth-year YYYY\` to automatically narrow omitted \`--year-from\`/\`--year-to\` bounds to the expected high-school window \`[birthYear + 14, birthYear + 19]\` and report \`expected_graduation_year: birthYear + 18\`:

\`\`\`bash
# Search Internet Archive yearbooks with automatic high-school birth-year window
kinloom yearbooks search --school "Lincoln High School" --city Springfield --birth-year 1938

# Search both Internet Archive and The Portal to Texas History for Texas yearbooks
kinloom yearbooks search --school "Austin High School" --state TX --birth-year 1940 --json

# Search The Portal to Texas History only
kinloom yb search "Austin" --source texas --year-from 1954 --year-to 1959
\`\`\`

### 3. Search student names in Internet Archive OCR (\`fulltext\`)

\`\`\`bash
# Search full-text OCR inside Internet Archive yearbook items (default collection: yearbooks; or --collection yearbook-archive)
kinloom yearbooks fulltext '"John Smith"' --state IL --birth-year 1938 --rows 10

# Inspect a hit with kinloom ia after identifying the yearbook item
kinloom ia lookup <identifier> --leaf 0
kinloom ia page <identifier> --leaf 0 --scale 2 --out ./yearbook-page.jpg
\`\`\`

### 4. GPS anti-conflation validator (\`check\`)

Run \`kinloom yearbooks check\` locally before linking any candidate yearbook entry or portrait to a person. It evaluates age, expected graduation year (\`birthYear + 18\`), implied class standing (\`Freshman\`, \`Sophomore\`, \`Junior\`, \`Senior\`, \`College\`, or \`Faculty\`), and geographic alignment, emitting \`PASS\`, \`WARN\`, or \`CONFLICT\` (pass \`--fail-on-conflict\` to exit with code \`1\` on \`CONFLICT\`):

\`\`\`bash
# Verify a high-school student candidate (returns PASS, WARN, or CONFLICT)
kinloom yearbooks check \\
  --birth-year 1938 \\
  --year 1956 \\
  --expected-state IL --expected-county Sangamon --expected-city Springfield \\
  --candidate-state IL --candidate-county Sangamon --candidate-city Springfield \\
  --school "Lincoln High School"

# Check a college or faculty candidate in JSON format
kinloom yb check --birth-year 1935 --year 1957 --role college --json
kinloom yb check --birth-year 1910 --year 1956 --role faculty --json
\`\`\`

Finding codes:
- \`AGE_OUT_OF_RANGE\`: Candidate age falls outside the expected window for the chosen role.
- \`STATE_MISMATCH\`: Candidate state or province conflicts with the expected state.
- \`COUNTY_MISMATCH\`: Candidate county conflicts with the expected county.
- \`CITY_MISMATCH\`: Warning when candidate city differs (verify whether a rural student attended a consolidated high school in a neighboring town).

### 5. Build categorized portal URLs offline (\`urls\`)

\`\`\`bash
kinloom yearbooks urls --school "Lincoln High School" --city Raleigh --state NC --name "John Smith"
kinloom yb urls --state TX --city Austin --year-from 1954 --year-to 1958 --json
\`\`\`

## Copyright and Living Privacy Rule guardrails

Yearbooks published in the 20th century often contain classmates who are still living and may remain under copyright:

- **Living Privacy Rule:** Never upload uncropped yearbook pages, full class grids, club group photos, or captions containing living people to a public archive.
- **Crop before staging:** Use \`kinloom prep-scan crop --redact-orig\` to isolate only the deceased target person's individual portrait and caption, and verify no living classmates appear in the cropped image.
- **Verify identity before attaching:** Run \`kinloom yearbooks check\` and corroborate residence against census, city directory, or newspaper records so a namesake from another county or generation is never conflated.
- **Check copyright boundaries:** Confirm whether the publication year is public domain or cleared for archival citation before storing derivative images, and cite the holding repository, school name, publication year, and page number.

## Environment variables

- \`KINLOOM_YEARBOOKS_CACHE_DIR\` (optional): overrides the default \`~/.cache/kinloom-yearbooks\` cache directory.
- \`KINLOOM_YEARBOOKS_CACHE_TTL_HOURS\` (optional): overrides the default \`168\` hour (7-day) disk cache TTL.

## Kinloom Research Package workflow

Never edit \`data/*.yaml\` directly from a research session. Follow Kinloom's staged **Research Package** workflow and **Living Privacy Rule**:

1. Gather privacy-fenced context with \`kinloom context <person_id> --include-family\`.
2. Locate candidate yearbooks with \`kinloom yearbooks directory\`, \`search\`, \`fulltext\`, and \`urls\`.
3. Validate every candidate with \`kinloom yearbooks check\` before attaching a portrait or school event.
4. Crop any saved portrait scan to the single deceased person with \`kinloom prep-scan crop --redact-orig\` and stage it under \`research/people/<person_id>/scans/\`.
5. Record cited findings in \`research/people/<person_id>/patch.json\`, then run \`kinloom audit --all-staged --pending-only --strict\`, \`kinloom integrate --all-staged --pending-only\`, and \`kinloom verify\`.`,
};
