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

Use \`--mode browser\` when authenticating interactively without a Production App Key. Kinloom opens a visible Chromium window (\`headless: false\`, zero evasion flags) or attaches to your local Chrome DevTools Protocol port (\`--cdp-url http://127.0.0.1:9222\` or \`KINLOOM_FAMILYSEARCH_CDP_URL\`). Complete sign-in and any MFA prompt directly in the browser, then press Enter in the terminal.

\`\`\`bash
kinloom familysearch login --mode browser
kinloom familysearch login --mode browser --cdp-url http://127.0.0.1:9222
kinloom familysearch logout --all
\`\`\`

## CLI usage (\`kinloom familysearch\` / \`kinloom fs\`)

### Read Tree profiles, sources, ancestry, and memories

\`\`\`bash
kinloom familysearch person KWC1-234 --json
kinloom familysearch sources KWC1-234 --limit 25 --json
kinloom familysearch ancestry KWC1-234 --generations 4 --json
kinloom familysearch memories KWC1-234 --type photo --limit 10 --json
kinloom familysearch download 98765432 --out ./research/scans/mercer-portrait.jpg --json
\`\`\`

### Search historical records, Tree, Catalog, and Research Wiki

\`\`\`bash
kinloom familysearch search --scope records --given Alden --surname Mercer --birth-place "Michigan" --birth-year 1882 --limit 10 --json
kinloom familysearch search --scope tree --given Clara --surname Vance --json
kinloom familysearch record ark:/61903/1:1:ABCD-1234 --json
kinloom familysearch catalog --place "Kent County, Michigan" --limit 10 --json
kinloom familysearch catalog --wiki --query "Michigan Vital Records" --limit 5 --json
\`\`\`

## Zero anti-bot bypass policy

Kinloom never bypasses, automates, or solves login walls, MFA prompts, CAPTCHAs, Cloudflare challenges, or Imperva/Incapsula (\`Pardon Our Interruption\`) verification pages. If FamilySearch presents a challenge during any command, execution stops immediately with \`ANTI_BOT_CHALLENGE\`. Complete the check directly in your visible browser window before retrying.

## Genealogical Proof Standard and Living Privacy Rule

Treat FamilySearch Tree profiles as **Authored** works containing **Secondary** or **Indeterminate** information until corroborated against **Original** or **Derivative** historical records that supply **Primary** information and **Direct**, **Indirect**, or **Negative** evidence.

Follow the **Living Privacy Rule**: \`person\` and \`ancestry\` outputs explicitly flag \`living: true\` with a privacy warning. Never copy living people's portraits, exact birth dates, street addresses, residence spans, or pronunciations into public Kinloom archives or public repositories. Stage verified findings in a Research Package (\`research/people/<person_id>/patch.json\`) before auditing and integrating.`,
};
