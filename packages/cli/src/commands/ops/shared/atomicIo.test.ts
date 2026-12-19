import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyYamlWritesWithRollback, writeFileAtomicBuffer, writeFileAtomicUtf8 } from './atomicIo.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-atomic-io-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('shared/atomicIo', () => {
  it('writes UTF-8 and Buffer files atomically, creating parent directories and leaving no temp files', () => {
    const dir = makeTempDir();
    const utf8Path = path.join(dir, 'nested', 'people.yaml');
    const bufPath = path.join(dir, 'nested', 'bytes.bin');

    writeFileAtomicUtf8(utf8Path, 'people: []\n');
    expect(fs.readFileSync(utf8Path, 'utf8')).toBe('people: []\n');

    writeFileAtomicUtf8(utf8Path, 'people:\n  - id: p1\n');
    expect(fs.readFileSync(utf8Path, 'utf8')).toBe('people:\n  - id: p1\n');

    const rawBytes = Buffer.from([0x00, 0x01, 0xfe, 0xff]);
    writeFileAtomicBuffer(bufPath, rawBytes);
    expect(fs.readFileSync(bufPath).equals(rawBytes)).toBe(true);

    const entries = fs.readdirSync(path.join(dir, 'nested')).toSorted();
    expect(entries).toEqual(['bytes.bin', 'people.yaml']);
  });

  it('preserves existing file permissions and cleans up temp files on write or rename failure', () => {
    const dir = makeTempDir();
    const secretFile = path.join(dir, 'restricted.yaml');
    fs.writeFileSync(secretFile, 'people: []\n', { mode: 0o600 });
    fs.chmodSync(secretFile, 0o600);

    writeFileAtomicUtf8(secretFile, 'people:\n  - id: p1\n');
    expect(fs.statSync(secretFile).mode & 0o777).toBe(0o600);

    const bufFile = path.join(dir, 'restricted.bin');
    fs.writeFileSync(bufFile, Buffer.from([1, 2, 3]), { mode: 0o640 });
    fs.chmodSync(bufFile, 0o640);

    writeFileAtomicBuffer(bufFile, Buffer.from([4, 5, 6]));
    expect(fs.statSync(bufFile).mode & 0o777).toBe(0o640);

    const targetDir = path.join(dir, 'is-a-directory.yaml');
    fs.mkdirSync(targetDir);
    expect(() => writeFileAtomicUtf8(targetDir, 'people: []\n')).toThrow();
    const leftover = fs.readdirSync(dir).filter((entry) => entry.includes('.tmp.'));
    expect(leftover).toEqual([]);
  });

  it('short-circuits empty pendingWrites without invoking writeFileFn', () => {
    const writer = vi.fn();
    const written = applyYamlWritesWithRollback([], writer, 'Patch');
    expect(written).toEqual([]);
    expect(writer).not.toHaveBeenCalled();
  });

  it('writes pending YAML files and returns sorted file paths', () => {
    const dir = makeTempDir();
    const pathB = path.join(dir, 'z-places.yaml');
    const pathA = path.join(dir, 'a-people.yaml');

    const written = applyYamlWritesWithRollback(
      [
        { fullPath: pathB, content: 'places: []\n' },
        { fullPath: pathA, content: 'people: []\n' },
      ],
      writeFileAtomicUtf8,
      'Patch'
    );

    expect(written).toEqual([pathA, pathB]);
    expect(fs.readFileSync(pathA, 'utf8')).toBe('people: []\n');
    expect(fs.readFileSync(pathB, 'utf8')).toBe('places: []\n');
  });

  it('restores modified files byte-for-byte and removes newly created files on write failure', () => {
    const dir = makeTempDir();
    const existingPath = path.join(dir, 'people.yaml');
    const newPath = path.join(dir, 'narratives.yaml');
    const failingPath = path.join(dir, 'events.yaml');

    const originalBytes = Buffer.from('people:\n  - id: p1\r\n', 'utf8');
    fs.writeFileSync(existingPath, originalBytes);

    let calls = 0;
    const flakyWriter = (filePath: string, content: string): void => {
      calls += 1;
      if (calls === 3) {
        throw new Error('simulated disk full');
      }
      writeFileAtomicUtf8(filePath, content);
    };

    expect(() =>
      applyYamlWritesWithRollback(
        [
          { fullPath: existingPath, content: 'people:\n  - id: p2\n' },
          { fullPath: newPath, content: 'narratives: []\n' },
          { fullPath: failingPath, content: 'events: []\n' },
        ],
        flakyWriter,
        'Media dedupe'
      )
    ).toThrow(
      /Media dedupe write failed: simulated disk full\. Rollback succeeded: 2 YAML file\(s\) restored byte-for-byte\./
    );

    expect(fs.readFileSync(existingPath).equals(originalBytes)).toBe(true);
    expect(fs.existsSync(newPath)).toBe(false);
    expect(fs.existsSync(failingPath)).toBe(false);
  });

  it('reports rollback failure detail when rollback itself throws', () => {
    const dir = makeTempDir();
    const targetPath = path.join(dir, 'people.yaml');
    fs.writeFileSync(targetPath, 'original\n', 'utf8');

    const failingWriter = (filePath: string): void => {
      fs.unlinkSync(filePath);
      fs.mkdirSync(filePath);
      throw 'non-error failure';
    };

    expect(() =>
      applyYamlWritesWithRollback([{ fullPath: targetPath, content: 'updated\n' }], failingWriter, 'Patch')
    ).toThrow(/Patch write failed: non-error failure\. Rollback FAILED:/);
  });
});
