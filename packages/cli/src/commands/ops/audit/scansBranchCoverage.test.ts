import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runScanInventoryCheck } from './scans.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-scans-test-'));
  tempDirs.push(dir);
  return dir;
}

// Minimal valid 1x1 PNG header + IHDR chunk
function makeValidPngBuffer(padBytes = 0): Buffer {
  const header = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
    0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  if (padBytes <= 0) {
    return header;
  }
  return Buffer.concat([header, Buffer.alloc(padBytes)]);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('runScanInventoryCheck behavioral branch coverage', () => {
  it('validates staged scans, repo archive-media scans, tiny/empty/invalid files, missing fields, subdirs, and unreferenced files', () => {
    const root = makeTempDir();
    const repoDir = path.join(root, 'repo');
    const archiveMediaDir = path.join(repoDir, 'archive-media', 'media');
    const pkgDir = path.join(root, 'pkg');
    const scansDir = path.join(pkgDir, 'scans');

    fs.mkdirSync(archiveMediaDir, { recursive: true });
    fs.mkdirSync(scansDir, { recursive: true });

    // 1. Valid normal-sized scan in scans/
    fs.writeFileSync(path.join(scansDir, 'good.png'), makeValidPngBuffer(12 * 1024));
    // 2. Empty (0 byte) scan in scans/
    fs.writeFileSync(path.join(scansDir, 'empty.png'), Buffer.alloc(0));
    // 3. Invalid image file in scans/ (also tiny < 10KB)
    fs.writeFileSync(path.join(scansDir, 'corrupt.png'), Buffer.from('not-a-valid-image'));
    // 4. Repo archive-media fallback file
    fs.writeFileSync(path.join(archiveMediaDir, 'repo-only.png'), makeValidPngBuffer(11 * 1024));
    // 5. Forbidden subdirectory inside scans/
    fs.mkdirSync(path.join(scansDir, 'nested-dir'));
    // 6. Unreferenced valid tiny scan in scans/
    fs.writeFileSync(path.join(scansDir, 'extra.png'), makeValidPngBuffer(0));

    const result = runScanInventoryCheck(repoDir, pkgDir, {
      media: [
        { id: 'm1', file: '/media/good.png' },
        // Duplicate reference to good.png exercises checkedPaths dedup
        { id: 'm1-dup', file: '/media/good.png' },
        { id: 'm2', file: '/media/empty.png' },
        { id: 'm3', file: '/media/corrupt.png' },
        { id: 'm4', file: '/media/repo-only.png' },
        { id: 'm5', file: '/media/missing.png' },
        { id: 'm6' }, // missing file field
        'not-a-record', // non-record media entry
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.unreferencedScans).toEqual(['extra.png']);
    expect(result.errors.some((e) => e.includes('Empty (0 byte) scan file'))).toBe(true);
    expect(result.errors.some((e) => e.includes('Invalid image file'))).toBe(true);
    expect(result.errors.some((e) => e.includes("Missing scan for media 'm5'"))).toBe(true);
    expect(result.errors.some((e) => e.includes("Media entry 'm6' missing 'file' field"))).toBe(true);
    expect(result.errors.some((e) => e.includes('Forbidden subdirectory inside scans/: nested-dir'))).toBe(
      true
    );
    expect(result.warnings.some((w) => w.includes('Tiny scan'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('Unreferenced file in scans/: extra.png'))).toBe(true);
    expect(result.files.some((f) => f.source === 'repo_media')).toBe(true);
    expect(result.files.some((f) => f.source === 'package_scans')).toBe(true);
    expect(result.files.some((f) => f.source === 'unreferenced_scan')).toBe(true);
  });

  it('handles missing archive-media directory and non-array media patch cleanly', () => {
    const root = makeTempDir();
    const repoDir = path.join(root, 'repo');
    const pkgDir = path.join(root, 'pkg');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(pkgDir, { recursive: true });

    const result = runScanInventoryCheck(repoDir, pkgDir, { media: null });
    expect(result.ok).toBe(true);
    expect(result.checkedCount).toBe(0);
    expect(result.errors).toEqual([]);
  });
});
