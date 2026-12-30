import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeFleschKincaidGradeLevel,
  countSyllables,
  lintUserGuidePage,
  readImageDimensions,
  runUserGuideCheck,
  toGuideRouteFromRelPath,
} from './check-user-guide.mjs';

const tempDirs: string[] = [];

function createTempRepoWithPng(filename: string, width = 1280, height = 800, byteSize = 4096): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-user-guide-test-'));
  tempDirs.push(dir);
  const imgDir = path.join(dir, 'apps', 'docs', 'public', 'images');
  fs.mkdirSync(imgDir, { recursive: true });
  const buf = Buffer.alloc(byteSize, 0);
  // PNG header + IHDR chunk with exact width/height
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  fs.writeFileSync(path.join(imgDir, filename), buf);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const VALID_PAGE = `---
title: Explore the Family Tree
description: Switch tree layouts, filter family branches, and inspect lineage details.
part: 2
audience: Everyone
optionalFeature: false
route: /tree
screenshot: family-tree.png
---

# Explore the Family Tree

View how generations connect across your archive using a list, chart, or loom layout.

![Family Tree chart view showing toolbar toggles and lineage branches](/images/family-tree.png)

## Switch views and trace a line

1. In the top bar, select **Tree**.
2. Choose **List**, **Chart**, or **Loom**.
3. Switch between **Direct Line** and **Full Tree**.
4. Select any relative card to open the **Focus Drawer**.
5. Select **Clear focus** to reset the view.

<Callout type="tip">
Drag inside the **Overview** minimap to move across wide branches.
</Callout>

<Callout type="note">
Collapsed sibling groups show an **Other children** badge.
</Callout>

## Related tasks

- [Welcome to your family archive](/getting-started/welcome)
- [Add family members and change roles](/admin/members-and-roles)
`;

