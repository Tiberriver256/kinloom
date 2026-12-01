import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { CliIo } from '../io.js';

function createBufferIo(): { io: CliIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  };
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-guide-cmd-'));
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

describe('kinloom guide & style-audit CLI integration', () => {
  it('lists all guides with no args and filters via guide list --category standards --json', async () => {
    const cwd = makeTempDir();
    const defaultBuf = createBufferIo();
    expect(await runCli(['guide'], { io: defaultBuf.io, cwd })).toBe(0);
    expect(defaultBuf.stdout.join('\n')).toContain('Design, editorial & technical writing standards:');

    const listBuf = createBufferIo();
    const listCode = await runCli(['guide', 'list', '--category', 'standards', '--json'], {
      io: listBuf.io,
      cwd,
    });
    expect(listCode).toBe(0);
    const parsed = JSON.parse(listBuf.stdout.join('\n')) as {
      guides: Array<{ id: string; editedLocally: boolean }>;
    };
    expect(parsed.guides.map((g) => g.id)).toEqual(['design-standards', 'editorial-style', 'tech-writing']);
    expect(parsed.guides.every((g) => g.editedLocally === false)).toBe(true);

    const readBuf = createBufferIo();
    const readCode = await runCli(['guide', 'editorial-style/gps'], { io: readBuf.io, cwd });
    expect(readCode).toBe(0);
    expect(readBuf.stdout.join('\n')).toContain('Original');
  });

  it('exports standards/single/all guides, supports local edit/override/--builtin/diff and JSON modes', async () => {
    const cwd = makeTempDir();

    // diff before export reports missing
    const missingDiff = createBufferIo();
    expect(await runCli(['guide', 'diff', 'editorial-style'], { io: missingDiff.io, cwd })).toBe(0);
    expect(missingDiff.stdout.join('\n')).toContain('No local override found');

    // export --standards
    const expBuf = createBufferIo();
    expect(await runCli(['guide', 'export', '--standards'], { io: expBuf.io, cwd })).toBe(0);
    expect(expBuf.stdout.join('\n')).toContain('Exported');
    expect(fs.existsSync(path.join(cwd, '.kinloom', 'guides', 'editorial-style.md'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, '.kinloom', 'guides', 'tech-writing.md'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, '.kinloom', 'guides', 'design-standards.md'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, '.kinloom', 'style-audit.json'))).toBe(true);

    // Re-export without --force skips existing files
    const skipBuf = createBufferIo();
    expect(await runCli(['guide', 'init', 'editorial-style'], { io: skipBuf.io, cwd })).toBe(0);
    expect(skipBuf.stdout.join('\n')).toContain('skipped:');

    // Export --all --json
    const allBuf = createBufferIo();
    expect(await runCli(['guide', 'export', '--all', '--json'], { io: allBuf.io, cwd })).toBe(0);
    const allParsed = JSON.parse(allBuf.stdout.join('\n')) as { written: string[]; skipped: string[] };
    expect(allParsed.written.length).toBeGreaterThan(20);

    // diff immediately after export reports identical
    const identicalDiff = createBufferIo();
    expect(await runCli(['guide', 'diff', 'editorial-style'], { io: identicalDiff.io, cwd })).toBe(0);
    expect(identicalDiff.stdout.join('\n')).toContain('matches the bundled default');

    // Edit local override
    const localEditorial = path.join(cwd, '.kinloom', 'guides', 'editorial-style.md');
    fs.appendFileSync(
      localEditorial,
      '\n## Family House Rule\nPrefer Michigan county abbreviations only in tables.\n'
    );

    // Reading returns local override by default
    const localBuf = createBufferIo();
    expect(await runCli(['guide', 'editorial-style'], { io: localBuf.io, cwd })).toBe(0);
    expect(localBuf.stdout.join('\n')).toContain('Family House Rule');
    expect(localBuf.stdout.join('\n')).toContain('local override');

    // --builtin bypasses local override
    const builtinBuf = createBufferIo();
    expect(await runCli(['guide', 'editorial-style', '--builtin'], { io: builtinBuf.io, cwd })).toBe(0);
    expect(builtinBuf.stdout.join('\n')).not.toContain('Family House Rule');

    // diff reports modified (text and JSON)
    const diffBuf = createBufferIo();
    expect(await runCli(['guide', 'diff', 'editorial-style'], { io: diffBuf.io, cwd })).toBe(0);
    expect(diffBuf.stdout.join('\n')).toContain('differs from the bundled default');

    const diffJson = createBufferIo();
    expect(await runCli(['guide', 'diff', 'editorial-style', '--json'], { io: diffJson.io, cwd })).toBe(0);
    expect((JSON.parse(diffJson.stdout.join('\n')) as { status: string }).status).toBe('modified');

    // edit --print-path, edit --json, and edit default output
    const editPathBuf = createBufferIo();
    expect(
      await runCli(['guide', 'edit', 'editorial-style', '--print-path'], { io: editPathBuf.io, cwd })
    ).toBe(0);
    expect(editPathBuf.stdout.join('\n').trim()).toBe(localEditorial);

    const editJsonBuf = createBufferIo();
    expect(await runCli(['guide', 'edit', 'editorial-style', '--json'], { io: editJsonBuf.io, cwd })).toBe(0);
    expect((JSON.parse(editJsonBuf.stdout.join('\n')) as { created: boolean }).created).toBe(false);

    const editTextBuf = createBufferIo();
    expect(await runCli(['guide', 'edit', 'editorial-style'], { io: editTextBuf.io, cwd })).toBe(0);
    expect(editTextBuf.stdout.join('\n')).toContain('Editable guide ready');

    // catalog marks edited locally
    const catBuf = createBufferIo();
    expect(await runCli(['guide', 'list', '--category', 'standards'], { io: catBuf.io, cwd })).toBe(0);
    expect(catBuf.stdout.join('\n')).toContain('edited locally');
  });

  it('dispatches kinloom style-audit and kinloom style-audit init-vale cleanly via runCli', async () => {
    const cwd = makeTempDir();
    fs.writeFileSync(
      path.join(cwd, 'README.md'),
      '# Sample Plugin\n\nThis plugin simply reads primary sources.\n',
      'utf8'
    );

    const auditBuf = createBufferIo();
    const auditCode = await runCli(['style-audit', 'README.md', '--json'], {
      io: auditBuf.io,
      cwd,
    });
    expect(auditCode).toBe(1);
    const report = JSON.parse(auditBuf.stdout.join('\n')) as {
      ok: boolean;
      findings: Array<{ rule: string }>;
    };
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.rule === 'kinloom/minimizing-words')).toBe(true);
    expect(report.findings.some((f) => f.rule === 'kinloom/genealogy-terminology')).toBe(true);

    const valeBuf = createBufferIo();
    const valeCode = await runCli(['style-audit', 'init-vale', '--out', cwd], {
      io: valeBuf.io,
      cwd,
    });
    expect(valeCode).toBe(0);
    expect(fs.existsSync(path.join(cwd, '.vale.ini'))).toBe(true);
  });

  it('returns usage exit code for unknown topics, invalid categories, and bad arguments', async () => {
    const cwd = makeTempDir();
    expect(await runCli(['guide', 'does-not-exist'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'a', 'b'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'list', '--category', 'nope'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'export'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'export', 'nope'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'edit'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'edit', 'nope'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'diff'], { io: createBufferIo().io, cwd })).toBe(2);
    expect(await runCli(['guide', 'diff', 'nope'], { io: createBufferIo().io, cwd })).toBe(2);
  });
});
