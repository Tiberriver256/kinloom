import type { EmbeddedGuide } from '../types.js';

export const FAMILYSEARCH_GUIDE: EmbeddedGuide = {
  id: 'familysearch',
  command: 'familysearch',
  aliases: ['fs'],
  category: 'federal-general',
  summary: 'Read-only FamilySearch Tree, sources, memories, records, and catalog lookup',
  body: `# FamilySearch

Read FamilySearch Tree profiles, attached sources, ancestry pedigrees, memories, historical records, catalog entries, and Research Wiki articles via \`kinloom familysearch\` (alias: \`kinloom fs\`). Every operation is strictly read-only.

## Mandatory human-present interactive browser authentication

FamilySearch authentication requires a live human at an interactive terminal with a visible browser window. Do not run \`kinloom familysearch login\` or unauthenticated FamilySearch queries inside unattended CI pipelines or headless autonomous agent loops.

- When invoked without a TTY, with \`CI=true\`, or with \`KINLOOM_NON_INTERACTIVE=1\`, \`kinloom familysearch login\` fails fast with exit code \`2\` and structured JSON error \`INTERACTIVE_HUMAN_AUTH_REQUIRED\` (\`requires_interactive_human: true\`).
- Authenticated read commands fail fast with \`INTERACTIVE_HUMAN_AUTH_REQUIRED\` when no active session exists, or \`SESSION_EXPIRED\` on HTTP \`401\`/\`403\` or redirects to \`ident.familysearch.org\`. Kinloom never launches a browser silently in the background.
- Session state is stored under \`KINLOOM_FAMILYSEARCH_CONFIG_DIR\` (default \`\${XDG_CONFIG_HOME:-~/.config}/kinloom/familysearch/\`) with \`0700\` directory and \`0600\` \`session.json\` permissions. Access tokens, refresh tokens, PKCE verifiers, and cookies are never written to stdout, stderr, or error messages.

## Choosing OAuth 2.0 + PKCE versus visible browser mode

### OAuth 2.0 + PKCE mode (\`--mode oauth\`)

Use OAuth 2.0 with PKCE (\`S256\`) and a temporary \`127.0.0.1\` loopback listener when you hold a FamilySearch App Key (\`--client-id\` or \`KINLOOM_FAMILYSEARCH_CLIENT_ID\`).

- **Integration and Beta environments:** FamilySearch grants App Keys for \`--env integration\` and \`--env beta\` for development and testing.
- **Production environment:** FamilySearch restricts Production App Key approval to registered solutions and partner applications. Researchers without a Production App Key use \`--mode browser\` instead.

\`\`\`bash
kinloom familysearch login --mode oauth --env integration --client-id YOUR_APP_KEY
kinloom familysearch status --verify --json
\`\`\`

### Visible browser and Chrome CDP mode (\`--mode browser\`)

Use \`--mode browser\` when authenticating interactively without a Production App Key. Kinloom opens a visible Chromium window (\`headless: false\`, zero evasion flags) or attaches to your already-running Chrome or Chromium instance over localhost Chrome DevTools Protocol (\`--cdp-url auto\`, \`--cdp-url http://127.0.0.1:9222\`, or \`KINLOOM_FAMILYSEARCH_CDP_URL\`).

To attach to an already-running Chrome instance without launching a separate debugging profile:

1. Open \`chrome://inspect/#remote-debugging\` in Chrome and enable remote debugging.
2. Sign in to \`https://www.familysearch.org\` in a Chrome tab.
3. Run \`kinloom familysearch status --verify --cdp-url auto\` or any read command with \`--cdp-url auto\` (or set \`KINLOOM_FAMILYSEARCH_CDP_URL=auto\`).
4. When Chrome displays the **Allow remote debugging?** consent prompt, select **Allow** within the 60-second connect timeout.

\`--cdp-url auto\` reads the local \`DevToolsActivePort\` file (localhost \`127.0.0.1\` only) and reuses an open \`familysearch.org\` tab without reloading or closing it.

### Automatic single-approval CDP bridge daemon

Every CDP-backed \`kinloom familysearch\` command funnels through a private local bridge daemon (\`bridge.sock\` and \`bridge.json\` with \`0600\` permissions inside \`KINLOOM_FAMILYSEARCH_CONFIG_DIR\`, or a private named pipe on Windows).

- **One Chrome approval per session:** The first CDP command starts the background daemon and opens one shared CDP connection, so you select **Allow** on Chrome's **Allow remote debugging?** dialog once. Subsequent commands and sibling threads queue safely through that shared connection with no extra Chrome popups.
- **Automatic idle cool-off and startup handshake window:** The daemon waits up to 5 minutes (\`300000\` ms) by default during startup for Chrome's **Allow remote debugging?** confirmation (override with \`KINLOOM_FAMILYSEARCH_BRIDGE_START_TIMEOUT_MS\` from \`1000\` to \`1800000\` ms). Once connected, it resets its idle timer on every request and closes automatically after 20 minutes of inactivity (override with \`KINLOOM_FAMILYSEARCH_BRIDGE_IDLE_MS\` from \`5000\` to \`7200000\` ms, or set \`KINLOOM_FAMILYSEARCH_NO_BRIDGE=1\` to bypass the daemon). When closing, the daemon disconnects CDP without closing Chrome or your open FamilySearch tab and deletes \`bridge.sock\` and \`bridge.json\`.
- **Inspect or stop manually:** Run \`kinloom familysearch status --json\` to check \`bridge.active\` and \`bridge.expires_at\` without triggering a Chrome prompt. Run \`kinloom familysearch disconnect\` to stop the daemon while keeping \`session.json\`, or \`kinloom familysearch logout\` to stop the daemon and remove stored session credentials.

To persist \`cdp_url: "auto"\` across Chrome restarts, run \`kinloom familysearch login --mode browser --cdp-url auto\`.

\`\`\`bash
kinloom familysearch status --verify --cdp-url auto --json
kinloom familysearch dossier KWC1-234 --cdp-url auto --json
kinloom familysearch person KWC1-234 --cdp-url auto --json
kinloom familysearch disconnect --json
kinloom familysearch login --mode browser --cdp-url auto
kinloom familysearch login --mode browser
kinloom familysearch logout --all
\`\`\`

## CLI usage (\`kinloom familysearch\` / \`kinloom fs\`)

### Read Tree profiles, dossiers, sources, ancestry, and memories

\`\`\`bash
kinloom familysearch dossier KWC1-234 --generations 4 --source-limit 100 --memory-limit 20 --json
kinloom familysearch person KWC1-234 --json
kinloom familysearch person KWC1-234 M2AB-345 --json
kinloom familysearch sources KWC1-234 --limit 25 --json
kinloom familysearch sources KWC1-234 M2AB-345 --limit 25 --json
kinloom familysearch ancestry KWC1-234 --generations 4 --json
kinloom familysearch memories KWC1-234 --type photo --limit 10 --json
kinloom familysearch memories KWC1-234 M2AB-345 --type all --limit 10 --json
kinloom familysearch download 98765432 --out ./research/scans/mercer-portrait.jpg --json
kinloom familysearch disconnect --json
\`\`\`

- \`person\` accepts one PID (returning top-level person fields: \`{ ok: true, id, pid, name, gender, living, living_warning, lifespan, birth, death, facts, parents, spouses, children, url, transport }\`) or up to 50 PIDs in one command (reusing one warm transport session and nesting each person under \`results[i].result\`: \`{ ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }\` with \`--continue-on-error\` enabled by default; pass \`--no-continue-on-error\` to fail fast). \`person\` and \`dossier.person\` expose both \`id\` and \`pid\` (matching \`search --scope tree\`), surface \`living\` and \`lifespan\` on \`parents\`, \`spouses\`, and \`children\`, plus \`marriage_date\` and \`marriage_place\` on \`spouses[]\` from couple relationship \`Marriage\` facts, directly from the \`?relatives=true\` response with zero extra HTTP requests.
- \`dossier\` and \`ancestry\` treat \`--generations <N>\` as ancestor generations above the root person (for example, \`--generations 3\` returns the root person plus 3 ancestor generations, up to Ahnentafel \`1..15\`), request \`personDetails=true\` for birth and death vitals, and exclude non-numeric spouse entries (such as \`1-S\`). \`dossier\` defaults \`--source-limit\` (alias \`--sources-limit\`) to \`100\` (max \`200\`), appends \`TRUNCATED\` warnings to \`warnings[]\` whenever \`sources.truncated\` or \`memories.truncated\` is \`true\`, and sets \`privacy_warning\` when the root person, ancestry, or any relative (\`parents\`, \`spouses\`, \`children\`) is living or potentially living. \`dossier --json\` returns \`{ ok: true, pid, living, living_warning, privacy_warning, person: { ..., parents[], spouses[], children[] }, sources: { total, truncated, sources[] }, ancestry: { generations, ancestors[] }, memories: { total, truncated, memories[] }, source_memory_ids[], warnings[], transport }\` (sources and memories nest under \`sources.sources[]\` and \`memories.memories[]\`, unlike \`search\` \`hits[]\` or \`catalog\` \`items[]\`).
- \`sources\` accepts one PID (returning the single-PID JSON shape \`{ ok: true, pid, total, truncated, sources, url, transport }\` with default \`--limit 100\` and \`truncated: sources.length < total\`) or up to 50 PIDs in one command (reusing one warm transport session and returning \`{ ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }\` with \`--continue-on-error\` enabled by default; pass \`--no-continue-on-error\` to fail fast). \`sources\` and \`dossier.sources.sources[]\` deduplicate identical source attachments on the same person, replace placeholder \`<Unknown>\` or empty titles using citation or ARK/URL metadata when available, and expose normalized \`ark\` (\`ark:/61903/...\` when extractable from \`url\`, else \`null\`) and \`memory_id\` (numeric ID from \`/photos/artifacts/<ID>\`, \`/platform/memories/memories/<ID>\`, or \`/memories/memory/<ID>\` URLs, else \`null\`). \`dossier\` also exposes \`source_memory_ids\` (deduplicated \`memory_id\` values found in \`sources.sources\` that are not already in \`memories.memories\`) for direct \`familysearch download <ID>\` retrieval.
- \`memories\` accepts one PID (returning the single-PID JSON shape \`{ ok: true, pid, filter_type, total, truncated, memories, url, transport }\` with \`truncated: memories.length < total\`) or up to 50 PIDs in one command (reusing one warm transport session and returning \`{ ok, batch: true, requested, succeeded, failed, results: [{ target, pid, ok: true, result } | { target, pid, ok: false, error_code, message }] }\` with \`--continue-on-error\` enabled by default; pass \`--no-continue-on-error\` to fail fast). \`memories\` and \`dossier\` expose \`artifact_url\`, \`thumbnail_url\`, \`width\`, \`height\`, \`size\`, and \`filename\`, and treat HTTP \`204\` as an empty list.
- \`download\` accepts a memory ID (bare \`12345678\` or \`memory:12345678\`), memory ARK (\`ark:/61903/3:2:...\` or bare \`3:2:...\`), viewable historical record image ARK (\`ark:/61903/3:1:...\`, bare \`3:1:...\`, or \`record.image_url\`), DAS film frame locator (\`dgs:<DGS>.<FRAME>\`, \`dgs:<DGS>:<FRAME>\`, or bare \`dgs:<DGS> --image <N>\`) or DAS APID (\`TH-...\`) returned by \`film\`, \`/platform/memories/memories/<id>\` URL, or allowlisted storage URL, writing to \`--out <PATH>\` (alias \`--output <PATH>\`) and returning \`output_path\`, \`bytes\`, \`content_type\`, \`extension_mismatch\`, \`suggested_extension\`, \`sha256\`, \`ark\`, \`dgs_number\`, \`image_number\`, and \`viewer_url\` (and printing a plain-text warning when \`content_type\` disagrees with the \`--out\` file extension). Treat \`download\`'s resolved \`image_number\` as authoritative when indexed \`1:1\` record metadata is off by 1-2 frames. Pass \`--offset <±N>\` (\`-50..50\`) with a \`3:1:\` image ARK to resolve and download an adjacent film frame (for example, \`--offset 1\` for a facing ledger page). Historical \`3:1:\` record scans and DAS frames are verified against FamilySearch \`accessControl\` rights and DAS node metadata; partner-restricted or non-downloadable scans fail cleanly with \`IMAGE_RESTRICTED\` or \`IMAGE_UNAVAILABLE\` without bypassing restrictions. Cross-origin memory binary downloads use direct Node HTTPS without forwarding \`Authorization: Bearer\`, and HTTP \`204\`, 0-byte, JSON, or HTML responses fail without creating the output file.

### Search historical records, Tree, Catalog, and Research Wiki

\`\`\`bash
kinloom familysearch search --scope records --given Alden --surname Mercer --father-given Thomas --mother-surname Vance --spouse-given Clara --country "United States" --film-number 1412345 --dgs 004123456 --place "Illinois" --residence-place "Springfield, Illinois" --birth-year 1880-1885 --exact --limit 10 --offset 0 --json
kinloom familysearch search --scope tree --name "Clara Vance" --birth-year 1895 --death-place "Ohio" --json
kinloom familysearch record ark:/61903/1:1:ABCD-1234 --json
kinloom familysearch record ark:/61903/1:1:ABCD-1234 ark:/61903/1:1:EFGH-5678 --json
kinloom familysearch film 007621645 --start 141 --limit 5 --json
kinloom familysearch film ark:/61903/3:1:33SQ-GYBZ-R43 --json
kinloom familysearch download ark:/61903/3:1:33SQ-GYBZ-R43 --offset 1 --out ./research/scans/facing-page.jpg --json
kinloom familysearch download dgs:007621645 --image 143 --out ./research/scans/frame-143.jpg --json
kinloom familysearch catalog --place "Springfield, Illinois" --surname "Smith" --limit 10 --json
kinloom familysearch catalog --id 513294 --json
kinloom familysearch catalog --wiki --query "Illinois Vital Records" --limit 5 --json
\`\`\`

- \`search\` returns top-level \`hits[]\` (unlike \`catalog\`, which returns \`items[]\`), sends structured \`q.*\` parameters to \`/service/search/hr/v2/personas\` (\`--scope records\`) and \`/platform/tree/search\` (\`--scope tree\`), supports \`--given\` (alias \`--given-name\`), \`--place\` (alias \`--event-place\`, \`q.anyPlace\`), \`--event-year\` (\`q.anyDate.from\`/\`q.anyDate.to\` plus \`q.anyDate.require=on\` on records search; add \`--exact-year\` for \`q.anyDate.exact=on\`), \`--residence-place\` (\`q.residenceLikePlace\`), \`--father-given\` (alias \`--father-given-name\`, \`q.fatherGivenName\`), \`--father-surname\` (\`q.fatherSurname\`), \`--mother-given\` (alias \`--mother-given-name\`, \`q.motherGivenName\`), \`--mother-surname\` (\`q.motherSurname\`), \`--spouse-given\` (alias \`--spouse-given-name\`, \`q.spouseGivenName\`), \`--spouse-surname\` (\`q.spouseSurname\`), \`--film-number\` (\`q.filmNumber\` + \`q.filmNumber.require=on\`), \`--dgs\` (normalized to 9 digits with leading zeros, sending \`q.filmNumber\` + \`q.filmNumber.require=on\` because \`hr/v2/personas\` accepts both legacy FHL microfilm numbers and 9-digit DGS numbers on \`q.filmNumber\` and rejects \`q.digitalFilmNumber\`), \`--country\` (\`f.recordCountry\`), \`--exact\` (\`.exact=on\` plus \`m.queryRequireDefault=on\`), \`--exact-surname\` (\`q.surname.exact=on\` plus \`m.queryRequireDefault=on\`), \`--exact-year\` (\`q.anyDate.exact=on\`, \`q.birthLikeDate.exact=on\`, and/or \`q.deathLikeDate.exact=on\` plus \`m.queryRequireDefault=on\`), \`--exact-place\` (\`q.anyPlace.exact=on\`, \`q.residenceLikePlace.exact=on\`, \`q.birthLikePlace.exact=on\`, and/or \`q.deathLikePlace.exact=on\` plus \`m.queryRequireDefault=on\`), and \`--exact-relatives\` (\`.exact=on\` on active \`q.father*\`, \`q.mother*\`, and \`q.spouse*\` filters plus \`m.queryRequireDefault=on\`; on Collection \`5000016\` NUMIDENT, parent filters downgrade from \`.exact=on\` to \`.require=on\` with a warning because NUMIDENT indexes parents without gender so \`q.father*.exact=on\`/\`q.mother*.exact=on\` always return 0 hits), and accepts single years (\`1890\`) or ranges (\`1880-1900\`). Because \`q.givenName.exact=on\` enforces exact full-given-name equality and drops middle names or middle initials (for example, \`"Daniel"\` drops \`"Daniel Boone"\` and \`"Daniel B"\`), combine \`--exact-surname\`, \`--exact-year\`, \`--exact-place\`, and \`--exact-relatives\` instead of global \`--exact\` (which enforces strict required matches across every active filter) when you want strict surname/year/place/relative matching while keeping middle-name variations. Keep two FamilySearch index quirks in mind: \`--exact-place\` requires matching the exact indexed locality string (township variants such as \`"Springfield Township"\` vs \`"Springfield"\` can return 0 hits under \`--exact-place\`), and \`--given-name\` without \`--exact\` can match single-letter middle initials in noisy collections (use \`--exact-relatives\` or client-side filtering when needed). \`--collection\` (validated as a numeric ID, \`f.collectionId\` in \`web_url\`, \`q.collectionId\` on API) and \`--country\` hard-filter the corpus (inspect \`collection_title\` on hits to confirm the collection; partner-restricted collections may limit search hits even when direct \`record <ARK>\` lookup succeeds), and \`--film-number\`, date, and place terms rank matching records to the top. Historical records search rejects free-text \`--query\` alongside structured name fields (exit \`2\`, \`INVALID_ARGUMENT\`) because \`hr/v2/personas\` returns HTTP \`400\` for \`q.any\`. Record hits derive canonical \`ark\` (\`ark:/61903/1:1:<ID>\`) and \`url\` from the matched persona \`entry.id\`, populate \`image_ark\` (\`ark:/61903/3:1:*\` when present in \`sourceDescriptions\`, links, or fields, else \`null\`; some collections such as \`1675357\` omit \`3:1:*\` ARKs from \`hr/v2/personas\` search hits even when \`record <ARK>\` exposes \`image_ark\`), extract \`collection_id\` and \`collection_title\` (preferring canonical \`Collection\` descriptions over auto-collections), populate \`parents\` and \`spouses\` from GEDCOM X \`persons[]\` and \`relationships[]\`, and expose primary \`event_type\`, \`event_date\`, and \`event_place\` alongside \`birth_date\`/\`death_date\`. Tree hits emit human \`/tree/person/details/<PID>\` URLs with vital snippets distinct from \`title\`, plus \`pid\`, \`living\`, \`lifespan\`, \`parents\`, \`spouses\`, and \`image_ark: null\`.
- \`record\` accepts one ARK or URL (returning the single-record JSON shape) or up to 50 ARKs in one command (reusing one warm transport session and returning \`{ ok, batch: true, requested, succeeded, failed, results: [{ target, ok: true, result } | { target, ok: false, error_code, message }] }\` with \`--continue-on-error\` enabled by default; pass \`--no-continue-on-error\` to fail fast). Each record resolves \`ark:/61903/1:1:<ID>\` through \`/platform/records/personas/<ID>\` and returns top-level \`event_type\`, \`event_date\`, and \`event_place\` (matching \`search --scope records\`), \`principal\`, \`queried_person\`, household \`persons\` (each including \`age\` and \`birth_date\` extracted from GEDCOM X \`display\`, \`facts\`, qualifiers, and persona fields), \`relationships\`, top-level \`relationship_facts\`, \`record_fields\` (with SSNs, phone-number PII fields such as \`SourcePhoneNbr\`, and internal metadata keys stripped), normalized top-level \`fhl_film_number\`, \`digital_film_number\`, and \`image_number\`, \`privacy_warning\`, parsed \`ExtData\` JSON fields, \`record_ark\`, \`image_ark\`, \`image_url\`, decoded custom fact types, and plain-text citations.
- \`film\` accepts a DGS film number (automatically left-padded to 9 digits from \`catalog --id\` \`dgs_numbers\` or \`record.digital_film_number\`), \`dgs:<DGS>\`, viewer URL, or digitized image ARK (\`ark:/61903/3:1:...\` or bare \`3:1:...\`) and queries FamilySearch's authenticated \`/das/v2/\` film endpoints to return \`dgs_number\`, \`film_apid\`, \`total_images\`, \`restricted\`, \`warnings[]\`, \`prev_image_ark\`/\`next_image_ark\` (when exposed by \`3:1:\` waypoint links), \`prev_frame\`/\`next_frame\`, and paginated \`frames[]\` (\`image_number\`, \`name\`, \`apid\`, \`locator\`, \`ark\`, \`viewer_url\`, \`restricted\`). When the DAS manifest returns HTTP \`200\` with frames whose \`accessControl\`, \`authorized\`, \`restricted\`, or \`rights\` metadata reports restricted access, \`film\` returns \`restricted: true\` and a warning in \`warnings[]\` so callers know raw DGS frame downloads may still fail with \`IMAGE_RESTRICTED\` (HTTP \`403\`) and require a FamilySearch Center, affiliate library, or partner authorization. Unavailable or restricted reels fail cleanly with typed \`error_code\` values: \`IMAGE_RESTRICTED\` (HTTP \`403\` or \`accessControl\` restriction requiring a FamilySearch Center, affiliate library, or partner authorization), \`NOT_FOUND\` (HTTP \`404\`/\`410\` or \`--start\` past \`total_images\`), or \`IMAGE_UNAVAILABLE\` (HTTP \`200\` with 0 digitized frames or unavailable DAS payload). Pass any frame's \`locator\` (\`dgs:<DGS>.<FRAME>\` or \`dgs:<DGS>:<FRAME>\`) or \`apid\` (\`TH-...\`) directly to \`kinloom familysearch download\`, which includes resolved \`ark\`, \`dgs_number\`, and \`image_number\` in JSON output.
- \`catalog\` returns top-level \`items[]\` and \`warnings[]\` (unlike \`search\`, which returns \`hits[]\`), sends structured \`query=\` filter clauses (\`+place:"..."\` for \`--place\`, tokenized \`+keywords:"..."\` for \`--query\` / \`--subject\` / \`--keyword\` — conflicting \`--query\` and \`--keyword\` fail locally with \`INVALID_ARGUMENT\` exit \`2\`, \`+surname:"..."\` for \`--surname\`, and \`+author:"..."\` for \`--author\`) to Catalog v2 (\`/service/search/catalog/v2/search\`), normalizes both \`koha:\` and \`olib:\` item identifiers to bare IDs and canonical \`/search/catalog/<id>\` URLs, extracts authors from metadata or MARC-style title statements, filters \`score === 0\` fallback noise when a query is supplied, and exposes \`returned\`, \`total_is_corpus_estimate\`, \`available_online\` on each search item (\`true\`, \`false\`, or \`null\` when absent from search metadata), \`repositories\`, 9-digit zero-padded \`dgs_numbers\`, \`film_numbers\`, and \`score\`. Because Catalog v2 does not stem singular keywords (such as \`will\` vs \`wills\` or \`obituary\` vs \`obituaries\`), 0-hit catalog searches with singular genealogy keywords populate \`warnings[]\` with a plural retry suggestion. County-level \`catalog --place\` queries can omit city-cataloged municipal holdings, so query the city locality too when searching urban records. Because Catalog v2 search hits omit full film tables, pass \`catalog --id <ID>\` (numeric ID, \`koha:<ID>\`, or catalog URL) to fetch \`/service/search/catalog/item/<ID>\` directly and return \`available_online\`, 9-digit zero-padded \`dgs_numbers\`, \`film_numbers\`, and structured \`films[]\` entries (each with \`available_online\` and \`digital_film_rights\`). Note that catalog \`available_online: true\` or \`digital_film_rights\` \`UNREST\` indicates online digitization in FamilySearch Catalog and can still require FamilySearch Center, affiliate library, or partner authorization when downloading raw DAS frames.
- Idempotent GET requests across OAuth and browser transports retry HTTP \`429\` up to 3 times using bounded exponential backoff with jitter (honoring \`Retry-After\` when present, capped at 15 seconds) and emit typed error code \`RATE_LIMITED\` when rate limiting persists after retries exhaust.

## Zero anti-bot bypass policy

Kinloom never bypasses, automates, or solves login walls, MFA prompts, CAPTCHAs, Cloudflare challenges, or Imperva/Incapsula (\`Pardon Our Interruption\`) verification pages. If FamilySearch presents a challenge during any command, execution stops immediately with \`ANTI_BOT_CHALLENGE\`. Complete the check directly in your visible browser window before retrying.

## Genealogical Proof Standard and Living Privacy Rule

Treat FamilySearch Tree profiles as **Authored** works containing **Secondary** or **Indeterminate** information until corroborated against **Original** or **Derivative** historical records that supply **Primary** information and **Direct**, **Indirect**, or **Negative** evidence.

Follow the **Living Privacy Rule**: \`person\`, \`ancestry\`, \`dossier\`, and \`record\` outputs explicitly flag living or potentially living people (\`living: true\`, \`living_warning\`, or \`privacy_warning\`). Never copy living people's portraits, exact birth dates, street addresses, residence spans, or pronunciations into public Kinloom archives or public repositories. Stage verified findings in a Research Package (\`research/people/<person_id>/patch.json\`) before auditing and integrating.`,
};
