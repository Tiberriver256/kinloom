import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditDesignDocTokenParity, extractDesignDocHexTokens, runContrastAudit } from './check-contrast.mjs';

const tempDirs: string[] = [];

function createTempFile(filename: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-check-contrast-test-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/check-contrast.mjs DESIGN.md token parity', () => {
  it('passes full contrast audit including DESIGN.md light and dark token parity on the live repository', () => {
    const audit = runContrastAudit();
    expect(audit.ok).toBe(true);
    expect(audit.failedPairs).toEqual([]);
    expect(audit.failedApca).toEqual([]);
    expect(audit.cssMismatches).toEqual([]);
    expect(audit.designDocMismatches).toEqual([]);
    expect(audit.filterBorderViolations).toEqual([]);
  });

  it('ignores non-CSS swatch rows such as warm-brass while parsing light and dark hex tokens', () => {
    const md = [
      '## Color Palette',
      '',
      '| Token | Light Primitive | Light Hex | Dark Primitive | Dark Hex | Role |',
      '| --- | --- | --- | --- | --- | --- |',
      '| `--surface-canvas` | `cotton-rag` | `#F5EFE2` | `charcoal-folio` | `#171614` | Ground |',
      '| — | `warm-brass` | `#F6D191` | `warm-brass` | `#F6D191` | Brand swatch |',
    ].join('\n');

    const { light, dark } = extractDesignDocHexTokens(md);
    expect(Array.from(light.entries())).toEqual([['surface-canvas', '#F5EFE2']]);
    expect(Array.from(dark.entries())).toEqual([['surface-canvas', '#171614']]);
  });

  it('detects light and dark token mismatches and missing tokens in DESIGN.md', () => {
    const syntheticTokens = {
      color: {
        primitive: {
          'cotton-rag': { $value: '#F5EFE2' },
          'loom-ochre': { $value: '#562E07' },
        },
        primitiveDark: {
          'charcoal-folio': { $value: '#171614' },
          'warm-brass': { $value: '#F6D191' },
        },
        semantic: {
          'surface-canvas': { $value: '{color.primitive.cotton-rag}' },
          'accent-primary': { $value: '{color.primitive.loom-ochre}' },
        },
        semanticDark: {
          'surface-canvas': { $value: '{color.primitiveDark.charcoal-folio}' },
          'accent-primary': { $value: '{color.primitiveDark.warm-brass}' },
        },
      },
    };

    const driftedDesignDoc = [
      '# Design',
      '',
      '| Token | Light Primitive | Light Hex | Dark Primitive | Dark Hex | Role |',
      '| --- | --- | --- | --- | --- | --- |',
      '| `--surface-canvas` | `cotton-rag` | `#F5EFE2` | `charcoal-folio` | `#000000` | Ground |',
      '| `--accent-primary` | `loom-ochre` | `#7A4612` | `warm-brass` | `#F6D191` | Accent |',
      '| — | `warm-brass` | `#D89C56` | `warm-brass` | `#F6D191` | Non-CSS swatch row |',
    ].join('\n');

    const mismatches = auditDesignDocTokenParity(driftedDesignDoc, syntheticTokens);
    expect(mismatches).toEqual([
      'DESIGN.md (light) --accent-primary: expected #562E07, found #7A4612',
      'DESIGN.md (dark) --surface-canvas: expected #171614, found #000000',
    ]);
  });

  it('fails runContrastAudit when DESIGN.md drifts from tokens.json', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const liveDesignDoc = fs.readFileSync(path.join(repoRoot, 'DESIGN.md'), 'utf8');
    const driftedDoc = liveDesignDoc
      .replace(
        '| `--accent-primary` | `loom-ochre` | `#562E07` |',
        '| `--accent-primary` | `loom-ochre` | `#7A4612` |'
      )
      .replace(
        '| `--surface-canvas` | `cotton-rag` | `#F5EFE2` | `charcoal-folio` | `#171614` |',
        '| `--surface-canvas` | `cotton-rag` | `#F5EFE2` | `charcoal-folio` | `#111111` |'
      );
    const tempDesignPath = createTempFile('DESIGN.md', driftedDoc);

    const audit = runContrastAudit({ designDocPath: tempDesignPath });
    expect(audit.ok).toBe(false);
    expect(audit.designDocMismatches).toEqual([
      'DESIGN.md (light) --accent-primary: expected #562E07, found #7A4612',
      'DESIGN.md (dark) --surface-canvas: expected #171614, found #111111',
    ]);
  });
});