describe('check-user-guide contract linter', () => {
  it('passes a compliant page with a valid PNG screenshot', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set([
      '/getting-started/welcome',
      '/exploring/family-tree',
      '/admin/members-and-roles',
    ]);

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: VALID_PAGE,
      rootDir: dir,
      knownRoutes,
    });

    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('rejects titles > 60 chars, banned jargon, and H1 mismatches', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const bad = VALID_PAGE.replace(
      'title: Explore the Family Tree',
      'title: Inspect photos in the Lightbox with GEDCOM and WebMCP support for every relative'
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: bad,
      rootDir: dir,
      knownRoutes: new Set(['/getting-started/welcome', '/admin/members-and-roles']),
    });

    const rules = issues.map((i) => i.rule);
    expect(rules).toContain('user-guide/title-length');
    expect(rules).toContain('user-guide/title-banned-jargon');
    expect(rules).toContain('user-guide/h1-matches-title');
  });

  it('rejects >= 2 screenshots, disallowed JSX, > 8 steps, and broken links', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const bad = `---
title: Explore the Family Tree
description: Switch tree layouts and inspect lineage details.
part: 2
audience: Everyone
optionalFeature: false
route: /tree
screenshot: family-tree.png
---

# Explore the Family Tree

View how generations connect across your archive.

![First screenshot of the Family Tree](/images/family-tree.png)

![Second screenshot of the Family Tree](/images/family-tree.png)

<CustomWidget foo="bar" />

## Overview

1. Step one.
2. Step two.
3. Step three.
4. Step four.
5. Step five.
6. Step six.
7. Step seven.
8. Step eight.
9. Step nine.

## Related tasks

- [Missing page](/does-not-exist)
- [Also missing](/still-missing)
`;

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: bad,
      rootDir: dir,
      knownRoutes: new Set(['/exploring/family-tree']),
    });

    const errorRules = issues.filter((i) => i.severity === 'error').map((i) => i.rule);
    expect(errorRules).toContain('user-guide/screenshot-cap');
    expect(errorRules).toContain('user-guide/jsx-allowlist');
    expect(errorRules).toContain('user-guide/generic-h2');
    expect(errorRules).toContain('user-guide/step-count-max');
    expect(errorRules).toContain('user-guide/broken-internal-link');
  });

  it('rejects minimizing words, non-neutral verbs, personal email leaks, and excess callouts', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const leakedEmail = ['bob', ['gmail', 'com'].join('.')].join('@');
    const bad = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      `Simply click on **Tree** or email ${leakedEmail} to check primary sources.`
    ).replace(
      '## Related tasks',
      `<Callout type="tip">
First sentence. Second sentence. Third sentence.
</Callout>

## Related tasks`
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: bad,
      rootDir: dir,
      knownRoutes: new Set(['/getting-started/welcome', '/admin/members-and-roles']),
    });

    const errorRules = issues.filter((i) => i.severity === 'error').map((i) => i.rule);
    expect(errorRules).toContain('user-guide/minimizing-word');
    expect(errorRules).toContain('user-guide/input-neutral-verb');
    expect(errorRules).toContain('user-guide/gps-terminology');
    expect(errorRules).toContain('user-guide/private-leak');
    expect(errorRules).toContain('user-guide/non-synthetic-email');
    expect(errorRules).toContain('user-guide/callout-tip-cap');
    expect(errorRules).toContain('user-guide/callout-length');
  });

  it('reads PNG dimensions accurately and maps content paths to guide routes', () => {
    const dir = createTempRepoWithPng('sample.png', 2560, 1600, 8192);
    const dims = readImageDimensions(path.join(dir, 'apps', 'docs', 'public', 'images', 'sample.png'));
    expect(dims).toEqual({ format: 'png', width: 2560, height: 1600, byteLength: 8192 });
    expect(toGuideRouteFromRelPath('apps/docs/content/docs/getting-started/welcome.mdx')).toBe(
      '/getting-started/welcome'
    );
  });

  it('rejects banned jargon, strict prose violations, and inclusive-language errors in frontmatter.description', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const bad = VALID_PAGE.replace(
      'description: Switch tree layouts, filter family branches, and inspect lineage details.',
      'description: Simply click on the GEDCOM whitelist to inspect primary sources in the reading room.'
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: bad,
      rootDir: dir,
      knownRoutes: new Set(['/getting-started/welcome', '/admin/members-and-roles']),
    });

    const errorRules = issues.filter((i) => i.severity === 'error').map((i) => i.rule);
    expect(errorRules).toContain('user-guide/description-banned-jargon');
    expect(errorRules).toContain('user-guide/minimizing-word');
    expect(errorRules).toContain('user-guide/input-neutral-verb');
    expect(errorRules).toContain('user-guide/gps-terminology');
    expect(errorRules).toContain('kinloom/inclusive-language');
    expect(issues.map((i) => i.rule)).toContain('kinloom/ubiquitous-language');
  });

  it('enforces UI_ONLY_PROSE_RULES on Parts 1 to 4 while exempting Part 5 administrator pages', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const part2Bad = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'On server-hosted archives, rotate feed links to replace private tokens for specialty stories.'
    );
    const part2Issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: part2Bad,
      rootDir: dir,
      knownRoutes,
    });
    const part2Errors = part2Issues.filter((i) => i.severity === 'error');
    expect(part2Errors.some((i) => i.rule === 'kinloom/ui-ubiquitous-language')).toBe(true);
    expect(
      part2Errors.filter((i) => i.rule === 'kinloom/ui-ubiquitous-language').length
    ).toBeGreaterThanOrEqual(4);

    const part5Admin = part2Bad
      .replace('part: 2', 'part: 5')
      .replace('audience: Everyone', 'audience: Administrators');
    const part5Issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/hosting-setup.mdx',
      rawSource: part5Admin,
      rootDir: dir,
      knownRoutes,
    });
    expect(part5Issues.filter((i) => i.rule === 'kinloom/ui-ubiquitous-language')).toEqual([]);
  });

  it('requires imperative verbs on procedure H2 headings while allowing descriptive non-procedure H2 headings', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const badProcHeading = VALID_PAGE.replace(
      '## Switch views and trace a line',
      '## Tree layouts and lineage branches'
    );
    const badIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: badProcHeading,
      rootDir: dir,
      knownRoutes,
    });
    expect(badIssues.filter((i) => i.severity === 'error').map((i) => i.rule)).toContain(
      'user-guide/procedure-h2-imperative'
    );

    const withReferenceH2 = VALID_PAGE.replace(
      '## Switch views and trace a line',
      `## Available tree layouts

Choose between List, Chart, and Loom views depending on branch width.

## Find, filter, and trace a family line`
    );
    const okIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: withReferenceH2,
      rootDir: dir,
      knownRoutes,
    });
    expect(okIssues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('flags unglossed technical terms on first use and passes when glossed in prose or beside bold UI labels', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const unglossed = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'Select **View Diff** to inspect the GEDCOM record or open **Copy JSON Config**.'
    );
    const unglossedIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: unglossed,
      rootDir: dir,
      knownRoutes,
    });
    const unglossedErrors = unglossedIssues.filter((i) => i.rule === 'user-guide/unglossed-term');
    expect(unglossedErrors).toHaveLength(3);
    expect(unglossedErrors.map((i) => i.message).join('\n')).toContain("'Diff'");
    expect(unglossedErrors.map((i) => i.message).join('\n')).toContain("'GEDCOM'");
    expect(unglossedErrors.map((i) => i.message).join('\n')).toContain("'JSON'");

    const glossed = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'Select **View Diff** (before-and-after changes) for the GEDCOM (standard family-tree exchange format) file.'
    ).replace(
      'Choose **List**, **Chart**, or **Loom**.',
      'Use **Copy JSON Config** (setup text), then re-open GEDCOM later without repeating the gloss.'
    );
    const glossedIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: glossed,
      rootDir: dir,
      knownRoutes,
    });
    expect(glossedIssues.filter((i) => i.rule === 'user-guide/unglossed-term')).toEqual([]);

    const trackedAdminUnglossed = VALID_PAGE.replace('part: 2', 'part: 5')
      .replace('audience: Everyone', 'audience: Administrators')
      .replace('In the top bar, select **Tree**.', 'Enter ISO-2 and POD settings with a UTC timestamp.');
    const trackedAdminIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/order-printed-books.mdx',
      rawSource: trackedAdminUnglossed,
      rootDir: dir,
      knownRoutes,
    });
    expect(trackedAdminIssues.filter((i) => i.rule === 'user-guide/unglossed-term')).toHaveLength(3);
  });

  it('reports non-blocking warnings for >24-word sentences across callouts, lead paragraphs, bullets, body paragraphs, and steps', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const longLead =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five.';
    const longBullet =
      'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega extra.';
    const longBody =
      'Every family member browsing this archive page can review birth dates, marriage records, photographs, oral histories, source citations, and historical maps across every recorded generation in detail.';
    const longStep =
      'Open the navigation toolbar at the top of the screen and select every filter button before reviewing each individual branch card in the full family tree view.';
    const longCallout =
      'Archives accept JPEG, PNG, and GIF images up to fifteen megabytes alongside PDF documents and spoken audio recordings when editors upload verified historical family materials.';

    const page = `---
title: Explore the Family Tree
description: Switch tree layouts, filter family branches, and inspect lineage details.
part: 2
audience: Everyone
optionalFeature: false
route: /tree
screenshot: family-tree.png
---

# Explore the Family Tree

${longLead}

${longBody}

- ${longBullet}

![Family Tree chart view showing toolbar toggles and lineage branches](/images/family-tree.png)

## Switch views and trace a line

1. ${longStep}
2. Choose **List**, **Chart**, or **Loom**.
3. Switch between **Direct Line** and **Full Tree**.
4. Select any relative card to open the **Focus Drawer**.

<Callout type="tip">
${longCallout}
</Callout>

## Related tasks

- [Welcome to your family archive](/getting-started/welcome)
- [Add family members and change roles](/admin/members-and-roles)
`;

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: page,
      rootDir: dir,
      knownRoutes: new Set(['/getting-started/welcome', '/admin/members-and-roles']),
    });

    const lengthWarnings = issues.filter(
      (i) => i.severity === 'warning' && i.rule === 'user-guide/sentence-length'
    );
    expect(lengthWarnings.map((w) => w.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Lead paragraph has a 25-word sentence'),
        expect.stringContaining('Paragraph has a 27-word sentence'),
        expect.stringContaining('Bullet has a 25-word sentence'),
        expect.stringContaining('Step 1 has a 27-word sentence'),
        expect.stringContaining('Callout has a 25-word sentence'),
      ])
    );

    const docsDir = path.join(dir, 'apps', 'docs', 'content', 'docs', 'exploring');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(
      path.join(docsDir, 'family-tree.mdx'),
      page
        .replace('(/getting-started/welcome)', '(/exploring/family-tree)')
        .replace('(/admin/members-and-roles)', '(/exploring/family-tree)'),
      'utf8'
    );
    const result = runUserGuideCheck({ rootDir: dir });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.warnings.some((w) => w.rule === 'user-guide/sentence-length')).toBe(true);
  });

  it('emits advisory warnings for 21-24 word sentences and exempts Markdown tables and inline code spans', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const twentyTwoWords =
      'Drag inside the **Overview** minimap on wide desktop screens to move smoothly across large multi-generation family branches without losing your current focus.';
    const longTableCell =
      'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven.';

    const page = VALID_PAGE.replace(
      'Drag inside the **Overview** minimap to move across wide branches.',
      twentyTwoWords
    )
      .replace(
        '## Switch views and trace a line',
        `## Compare options

| Option | Details |
| --- | --- |
| **Table row** | ${longTableCell} |

## Switch views and trace a line`
      )
      .replace(
        'Select **Clear focus** to reset the view.',
        'Enter `approx. 1890 or 1880s --flag-one --flag-two --flag-three --flag-four --flag-five` in the field to filter.'
      );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: page,
      rootDir: dir,
      knownRoutes: new Set(['/getting-started/welcome', '/admin/members-and-roles']),
    });

    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const lengthWarnings = issues.filter(
      (i) => i.severity === 'warning' && i.rule === 'user-guide/sentence-length'
    );
    expect(lengthWarnings).toHaveLength(1);
    expect(lengthWarnings[0]?.message).toContain('Callout has a 22-word sentence');
  });

  it('rejects unglossed tracked technical terms in frontmatter.description and passes glossed or plain descriptions', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const unglossedSvg = VALID_PAGE.replace(
      'description: Switch tree layouts, filter family branches, and inspect lineage details.',
      'description: Design a printable family poster for deceased relatives, then save PDF, PNG, or SVG.'
    );
    const svgIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/wall-print.mdx',
      rawSource: unglossedSvg,
      rootDir: dir,
      knownRoutes,
    });
    const svgGlossErrors = svgIssues.filter((i) => i.rule === 'user-guide/unglossed-term');
    expect(svgGlossErrors).toHaveLength(1);
    expect(svgGlossErrors[0]?.message).toContain("Frontmatter description: Technical term 'SVG'");

    const unglossedCli = VALID_PAGE.replace(
      'description: Switch tree layouts, filter family branches, and inspect lineage details.',
      'description: Connect Claude, ChatGPT, or Gemini CLI to ask read-only questions about deceased ancestors.'
    );
    const cliIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/optional-features/ai-assistants.mdx',
      rawSource: unglossedCli,
      rootDir: dir,
      knownRoutes,
    });
    const cliGlossErrors = cliIssues.filter((i) => i.rule === 'user-guide/unglossed-term');
    expect(cliGlossErrors).toHaveLength(1);
    expect(cliGlossErrors[0]?.message).toContain("Frontmatter description: Technical term 'CLI'");

    const glossedDescription = VALID_PAGE.replace(
      'description: Switch tree layouts, filter family branches, and inspect lineage details.',
      'description: Export a family poster as an SVG (scalable vector file) or connect a CLI (command-line tool).'
    );
    const glossedIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/wall-print.mdx',
      rawSource: glossedDescription,
      rootDir: dir,
      knownRoutes,
    });
    expect(glossedIssues.filter((i) => i.rule === 'user-guide/unglossed-term')).toEqual([]);
  });

  it('enforces gloss checks across Part 5 admin pages outside order-printed-books.mdx and all newly tracked media/admin terms', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const adminUnglossed = VALID_PAGE.replace('part: 2', 'part: 5')
      .replace('audience: Everyone', 'audience: Administrators')
      .replace(
        'In the top bar, select **Tree**.',
        'Set **Schedule timezone (IANA)**, **Resend API key**, **Svix webhook secret**, **HMAC secret**, and UTC trends.'
      )
      .replace(
        'Choose **List**, **Chart**, or **Loom**.',
        'Inspect **Observability**, **Remote MCP**, and **WebMCP** cards.'
      );
    const adminIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/weekly-updates-admin.mdx',
      rawSource: adminUnglossed,
      rootDir: dir,
      knownRoutes,
    });
    const adminGlossErrors = adminIssues.filter((i) => i.rule === 'user-guide/unglossed-term');
    expect(adminGlossErrors).toHaveLength(8);
    const adminMsg = adminGlossErrors.map((i) => i.message).join('\n');
    for (const term of ['IANA', 'API key', 'webhook', 'HMAC', 'UTC', 'Observability', 'MCP', 'WebMCP']) {
      expect(adminMsg).toContain(`'${term}'`);
    }

    const adminGlossed = VALID_PAGE.replace('part: 2', 'part: 5')
      .replace('audience: Everyone', 'audience: Administrators')
      .replace(
        'In the top bar, select **Tree**.',
        'Set **Schedule timezone (IANA)** (region timezone name), **Resend API key** (service access credential), **Svix webhook secret** (automated delivery notification), **HMAC secret** (tamper-proof signing key), and UTC (Coordinated Universal Time) trends.'
      )
      .replace(
        'Choose **List**, **Chart**, or **Loom**.',
        'Inspect **Observability** (server health and logs), **Remote MCP** (AI assistant connection protocol), and **WebMCP** (in-browser AI tools) cards.'
      );
    const adminGlossedIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/weekly-updates-admin.mdx',
      rawSource: adminGlossed,
      rootDir: dir,
      knownRoutes,
    });
    expect(adminGlossedIssues.filter((i) => i.rule === 'user-guide/unglossed-term')).toEqual([]);

    const mediaUnglossed = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'Convert TIFF scans at 300 DPI without GPS tags, or upload WebP, WebM, OGG, and WAV files.'
    );
    const mediaIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/collaborating/upload-media.mdx',
      rawSource: mediaUnglossed,
      rootDir: dir,
      knownRoutes,
    });
    const mediaGlossErrors = mediaIssues.filter((i) => i.rule === 'user-guide/unglossed-term');
    expect(mediaGlossErrors).toHaveLength(7);
    const mediaMsg = mediaGlossErrors.map((i) => i.message).join('\n');
    for (const term of ['TIFF', 'DPI', 'GPS', 'WebP', 'WebM', 'OGG', 'WAV']) {
      expect(mediaMsg).toContain(`'${term}'`);
    }

    const mediaGlossed = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'Convert TIFF (uncompressed archival image) scans at 300 DPI (dots per inch) without GPS (location coordinates), or upload WebP (modern web image), WebM (web video), OGG (open audio), and WAV (uncompressed audio).'
    );
    const mediaGlossedIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/collaborating/upload-media.mdx',
      rawSource: mediaGlossed,
      rootDir: dir,
      knownRoutes,
    });
    expect(mediaGlossedIssues.filter((i) => i.rule === 'user-guide/unglossed-term')).toEqual([]);
  });

  it('enforces per-step word limits (user-guide/step-word-max > 45 error, user-guide/step-word-target 36-45 warning)', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    // 36 words -> advisory warning only (exact lower boundary)
    const warnStep =
      'Open the top bar and pick **Tree** to view your shared lines. Pick **List**, **Chart**, or **Loom** to match the size of the branch on your screen, then choose a relative card to inspect their facts.';
    // 47 words -> blocking error
    const failStep =
      'Open the top bar and pick **Tree** to view your shared lines. Pick **List**, **Chart**, or **Loom** to match the size of the branch on your screen. Then choose a relative card, check their birth date, review their notes, and pick **Clear focus** to reset the view.';

    const page = VALID_PAGE.replace('In the top bar, select **Tree**.', warnStep).replace(
      'Choose **List**, **Chart**, or **Loom**.',
      failStep
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: page,
      rootDir: dir,
      knownRoutes,
    });

    const stepErrors = issues.filter((i) => i.severity === 'error' && i.rule === 'user-guide/step-word-max');
    const stepWarnings = issues.filter(
      (i) => i.severity === 'warning' && i.rule === 'user-guide/step-word-target'
    );

    expect(stepErrors).toHaveLength(1);
    expect(stepErrors[0]?.message).toContain('Step 2 has 47 words (max 45');
    expect(stepErrors[0]?.line).toBe(20);

    expect(stepWarnings).toHaveLength(1);
    expect(stepWarnings[0]?.message).toContain('Step 1 has 36 words (target <= 35; max 45)');
    expect(stepWarnings[0]?.line).toBe(19);

    // Passing fixture (VALID_PAGE has <= 10 words per step)
    const cleanIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: VALID_PAGE,
      rootDir: dir,
      knownRoutes,
    });
    expect(
      cleanIssues.filter(
        (i) => i.rule === 'user-guide/step-word-max' || i.rule === 'user-guide/step-word-target'
      )
    ).toEqual([]);
  });

  it('computes deterministic syllables and Flesch-Kincaid Grade Level scores', () => {
    expect(countSyllables('cat')).toBe(1);
    expect(countSyllables('tree')).toBe(1);
    expect(countSyllables('family')).toBe(3);
    expect(countSyllables('archive')).toBe(2);
    expect(countSyllables('administration')).toBe(5);
    expect(countSyllables('unsubscribe')).toBe(3);

    const simple = computeFleschKincaidGradeLevel(['Open the tree. Pick a name. Read the note.']);
    expect(simple.totalSentences).toBe(3);
    expect(simple.totalWords).toBe(9);
    expect(simple.gradeLevel).toBeLessThan(3);

    const dense = computeFleschKincaidGradeLevel([
      'Administrators configure organizational authentication documentation and automated cryptographic notification verification parameters.',
    ]);
    expect(dense.totalSentences).toBe(1);
    expect(dense.gradeLevel).toBeGreaterThan(15);

    const empty = computeFleschKincaidGradeLevel(['']);
    expect(empty.gradeLevel).toBe(0);
  });

  it('emits advisory page-level FKGL warnings (never errors), excludes bolded UI labels and tables, and enforces the minimum word floor', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    // Passing fixture (VALID_PAGE)
    const passIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: VALID_PAGE,
      rootDir: dir,
      knownRoutes,
    });
    expect(
      passIssues.filter(
        (i) => i.rule === 'user-guide/page-fkgl-max' || i.rule === 'user-guide/page-fkgl-target'
      )
    ).toEqual([]);

    // Advisory target warning fixture (FKGL between 10.0 and 10.99, >= 50 non-bold words)
    const warningPage = VALID_PAGE.replace(
      'View how generations connect across your archive using a list, chart, or loom layout.',
      'Explore multigenerational connections across your historical archive using list, chart, or loom layouts.'
    )
      .replace(
        'In the top bar, select **Tree**.',
        'Open the navigation toolbar and select **Tree** to view the layout.'
      )
      .replace(
        'Choose **List**, **Chart**, or **Loom**.',
        'Evaluate **List**, **Chart**, or **Loom** layouts depending on generational breadth and branching.'
      )
      .replace(
        'Switch between **Direct Line** and **Full Tree**.',
        'Switch between **Direct Line** and **Full Tree** configurations whenever reviewing distant relatives.'
      )
      .replace(
        'Select any relative card to open the **Focus Drawer**.',
        'Select any biographical summary card to inspect the **Focus Drawer** panel.'
      )
      .replace(
        'Select **Clear focus** to reset the view.',
        'Select **Clear focus** to restore the default orientation across your family archive.'
      );

    const warnIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: warningPage,
      rootDir: dir,
      knownRoutes,
    });
    expect(warnIssues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(warnIssues.filter((i) => i.rule === 'user-guide/page-fkgl-max')).toEqual([]);
    const targetWarnings = warnIssues.filter(
      (i) => i.severity === 'warning' && i.rule === 'user-guide/page-fkgl-target'
    );
    expect(targetWarnings).toHaveLength(1);
    expect(targetWarnings[0]?.message).toContain('advisory; target < 10.0');

    // High-FKGL fixture (FKGL >= 11.0) -> advisory warning only, NOT a blocking error
    const highFkglPage = warningPage
      .replace(
        'Drag inside the **Overview** minimap to move across wide branches.',
        'Reposition the navigational viewport continuously across multidimensional genealogical configurations.'
      )
      .replace(
        'Collapsed sibling groups show an **Other children** badge.',
        'Consolidated collateral descendant clusters automatically indicate supplementary biographical relationships.'
      );

    const highFkglIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: highFkglPage,
      rootDir: dir,
      knownRoutes,
    });
    expect(highFkglIssues.filter((i) => i.severity === 'error')).toEqual([]);
    const maxWarnings = highFkglIssues.filter(
      (i) => i.severity === 'warning' && i.rule === 'user-guide/page-fkgl-max'
    );
    expect(maxWarnings).toHaveLength(1);
    expect(maxWarnings[0]?.message).toContain('advisory; target < 10.0, high >= 11.0');

    // Bolded UI labels with multi-syllable words do not trigger FKGL warnings
    const withLongUiLabels = VALID_PAGE.replace(
      'In the top bar, select **Tree**.',
      'Open **Archival Hardcover Book Publishing Administration** and select **Live Prepress Spread Configuration**.'
    ).replace(
      'Choose **List**, **Chart**, or **Loom**.',
      'Check **Automatic Cryptographic Notification Verification Parameters** and **Organizational Authentication Settings**.'
    );
    const uiLabelIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: withLongUiLabels,
      rootDir: dir,
      knownRoutes,
    });
    expect(
      uiLabelIssues.filter(
        (i) => i.rule === 'user-guide/page-fkgl-max' || i.rule === 'user-guide/page-fkgl-target'
      )
    ).toEqual([]);

    // Short page below the 50-word floor does not trigger FKGL warnings even with dense words
    const shortDensePage = `---
title: Explore the Family Tree
description: Switch tree layouts and inspect lineage details.
part: 2
audience: Everyone
optionalFeature: false
route: /tree
screenshot: family-tree.png
---

# Explore the Family Tree

Inspect multidimensional genealogical configurations.

![Family Tree chart view showing toolbar toggles and lineage branches](/images/family-tree.png)

## Switch views

1. Open **Tree** authentication parameters.
2. Evaluate organizational documentation.
3. Verify cryptographic synchronization.
4. Confirm configurational standardization.

## Related tasks

- [Welcome to your family archive](/getting-started/welcome)
- [Add family members and change roles](/admin/members-and-roles)
`;
    const shortIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: shortDensePage,
      rootDir: dir,
      knownRoutes,
    });
    expect(
      shortIssues.filter(
        (i) => i.rule === 'user-guide/page-fkgl-max' || i.rule === 'user-guide/page-fkgl-target'
      )
    ).toEqual([]);

    // Tables with dense technical terms do not trigger page-fkgl-max
    const withDenseTable = VALID_PAGE.replace(
      '## Switch views and trace a line',
      `## Compare layout parameters

| Parameter | Description |
| --- | --- |
| **Multidimensionality** | Organizational computational configurational parameterization documentation verification. |
| **Synchronization** | Automated cryptographic notification authentication initialization specifications. |

## Switch views and trace a line`
    );
    const tableIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: withDenseTable,
      rootDir: dir,
      knownRoutes,
    });
    expect(tableIssues.filter((i) => i.rule === 'user-guide/page-fkgl-max')).toEqual([]);
  });

  it('requires route: /podcast frontmatter on podcast-subscription.mdx without locking prose substrings', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const missingPodcastRoute = VALID_PAGE.replace('route: /tree', 'route: null');
    const missingRouteIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/optional-features/podcast-subscription.mdx',
      rawSource: missingPodcastRoute,
      rootDir: dir,
      knownRoutes,
    });
    expect(missingRouteIssues.filter((i) => i.severity === 'error').map((i) => i.rule)).toContain(
      'user-guide/podcast-route-missing'
    );

    const compliantPodcast = VALID_PAGE.replace('route: /tree', 'route: /podcast');
    const compliantPodcastIssues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/optional-features/podcast-subscription.mdx',
      rawSource: compliantPodcast,
      rootDir: dir,
      knownRoutes,
    });
    expect(compliantPodcastIssues.filter((i) => i.rule === 'user-guide/podcast-route-missing')).toEqual([]);
  });

  it('honors MDX disable regions for prose rules in Step 7 while still enforcing privacy checks', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const withDisabledRegion = VALID_PAGE.replace(
      'Select any relative card to open the **Focus Drawer**.',
      [
        '{/* check-prose-disable */}',
        'Simply click on this static archive button and email private.person@not-synthetic.invalid about SecretRelative.',
        '{/* check-prose-enable */}',
      ].join('\n')
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: withDisabledRegion,
      rootDir: dir,
      knownRoutes,
      extraBlocklistTerms: ['SecretRelative'],
    });

    const rules = issues.map((i) => i.rule);
    expect(rules).not.toContain('user-guide/minimizing-word');
    expect(rules).not.toContain('user-guide/input-neutral-verb');
    expect(rules).not.toContain('kinloom/ui-ubiquitous-language');
    expect(rules).toContain('user-guide/non-synthetic-email');
    expect(rules).toContain('user-guide/private-blocklist');
  });

  it('does not falsely split descriptions containing Est., U.S., decimals, or numbered labels', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const withAbbrevDesc = VALID_PAGE.replace(
      'description: Switch tree layouts, trace a direct line, and inspect relatives in the Focus Drawer.',
      'description: Compare Est. 1850 U.S. Census records with GEDCOM 7.0 exports and 1. Direct or 2. Indirect labels.'
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/exploring/family-tree.mdx',
      rawSource: withAbbrevDesc,
      rootDir: dir,
      knownRoutes,
    });
    expect(issues.filter((i) => i.rule === 'user-guide/description-single-sentence')).toEqual([]);
  });

  it('flags site-update stale UI labels and data-snapshot rollback claims in frontmatter title, description, alt text, steps, and callouts with exact counts and lines', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const driftedPage = VALID_PAGE.replace(
      'title: Explore the Family Tree',
      'title: Manage pre-update backup checkpoints'
    )
      .replace(
        'description: Switch tree layouts, filter family branches, and inspect lineage details.',
        'description: Restore an optional archive-data snapshot after updates.'
      )
      .replace(
        '![Family Tree chart view showing toolbar toggles and lineage branches](/images/family-tree.png)',
        '![Admin Updates tab showing Safety Checkpoints & Rollback](/images/family-tree.png)'
      )
      .replace(
        '1. In the top bar, select **Tree**.',
        '1. Keep **Save a backup checkpoint before updating** checked.'
      )
      .replace(
        '2. Choose **List**, **Chart**, or **Loom**.',
        '2. Select **Confirm Restore v1.6.9** and leave **Also restore family archive data** unchecked.'
      )
      .replace(
        '## Related tasks',
        `<Callout type="tip">
Keep **Always create a data backup checkpoint before updating** checked. Use **Export** or Cloudflare D1 Time Travel for recovery.
</Callout>

## Related tasks`
      );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/updates-and-backups.mdx',
      rawSource: driftedPage,
      rootDir: dir,
      knownRoutes,
    });

    const driftErrors = issues.filter(
      (i) =>
        i.severity === 'error' &&
        (i.rule === 'user-guide/site-update-stale-ui-label' ||
          i.rule === 'user-guide/site-update-data-rollback-drift')
    );

    const driftedLines = driftedPage.split('\n');
    const lineOf = (needle: string) => driftedLines.findIndex((l) => l.includes(needle)) + 1;

    expect(driftErrors).toHaveLength(8);
    expect(driftErrors).toEqual([
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: 1,
        message: expect.stringContaining('pre-update version checkpoint'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-data-rollback-drift',
        line: 1,
        message: expect.stringContaining('optional archive-data snapshot'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Safety Checkpoints & Rollback'),
        message: expect.stringContaining('Version Checkpoints & Rollback'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Save a backup checkpoint before updating'),
        message: expect.stringContaining('Record a version checkpoint before updating'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Confirm Restore v1.6.9'),
        message: expect.stringContaining('Confirm Restore v…'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Also restore family archive data'),
        message: expect.stringContaining('Also restore family archive data'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Always create a data backup checkpoint before updating'),
        message: expect.stringContaining('Always record a version checkpoint before updating'),
      }),
      expect.objectContaining({
        rule: 'user-guide/site-update-stale-ui-label',
        line: lineOf('Use **Export** or Cloudflare D1 Time Travel'),
        message: expect.stringContaining("Nonexistent Admin UI 'Export' button"),
      }),
    ]);
  });

  it('ignores inline code non-bridging, unrelated Confirm Restore, MDX comments, disabled lines, link destinations, and tilde fences in site-update drift checks', () => {
    const dir = createTempRepoWithPng('family-tree.png');
    const knownRoutes = new Set(['/getting-started/welcome', '/admin/members-and-roles']);

    const safePage = VALID_PAGE.replace(
      'Select any relative card to open the **Focus Drawer**.',
      [
        'Pass optional `--flag` data snapshot without bridging across inline code.',
        'Select **Confirm Restore** to recover an item from Trash.',
        'See [Updates](/admin/members-and-roles#pre-update-backup-checkpoints) for details.',
        'Inline code like `Safety Checkpoints & Rollback` and `optional data snapshot` stays ignored.',
        '{/* Safety Checkpoints & Rollback */}',
        '{/*',
        'Always create a data backup checkpoint before updating',
        'Optional (with data snapshot)',
        '*/}',
        '{/* check-prose-disable */}',
        'Save a backup checkpoint before updating and Confirm Restore v1.6.9',
        '{/* check-prose-enable */}',
        '```md',
        'Safety Checkpoints & Rollback inside backtick fence.',
        '```',
        '~~~md',
        'Optional (with data snapshot) and data-snapshot rollback inside tilde fence.',
        '~~~',
      ].join('\n')
    );

    const issues = lintUserGuidePage({
      relFile: 'apps/docs/content/docs/admin/updates-and-backups.mdx',
      rawSource: safePage,
      rootDir: dir,
      knownRoutes,
    });

    expect(
      issues.filter(
        (i) =>
          i.rule === 'user-guide/site-update-stale-ui-label' ||
          i.rule === 'user-guide/site-update-data-rollback-drift'
      )
    ).toEqual([]);
  });
});
