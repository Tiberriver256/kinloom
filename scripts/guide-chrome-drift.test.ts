import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADMIN_COVER_TABLE_ROWS,
  BANNED_LEGACY_CAPABILITY_RULES,
  DEFAULT_OPTIONAL_FEATURE_LABEL,
  findLegacyCapabilityDrift,
  PART_METADATA,
} from '../apps/docs/app/lib/guideChrome.mjs';
import { generateGuideTypstSource } from '../apps/docs/scripts/build-guide-pdfs.mjs';
import { lintExtractedTextHygiene } from '../apps/docs/scripts/verify-guide-pdfs.mjs';
import {
  auditPrintStylesheet,
  scanBuiltWebCapabilityDrift,
  stripHtmlToVisibleText,
} from '../apps/docs/scripts/verify-guide-web.mjs';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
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

describe('guideChrome shared metadata and capability drift checks', () => {
  it('stores clean, drift-free default optional feature banner, part summaries, and admin cover rows', () => {
    expect(DEFAULT_OPTIONAL_FEATURE_LABEL).toContain('hosting helper');
    expect(findLegacyCapabilityDrift(DEFAULT_OPTIONAL_FEATURE_LABEL)).toEqual([]);

    for (const part of Object.values(PART_METADATA)) {
      expect(findLegacyCapabilityDrift(part.summary)).toEqual([]);
    }
    expect(PART_METADATA[4].summary).toContain('installed');
    expect(PART_METADATA[5].summary).toContain('rollback checkpoints');
    expect(PART_METADATA[5].summary).toContain('hosting helper');

    for (const row of ADMIN_COVER_TABLE_ROWS) {
      expect(findLegacyCapabilityDrift(`${row.section} ${row.description}`)).toEqual([]);
    }
    const updatesRow = ADMIN_COVER_TABLE_ROWS.find((row) => row.section === 'Updates & Backups');
    const pluginsRow = ADMIN_COVER_TABLE_ROWS.find((row) => row.section === 'Plugins & Publishing');
    expect(updatesRow?.description).toContain('software-only rollback checkpoints');
    expect(pluginsRow?.description).toContain('Configure installed optional features');
  });

  it('detects all banned legacy capability phrases including case and line-wrap variants', () => {
    expect(BANNED_LEGACY_CAPABILITY_RULES.length).toBeGreaterThanOrEqual(5);

    expect(findLegacyCapabilityDrift('Admins can run\nbackups from settings.')).toEqual([
      expect.objectContaining({ ruleId: 'run-backups' }),
    ]);
    expect(findLegacyCapabilityDrift('Enable optional\nfeatures and compile Family Books.')).toEqual([
      expect.objectContaining({ ruleId: 'enable-optional-features' }),
    ]);
    expect(
      findLegacyCapabilityDrift(
        'Optional archive feature — ask your archive administrator to\nturn it on if missing.'
      )
    ).toEqual([expect.objectContaining({ ruleId: 'ask-admin-turn-on' })]);
    expect(findLegacyCapabilityDrift('Explore features enabled by your administrator.')).toEqual([
      expect.objectContaining({ ruleId: 'enabled-by-admin' }),
    ]);
    expect(findLegacyCapabilityDrift('Use this tab to turn optional features on.')).toEqual([
      expect.objectContaining({ ruleId: 'turn-optional-features-on' }),
    ]);
    expect(findLegacyCapabilityDrift('Ask your site\nhost to install it if missing.')).toEqual([
      expect.objectContaining({ ruleId: 'site-host' }),
    ]);
  });

  it('flags banned legacy capability phrases in PDF extracted text hygiene linter', () => {
    const violations = lintExtractedTextHygiene([
      {
        physicalPage: 3,
        lines: [
          { text: 'Part 5: Managing your archive' },
          { text: 'Configure optional plugins, run' },
          { text: 'backups, and inspect diagnostics.' },
        ],
      },
    ]);

    expect(violations).toContainEqual(
      expect.objectContaining({
        code: 'CAPABILITY_DRIFT',
        severity: 'error',
        physicalPage: 3,
        measured: expect.objectContaining({ ruleId: 'run-backups' }),
      })
    );
  });

  it('flags banned legacy capability phrases in built web HTML output and passes clean HTML', () => {
    const distDir = createTempDir('kinloom-web-drift-');
    fs.mkdirSync(path.join(distDir, 'optional-features'), { recursive: true });

    fs.writeFileSync(
      path.join(distDir, 'optional-features', 'clean.html'),
      `<!doctype html><html><body><p class="kl-optional-feature">${DEFAULT_OPTIONAL_FEATURE_LABEL}</p></body></html>`,
      'utf8'
    );
    expect(scanBuiltWebCapabilityDrift(distDir)).toEqual([]);

    fs.writeFileSync(
      path.join(distDir, 'optional-features', 'regressed.html'),
      '<!doctype html><html><body><p class="kl-optional-feature">Optional archive feature &mdash; ask your archive administrator to turn it on if you do not see it.</p></body></html>',
      'utf8'
    );

    const findings = scanBuiltWebCapabilityDrift(distDir);
    expect(findings).toEqual([
      expect.objectContaining({
        file: 'optional-features/regressed.html',
        ruleId: 'ask-admin-turn-on',
      }),
    ]);
  });

  it('parses HTML via JSDOM without bad tag regexes or double entity unescaping', () => {
    const text = stripHtmlToVisibleText(
      '<!doctype html><html><head><style>.x{content:"run backups";}</style></head><body><script>const x = "run backups";</script ><p>Literal &amp;lt;script&amp;gt; &mdash; Clean</p><p>Next block</p></body></html>'
    );
    expect(text).toBe('Literal &lt;script&gt; — Clean Next block');

    const distDir = createTempDir('kinloom-web-script-');
    fs.writeFileSync(
      path.join(distDir, 'script-only.html'),
      '<!doctype html><html><body><script>const legacy = "run backups";</script ><p>Clean page copy.</p></body></html>',
      'utf8'
    );
    expect(scanBuiltWebCapabilityDrift(distDir)).toEqual([]);
  });

  it('uses shared default banner in PDF Typst output while preserving custom label overrides', () => {
    const typst = generateGuideTypstSource({
      bookTitle: 'Test Guide',
      shortTitle: 'Test Guide',
      subtitle: 'Test',
      editionLabel: 'Test Edition',
      isAdminSupplement: false,
      fonts: { serif: 'Caladea', sans: 'Noto Sans', mono: 'Noto Sans Mono' },
      pages: [
        {
          part: 4,
          route: '/optional-features/default-banner',
          label: 'page-optional-features-default-banner',
          title: 'Default banner page',
          audience: 'Everyone',
          optionalFeature: true,
          screenshot: null,
          ast: {
            type: 'root',
            children: [{ type: 'mdxJsxFlowElement', name: 'OptionalFeature', attributes: [], children: [] }],
          },
        },
        {
          part: 4,
          route: '/optional-features/custom-banner',
          label: 'page-optional-features-custom-banner',
          title: 'Custom banner page',
          audience: 'Editors',
          optionalFeature: true,
          screenshot: null,
          ast: {
            type: 'root',
            children: [
              {
                type: 'mdxJsxFlowElement',
                name: 'OptionalFeature',
                attributes: [
                  {
                    type: 'mdxJsxAttribute',
                    name: 'label',
                    value: 'Custom hosting-helper override banner.',
                  },
                ],
                children: [],
              },
            ],
          },
        },
      ],
    });

    expect(typst).toContain(DEFAULT_OPTIONAL_FEATURE_LABEL);
    expect(typst).toContain('Custom hosting-helper override banner.');
  });

  it('verifies print stylesheet rules in apps/docs/app/app.css and flags missing print rules', () => {
    const appCssPath = path.resolve(import.meta.dirname, '..', 'apps', 'docs', 'app', 'app.css');
    const appCss = fs.readFileSync(appCssPath, 'utf8');
    expect(auditPrintStylesheet(appCss)).toEqual([]);

    const missingFindings = auditPrintStylesheet('body { color: black; }');
    expect(missingFindings).toEqual(['Missing @media print block in apps/docs/app/app.css']);

    const incompleteFindings = auditPrintStylesheet('@media print { #nd-sidebar { display: none; } }');
    expect(incompleteFindings.some((msg) => msg.includes('#nd-subnav'))).toBe(true);
    expect(incompleteFindings.some((msg) => msg.includes('.kl-toc-part:not([open])::details-content'))).toBe(
      true
    );
    expect(incompleteFindings.some((msg) => msg.includes('.kl-guide-figure'))).toBe(true);
    expect(incompleteFindings.some((msg) => msg.includes('.kl-guide-callout'))).toBe(true);
  });
});
