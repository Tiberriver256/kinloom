import type { EmbeddedGuide } from '../types.js';

export const GRPL_GUIDE: EmbeddedGuide = {
  id: 'grpl',
  command: 'grpl',
  category: 'state-archives',
  summary:
    'Search, inspect, and download Grand Rapids Public Library Digital Collections (digital.grpl.org) via human-in-the-loop Chrome CDP',
  body: `# Grand Rapids Public Library Digital Collections (GRPL)

Search, inspect, and download historical photographs, manuscripts, maps, and publications from Grand Rapids Public Library Digital Collections (\`https://digital.grpl.org/\`, CollectiveAccess Pawtucket2) via \`kinloom grpl\`. Every operation is read-only.

## Human-in-the-loop authentication policy

\`digital.grpl.org\` uses CollectiveAccess Pawtucket2 \`/Ban/confirm\` verification and Cloudflare protection. Kinloom never solves, computes, waits out, or bypasses any CAPTCHA or anti-bot gate:

- Run \`kinloom grpl auth --cdp-url auto\` (after enabling \`chrome://inspect/#remote-debugging\` in Chrome) or \`kinloom grpl auth\` to open a visible browser window at \`https://digital.grpl.org/Search/advanced/objects\`.
- Complete any \`/Ban/confirm\` or Cloudflare verification directly in the visible browser window.
- Subsequent read-only requests run inside the authenticated Chrome tab over localhost CDP so \`HttpOnly\` \`collectiveaccess\` and \`cf_clearance\` cookies stay in the browser.
- If a \`/Ban/confirm\` gate or Cloudflare challenge appears, \`kinloom grpl\` fails fast with \`BAN_GATE_ACTIVE\` or \`CLOUDFLARE_CHALLENGE\` and instructs you to run \`kinloom grpl auth\`.

## CLI usage (\`kinloom grpl\`)

### Authenticate and manage the local CDP bridge

\`\`\`bash
kinloom grpl auth --cdp-url auto --daemon
kinloom grpl auth --status --json
kinloom grpl auth --stop
\`\`\`

### Search, inspect, download, and build offline URLs

\`\`\`bash
kinloom grpl search "Grand Rapids City Hall" --type objects --limit 20 --json
kinloom grpl search --title "furniture exhibition" --date 1895 --cdp-url auto
kinloom grpl get 12345 --cdp-url auto --json
kinloom grpl download 12345 --out-dir ./research/scans --cdp-url auto --json
kinloom grpl url "1895 streetcar" --type objects
\`\`\`

Search and detail responses use SHA-256 disk caching under \`~/.cache/kinloom-grpl\` (override with \`KINLOOM_GRPL_CACHE_DIR\` or \`--refresh\`).

## Genealogical Proof Standard and Living Privacy Rule

- Classify GRPL archival records as **Original**, **Derivative**, or **Authored** sources before citing them.
- Follow the **Living Privacy Rule**: keep living people's portraits, exact birth dates, and private details out of public Kinloom archives.`,
};
