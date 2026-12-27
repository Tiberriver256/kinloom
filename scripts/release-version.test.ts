import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyVersionFiles,
  buildReleaseNotes,
  classifyCommit,
  isReleasablePath,
  listPackageJsons,
  listReleaseBumpFiles,
  parseCommitMessage,
  planRelease,
  renderNotes,
  rewriteKinloomDependenciesOnly,
  rewritePackageJson,
  rewriteSource,
  verifyRelease,
} from './release-version.mjs';

const scriptPath = path.resolve('scripts/release-version.mjs');
const repoRoot = path.resolve('.');

const serverRule = {
  path: 'packages/server/src/version.ts',
  pattern: /export const KINLOOM_SERVER_VERSION = '(\d+\.\d+\.\d+)';/g,
  replace(version: string) {
    return `export const KINLOOM_SERVER_VERSION = '${version}';`;
  },
};

function sample(subject: string, body = '') {
  return classifyCommit({
    sha: 'a'.repeat(40),
    shortSha: 'aaaaaaa',
    authorName: 'Release Tester',
    subject,
    body,
  });
}

function git(cwd: string, args: string[]) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function commitFiles(cwd: string, message: string, files: Record<string, string>) {
  const paths = Object.keys(files);
  if (paths.length === 0) {
    git(cwd, ['commit', '--allow-empty', '-m', message]);
    return;
  }
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(cwd, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(cwd, ['add', ...paths]);
  git(cwd, ['commit', '-m', message]);
}

function initRepo(message: string, files: Record<string, string> = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'kinloom-release-'));
  git(cwd, ['init', '-b', 'main']);
  git(cwd, ['config', 'user.email', 'dev@example.com']);
  git(cwd, ['config', 'user.name', 'Release Tester']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  git(cwd, ['config', 'tag.gpgSign', 'false']);
  writeFileSync(path.join(cwd, 'README.md'), 'synthetic\n');
  git(cwd, ['add', 'README.md']);
  git(cwd, ['commit', '-m', 'chore: init']);
  git(cwd, ['tag', 'v0.2.0']);
  commitFiles(cwd, message, files);
  return cwd;
}

describe('conventional commit planning', () => {
  it('bumps a feat on 0.2.0 to minor 0.3.0 and keeps a fix at patch', () => {
    const feat = planRelease({
      current: '0.2.0',
      commits: [sample('fix(worker): surface rejection'), sample('feat(cli): add dates')],
      bump: 'auto',
    });
    expect(feat).toMatchObject({
      shouldRelease: true,
      version: '0.3.0',
      tag: 'v0.3.0',
      bump: 'minor',
      reason: 'conventional minor',
    });

    const fix = planRelease({
      current: '0.2.0',
      commits: [sample('fix(worker): surface rejection'), sample('perf(cli): cache scans')],
      bump: 'auto',
    });
    expect(fix).toMatchObject({
      shouldRelease: true,
      version: '0.2.1',
      tag: 'v0.2.1',
      bump: 'patch',
      reason: 'conventional patch',
    });
  });

  it('treats a breaking feat on 0.2.0 as major 1.0.0', () => {
    expect(parseCommitMessage('feat(cli)!: drop export', '').level).toBe('major');
    expect(parseCommitMessage('fix(worker): surface', 'BREAKING CHANGE: callers must handle it').level).toBe(
      'major'
    );
    expect(
      planRelease({
        current: '0.2.0',
        commits: [sample('feat!: drop export')],
        bump: 'auto',
      })
    ).toMatchObject({ version: '1.0.0', bump: 'major', reason: 'conventional major' });
  });

  it('does not release docs or chore commits unless bump or force-version says so', () => {
    expect(parseCommitMessage('docs: update readme', '').level).toBe('none');
    expect(parseCommitMessage('ci: add release workflow', '').level).toBe('none');
    expect(parseCommitMessage('revert: undo export', '').level).toBe('patch');
    const skipped = planRelease({
      current: '0.2.0',
      commits: [sample('docs: update readme'), sample('chore(release): v0.2.0')],
      bump: 'auto',
    });
    expect(skipped).toMatchObject({
      shouldRelease: false,
      version: null,
      tag: null,
      reason: 'no releasable commits',
    });

    expect(
      planRelease({
        current: '0.2.0',
        commits: [sample('docs: update readme')],
        bump: 'patch',
      })
    ).toMatchObject({ shouldRelease: true, version: '0.2.1', bump: 'patch', reason: 'explicit patch' });

    expect(
      planRelease({
        current: '0.2.0',
        commits: [sample('feat(cli): add dates')],
        forceVersion: '0.2.1',
      })
    ).toMatchObject({ shouldRelease: true, version: '0.2.1', bump: null, reason: 'force-version' });
  });

  it('renders categorized notes with the short sha and author', () => {
    expect(
      renderNotes([
        sample('feat(cli,skills): add dates'),
        sample('fix: correct date'),
        sample('docs: update readme'),
      ])
    ).toBe(
      [
        '## Features',
        '',
        '* **cli,skills:** add dates (aaaaaaa) by Release Tester',
        '',
        '## Bug Fixes',
        '',
        '* correct date (aaaaaaa) by Release Tester',
        '',
        '## Other',
        '',
        '* update readme (aaaaaaa) by Release Tester',
      ].join('\n')
    );
  });

  it('builds release notes with GitHub logins and the compare link', () => {
    expect(
      buildReleaseNotes({
        notesMarkdown: '## Features\n\n* **cli:** add dates (abc1234) by Release Tester',
        logins: ['octocat', 'not a login', 'hubot'],
        compareUrl: 'https://github.com/example/kinloom/compare/v0.2.0...v0.3.0',
        generatedBody: '## New Contributors\n\n* @octocat made their first contribution',
      })
    ).toBe(
      [
        '## Features',
        '',
        '* **cli:** add dates (abc1234) by Release Tester',
        '',
        '## GitHub contributors',
        '',
        '* @hubot',
        '* @octocat',
        '',
        '**Full Changelog**: https://github.com/example/kinloom/compare/v0.2.0...v0.3.0',
        '',
        '## New Contributors',
        '',
        '* @octocat made their first contribution',
        '',
      ].join('\n')
    );
  });
});

describe('version files', () => {
  it('rewrites package versions and @kinloom ranges without touching other dependencies', () => {
    const input = `{
  "name": "@kinloom/ui",
  "version": "0.2.0",
  "dependencies": {
    "@kinloom/core": "^0.2.0",
    "@kinloom/tokens": "^0.2.0",
    "react": "^19.3.1"
  }
}
`;
    expect(rewritePackageJson(input, '0.3.0')).toBe(`{
  "name": "@kinloom/ui",
  "version": "0.3.0",
  "dependencies": {
    "@kinloom/core": "^0.3.0",
    "@kinloom/tokens": "^0.3.0",
    "react": "^19.3.1"
  }
}
`);
    expect(
      rewritePackageJson(
        '{\n  "name": "@kinloom/demo",\n  "version": "0.2.0",\n  "dependencies": {\n    "@kinloom/core": "0.2.0"\n  }\n}\n',
        '0.2.1'
      )
    ).toContain('"@kinloom/core": "0.2.1"');

    const withPeerAndDev = `{
  "name": "@kinloom/worker",
  "version": "0.2.0",
  "dependencies": {
    "@kinloom/core": "^0.2.0"
  },
  "peerDependencies": {
    "@kinloom/book-backend-github-actions": "^0.2.0"
  },
  "devDependencies": {
    "@kinloom/book-backend-github-actions": "^0.2.0"
  }
}
`;
    expect(rewritePackageJson(withPeerAndDev, '0.2.1')).toBe(`{
  "name": "@kinloom/worker",
  "version": "0.2.1",
  "dependencies": {
    "@kinloom/core": "^0.2.1"
  },
  "peerDependencies": {
    "@kinloom/book-backend-github-actions": "^0.2.1"
  },
  "devDependencies": {
    "@kinloom/book-backend-github-actions": "^0.2.1"
  }
}
`);

    const starterPkg = `{
  "name": "kinloom-family-archive",
  "version": "0.1.0",
  "dependencies": {
    "@kinloom/core": "^0.2.0"
  },
  "devDependencies": {
    "@kinloom/cli": "^0.2.0"
  }
}
`;
    expect(rewriteKinloomDependenciesOnly(starterPkg, '0.2.1')).toBe(`{
  "name": "kinloom-family-archive",
  "version": "0.1.0",
  "dependencies": {
    "@kinloom/core": "^0.2.1"
  },
  "devDependencies": {
    "@kinloom/cli": "^0.2.1"
  }
}
`);
  });

  it('keeps a source file byte-stable when the version does not change', () => {
    const serverPath = 'packages/server/src/version.ts';
    const server = readFileSync(serverPath, 'utf8');
    const current = server.match(/KINLOOM_SERVER_VERSION = '(\d+\.\d+\.\d+)'/)?.[1];
    if (!current) throw new Error('missing KINLOOM_SERVER_VERSION');
    expect(rewriteSource(server, serverRule, current)).toBe(server);
    expect(rewriteSource(server, serverRule, '0.9.9')).toContain("KINLOOM_SERVER_VERSION = '0.9.9'");
  });

  it('lists the workspace packages, the demo, and docs', () => {
    expect(listPackageJsons(repoRoot)).toEqual([
      'packages/book-backend-cloudflare-container/package.json',
      'packages/book-backend-github-actions/package.json',
      'packages/book-backend-static/package.json',
      'packages/cli/package.json',
      'packages/core/package.json',
      'packages/server/package.json',
      'packages/tokens/package.json',
      'packages/ui/package.json',
      'packages/worker/package.json',
      'examples/demo/package.json',
      'apps/docs/package.json',
    ]);
  });

  it('writes a fixture tree that verify accepts only at the bumped version', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'kinloom-version-'));
    try {
      const files: Record<string, string> = {
        'packages/tokens/package.json': '{\n  "name": "@kinloom/tokens",\n  "version": "0.2.0"\n}\n',
        'examples/demo/package.json':
          '{\n  "name": "@kinloom/demo",\n  "version": "0.2.0",\n  "dependencies": {\n    "@kinloom/tokens": "0.2.0"\n  }\n}\n',
        'apps/docs/package.json':
          '{\n  "name": "@kinloom/docs",\n  "version": "0.2.0",\n  "dependencies": {\n    "@kinloom/tokens": "0.2.0"\n  }\n}\n',
        'templates/starter/package.json':
          '{\n  "name": "kinloom-family-archive",\n  "version": "0.1.0",\n  "dependencies": {\n    "@kinloom/tokens": "^0.2.0"\n  }\n}\n',
        'packages/core/src/version.ts': "export const KINLOOM_CORE_VERSION = '0.2.0';\n",
        'packages/server/src/version.ts': "export const KINLOOM_SERVER_VERSION = '0.2.0';\n",
        'packages/worker/src/index.ts': "export const KINLOOM_WORKER_VERSION = '0.2.0';\n",
        'packages/ui/src/version.ts': "export const KINLOOM_UI_VERSION = '0.2.0';\n",
        'packages/cli/src/client.ts': "this.userAgent = options.userAgent ?? 'kinloom-cli/0.2.0';\n",
        'packages/book-backend-static/src/index.ts': "export const STATIC_BOOK_BACKEND_VERSION = '0.2.0';\n",
        'packages/book-backend-github-actions/src/index.ts':
          "export const GITHUB_ACTIONS_BOOK_BACKEND_VERSION = '0.2.0';\n",
        'packages/book-backend-cloudflare-container/src/index.ts':
          "export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION = '0.2.0';\n",
      };
      for (const [rel, text] of Object.entries(files)) {
        const full = path.join(root, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, text);
      }
      expect(verifyRelease(root, '0.2.0')).toEqual([]);
      applyVersionFiles(root, '0.2.1');
      expect(verifyRelease(root, '0.2.1')).toEqual([]);
      expect(readFileSync(path.join(root, 'packages/cli/src/client.ts'), 'utf8')).toContain(
        'kinloom-cli/0.2.1'
      );
      const bumpedDocs = JSON.parse(readFileSync(path.join(root, 'apps/docs/package.json'), 'utf8')) as {
        version: string;
        dependencies: Record<string, string>;
      };
      expect(bumpedDocs.version).toBe('0.2.1');
      expect(bumpedDocs.dependencies['@kinloom/tokens']).toBe('0.2.1');
      const bumpedStarter = JSON.parse(
        readFileSync(path.join(root, 'templates/starter/package.json'), 'utf8')
      ) as { version: string; dependencies: Record<string, string> };
      expect(bumpedStarter.version).toBe('0.1.0');
      expect(bumpedStarter.dependencies['@kinloom/tokens']).toBe('^0.2.1');
      const failed = spawnSync(process.execPath, [scriptPath, 'verify', '0.2.0'], {
        cwd: root,
        encoding: 'utf8',
      });
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('packages/tokens/package.json version is 0.2.1');
      const passed = spawnSync(process.execPath, [scriptPath, 'verify', '0.2.1'], {
        cwd: root,
        encoding: 'utf8',
      });
      expect(passed.status).toBe(0);
      expect(passed.stdout).toContain('versions match 0.2.1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function parsePublishWorkflowGitAddPathspecs(workflowText: string): string[] {
  const match = workflowText.match(/git add -u -- ([^\n]+)/);
  if (!match?.[1]) {
    throw new Error('Could not find "git add -u -- ..." in .github/workflows/publish.yml');
  }
  return match[1].trim().split(/\s+/);
}

function isPathCoveredByGitPathspec(filePath: string, pathspecs: string[]): boolean {
  const normalizedFile = filePath.replaceAll('\\', '/').replace(/^\.\//, '');
  return pathspecs.some((rawSpec) => {
    const spec = rawSpec.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
    return normalizedFile === spec || normalizedFile.startsWith(`${spec}/`);
  });
}

describe('publish workflow release staging parity', () => {
  const workflowPath = path.join(repoRoot, '.github/workflows/publish.yml');
  const workflowText = readFileSync(workflowPath, 'utf8');

  it('covers every workspace package.json in listPackageJsons and every release-bump file in publish.yml git add', () => {
    const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      workspaces?: string[];
    };
    const workspacePkgJsons: string[] = [];
    for (const pattern of rootPkg.workspaces ?? []) {
      const baseDir = pattern.replace(/\/\*$/, '');
      const fullBase = path.join(repoRoot, baseDir);
      for (const entry of readdirSync(fullBase, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = `${baseDir}/${entry.name}/package.json`;
        if (existsSync(path.join(repoRoot, rel))) {
          workspacePkgJsons.push(rel);
        }
      }
    }

    const listed = listPackageJsons(repoRoot);
    for (const workspacePkg of workspacePkgJsons.sort()) {
      expect(listed, `listPackageJsons must include workspace ${workspacePkg}`).toContain(workspacePkg);
    }

    const pathspecs = parsePublishWorkflowGitAddPathspecs(workflowText);
    const bumpFiles = listReleaseBumpFiles(repoRoot);
    expect(bumpFiles).toContain('apps/docs/package.json');
    expect(bumpFiles).toContain('packages/core/src/changelogs/builtinModuleChangelogs.ts');
    expect(bumpFiles).toContain('package-lock.json');

    for (const filePath of bumpFiles) {
      expect(
        isPathCoveredByGitPathspec(filePath, pathspecs),
        `publish.yml git add pathspecs (${pathspecs.join(' ')}) must cover ${filePath}`
      ).toBe(true);
    }
  });

  it('guards against unstaged tracked edits between git add and git commit in publish.yml', () => {
    const gitAddIndex = workflowText.indexOf('git add -u -- ');
    const unstagedGuardIndex = workflowText.indexOf('if ! git diff --quiet; then');
    const gitCommitIndex = workflowText.indexOf('git commit -m "chore(release): ');
    expect(gitAddIndex).toBeGreaterThan(-1);
    expect(unstagedGuardIndex).toBeGreaterThan(gitAddIndex);
    expect(gitCommitIndex).toBeGreaterThan(unstagedGuardIndex);
  });

  it('stages every file mutated by applyVersionFiles with zero unstaged tracked changes', () => {
    const pathspecs = parsePublishWorkflowGitAddPathspecs(workflowText);
    const files: Record<string, string> = {
      'packages/tokens/package.json': '{\n  "name": "@kinloom/tokens",\n  "version": "0.2.0"\n}\n',
      'examples/demo/package.json':
        '{\n  "name": "@kinloom/demo",\n  "version": "0.2.0",\n  "dependencies": {\n    "@kinloom/tokens": "0.2.0"\n  }\n}\n',
      'apps/docs/package.json':
        '{\n  "name": "@kinloom/docs",\n  "version": "0.2.0",\n  "dependencies": {\n    "@kinloom/tokens": "0.2.0"\n  }\n}\n',
      'templates/starter/package.json':
        '{\n  "name": "kinloom-family-archive",\n  "version": "0.1.0",\n  "dependencies": {\n    "@kinloom/tokens": "^0.2.0"\n  }\n}\n',
      'packages/core/src/version.ts': "export const KINLOOM_CORE_VERSION = '0.2.0';\n",
      'packages/server/src/version.ts': "export const KINLOOM_SERVER_VERSION = '0.2.0';\n",
      'packages/worker/src/index.ts': "export const KINLOOM_WORKER_VERSION = '0.2.0';\n",
      'packages/ui/src/version.ts': "export const KINLOOM_UI_VERSION = '0.2.0';\n",
      'packages/cli/src/client.ts': "this.userAgent = options.userAgent ?? 'kinloom-cli/0.2.0';\n",
      'packages/book-backend-static/src/index.ts': "export const STATIC_BOOK_BACKEND_VERSION = '0.2.0';\n",
      'packages/book-backend-github-actions/src/index.ts':
        "export const GITHUB_ACTIONS_BOOK_BACKEND_VERSION = '0.2.0';\n",
      'packages/book-backend-cloudflare-container/src/index.ts':
        "export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION = '0.2.0';\n",
      'packages/core/src/changelogs/builtinModuleChangelogs.ts':
        "export const BUILTIN_MODULE_CHANGELOGS = [\n  {\n    id: '@kinloom/core',\n    entries: [\n    ],\n  },\n];\n",
      'package-lock.json': '{\n  "name": "kinloom-monorepo",\n  "lockfileVersion": 3\n}\n',
    };
    const cwd = initRepo('chore: seed release files', files);
    try {
      applyVersionFiles(cwd, '0.2.1');
      writeFileSync(
        path.join(cwd, 'package-lock.json'),
        '{\n  "name": "kinloom-monorepo",\n  "lockfileVersion": 3,\n  "version": "0.2.1"\n}\n'
      );
      git(cwd, ['add', '-u', '--', ...pathspecs]);
      const unstaged = execFileSync('git', ['diff', '--name-only'], {
        cwd,
        encoding: 'utf8',
      }).trim();
      expect(unstaged).toBe('');
      const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
        cwd,
        encoding: 'utf8',
      })
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      expect(staged).toContain('apps/docs/package.json');
      expect(staged).toContain('packages/core/src/changelogs/builtinModuleChangelogs.ts');
      expect(staged).toContain('package-lock.json');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('releasable path allowlist', () => {
  it('matches published package runtime/config/asset/migration files and rejects docs, skills, tests, and tooling', () => {
    const releasable = [
      'packages/core/package.json',
      'packages/core/src/index.ts',
      'packages/ui/src/components/Select.tsx',
      'packages/ui/scripts/copy-assets.mjs',
      'packages/cli/scripts/copy-migrations.mjs',
      'packages/worker/migrations/0020_example.sql',
      'packages/tokens/kinloom.css',
      'packages/tokens/tokens.json',
      'packages/tokens/kinloom.tokens.json',
      'packages/tokens/kinloom.dark.tokens.json',
      'packages/tokens/kinloom.resolver.json',
      'scripts/worker-spa/src/main.tsx',
      'scripts/worker-spa/index.html',
      'scripts/package-worker-release.mjs',
    ];
    for (const filePath of releasable) {
      expect(isReleasablePath(filePath), `expected ${filePath} to be releasable`).toBe(true);
    }

    const ignored = [
      'apps/docs/content/docs/index.mdx',
      'docs/developers/architecture.md',
      'skills/kinloom-archive/SKILL.md',
      'examples/demo/src/main.tsx',
      'templates/starter/package.json',
      'e2e/smoke.spec.ts',
      'benchmarks/run-benchmarks.mjs',
      '.github/workflows/ci.yml',
      'README.md',
      'packages/core/README.md',
      'packages/ui/src/components/Select.test.tsx',
      'packages/core/src/privacy.property.test.ts',
      'packages/worker/src/worker.hegel.test.ts',
      'packages/core/src/__tests__/helper.ts',
      'scripts/worker-spa/src/main.test.tsx',
      'scripts/release-version.mjs',
      'scripts/release-version.test.ts',
    ];
    for (const filePath of ignored) {
      expect(isReleasablePath(filePath), `expected ${filePath} to be ignored`).toBe(false);
    }
  });

  it('covers every non-private packages/*/package.json files entry so published assets are never silently skipped', () => {
    const packagesDir = path.join(repoRoot, 'packages');
    const packageDirs = readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(packageDirs.length).toBeGreaterThan(0);

    for (const dirName of packageDirs) {
      const pkgRel = `packages/${dirName}/package.json`;
      const pkgAbs = path.join(repoRoot, pkgRel);
      if (!existsSync(pkgAbs)) continue;
      const pkgJson = JSON.parse(readFileSync(pkgAbs, 'utf8')) as {
        private?: boolean;
        files?: string[];
      };
      if (pkgJson.private) continue;

      expect(isReleasablePath(pkgRel), `${pkgRel} must trigger releases`).toBe(true);
      expect(Array.isArray(pkgJson.files) && pkgJson.files.length > 0, `${pkgRel} must declare files`).toBe(
        true
      );

      for (const rawEntry of pkgJson.files ?? []) {
        const entry = rawEntry.replace(/^\.\//, '').replace(/\/+$/, '');
        if (entry === 'dist') {
          const srcDir = path.join(repoRoot, 'packages', dirName, 'src');
          expect(existsSync(srcDir), `packages/${dirName}/src must exist for dist output`).toBe(true);
          expect(
            isReleasablePath(`packages/${dirName}/src/index.ts`),
            `packages/${dirName}/src/* must be releasable`
          ).toBe(true);
          const scriptsDir = path.join(repoRoot, 'packages', dirName, 'scripts');
          if (existsSync(scriptsDir)) {
            for (const scriptEntry of readdirSync(scriptsDir, { withFileTypes: true })) {
              if (!scriptEntry.isFile()) continue;
              const scriptRel = `packages/${dirName}/scripts/${scriptEntry.name}`;
              if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(scriptEntry.name)) {
                expect(isReleasablePath(scriptRel), `${scriptRel} must be releasable`).toBe(true);
              }
            }
          }
          continue;
        }

        const entryRel = `packages/${dirName}/${entry}`;
        const entryAbs = path.join(repoRoot, entryRel);
        expect(existsSync(entryAbs), `${entryRel} declared in ${pkgRel} files must exist`).toBe(true);

        if (statSync(entryAbs).isDirectory()) {
          const children = readdirSync(entryAbs, { withFileTypes: true })
            .filter((child) => child.isFile() && !child.name.startsWith('.'))
            .map((child) => `${entryRel}/${child.name}`);
          expect(children.length, `${entryRel} must contain published files`).toBeGreaterThan(0);
          for (const childRel of children) {
            expect(isReleasablePath(childRel), `${childRel} must be releasable`).toBe(true);
          }
        } else {
          expect(isReleasablePath(entryRel), `${entryRel} must be releasable`).toBe(true);
        }
      }
    }
  });
});

describe('next command', () => {
  it('reads commits since the tag and prints the minor plan as JSON', () => {
    const cwd = initRepo('feat(cli): add dates', {
      'packages/cli/src/dates.ts': 'export const dates = true;\n',
    });
    try {
      const result = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
        cwd,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      const payload = JSON.parse(result.stdout) as {
        should_release: boolean;
        version: string;
        tag: string;
        previous_tag: string;
        bump: string;
        policy: string;
        notes_markdown: string;
      };
      expect(payload).toMatchObject({
        should_release: true,
        version: '0.3.0',
        tag: 'v0.3.0',
        previous_tag: 'v0.2.0',
        previous_version: '0.2.0',
        bump: 'minor',
        reason: 'conventional minor',
        policy: 'standard-semver',
      });
      expect(payload.notes_markdown).toMatch(
        /^## Features\n\n\* \*\*cli:\*\* add dates \([0-9a-f]+\) by Release Tester$/
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('skips releasing when feat or fix commits touch only docs, skills, e2e, or unit tests', () => {
    const cases: Array<{ label: string; message: string; files: Record<string, string> }> = [
      {
        label: 'docs-only feat',
        message: 'feat(docs): redesign guide home',
        files: { 'apps/docs/content/docs/index.mdx': '# Guide\n' },
      },
      {
        label: 'skills-only fix',
        message: 'fix(skills): clarify research prompt',
        files: { 'skills/kinloom-archive/SKILL.md': '# Skill\n' },
      },
      {
        label: 'e2e-only fix',
        message: 'fix(e2e): remove brittle selector',
        files: { 'e2e/smoke.spec.ts': 'export {};\n' },
      },
      {
        label: 'unit-test-only fix',
        message: 'fix(ui): stabilize dropdown test',
        files: {
          'packages/ui/src/components/Select.test.tsx': 'export {};\n',
          'packages/core/src/privacy.property.test.ts': 'export {};\n',
        },
      },
    ];

    for (const testCase of cases) {
      const cwd = initRepo(testCase.message, testCase.files);
      try {
        const result = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
          cwd,
          encoding: 'utf8',
        });
        expect(result.status, testCase.label).toBe(0);
        expect(JSON.parse(result.stdout), testCase.label).toMatchObject({
          should_release: false,
          version: null,
          tag: null,
          reason: 'no releasable commits',
        });
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  });

  it('plans a patch (not minor) when a docs-only feat and a real UI fix share the release window', () => {
    const cwd = initRepo('feat(docs): add printable family manual', {
      'apps/docs/content/docs/manual.mdx': '# Manual\n',
    });
    try {
      commitFiles(cwd, 'fix(ui): preserve focus on dropdown close', {
        'packages/ui/src/components/Select.tsx': 'export const Select = () => null;\n',
      });
      const result = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
        cwd,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        should_release: true,
        version: '0.2.1',
        tag: 'v0.2.1',
        bump: 'patch',
        reason: 'conventional patch',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('honors --force-version and --bump overrides even when zero releasable paths changed', () => {
    const cwd = initRepo('feat(docs): update guide copy', {
      'apps/docs/content/docs/guide.mdx': '# Guide\n',
    });
    try {
      const forced = spawnSync(process.execPath, [scriptPath, 'next', '--json', '--force-version', '0.2.1'], {
        cwd,
        encoding: 'utf8',
      });
      expect(forced.status).toBe(0);
      expect(JSON.parse(forced.stdout)).toMatchObject({
        should_release: true,
        version: '0.2.1',
        tag: 'v0.2.1',
        reason: 'force-version',
      });

      const bumped = spawnSync(process.execPath, [scriptPath, 'next', '--json', '--bump', 'patch'], {
        cwd,
        encoding: 'utf8',
      });
      expect(bumped.status).toBe(0);
      expect(JSON.parse(bumped.stdout)).toMatchObject({
        should_release: true,
        version: '0.2.1',
        tag: 'v0.2.1',
        bump: 'patch',
        reason: 'explicit patch',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('exits 0 without a release when the only new commit is docs', () => {
    const cwd = initRepo('docs: update readme', { 'README.md': 'updated\n' });
    try {
      const result = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
        cwd,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        should_release: false,
        version: null,
        tag: null,
        reason: 'no releasable commits',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('accepts an explicit patch version from the force-version flag', () => {
    const cwd = initRepo('docs: update readme', { 'README.md': 'updated\n' });
    try {
      const result = spawnSync(process.execPath, [scriptPath, 'next', '--json', '--force-version', '0.2.1'], {
        cwd,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        should_release: true,
        version: '0.2.1',
        tag: 'v0.2.1',
        reason: 'force-version',
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('anchors on the highest semver tag and release commit when newer tags are detached from HEAD', () => {
    const cwd = initRepo('feat(cli): initial feature', {
      'packages/cli/src/initial.ts': 'export const initial = true;\n',
    });
    try {
      // Simulate pre-rewrite branch that created tags v0.3.0 and v0.3.1 off main's later history.
      git(cwd, ['checkout', '-b', 'pre-rewrite']);
      git(cwd, ['commit', '--allow-empty', '-m', 'chore(release): v0.3.0']);
      git(cwd, ['tag', '-a', 'v0.3.0', '-m', 'v0.3.0']);
      commitFiles(cwd, 'fix(ui): patch', { 'packages/ui/src/patch.ts': 'export const p = 1;\n' });
      git(cwd, ['commit', '--allow-empty', '-m', 'chore(release): v0.3.1']);
      git(cwd, ['tag', '-a', 'v0.3.1', '-m', 'v0.3.1']);

      // Rewritten main shares v0.2.0 as ancestor, carries matching chore(release): v0.3.1, and adds a new feat.
      git(cwd, ['checkout', 'main']);
      mkdirSync(path.join(cwd, 'packages/core'), { recursive: true });
      writeFileSync(
        path.join(cwd, 'packages/core/package.json'),
        '{\n  "name": "@kinloom/core",\n  "version": "0.3.1"\n}\n'
      );
      git(cwd, ['add', 'packages/core/package.json']);
      git(cwd, ['commit', '-m', 'chore(release): v0.3.1']);

      // With no new commits after chore(release): v0.3.1, no release should be planned.
      const idle = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
        cwd,
        encoding: 'utf8',
      });
      expect(idle.status).toBe(0);
      expect(JSON.parse(idle.stdout)).toMatchObject({
        should_release: false,
        version: null,
        tag: null,
        previous_tag: 'v0.3.1',
        previous_version: '0.3.1',
      });

      // Adding a feat after chore(release): v0.3.1 must plan v0.4.0 (never regress to v0.3.0).
      commitFiles(cwd, 'feat(obs): add telemetry', {
        'packages/worker/src/telemetry.ts': 'export const telemetry = true;\n',
      });
      const next = spawnSync(process.execPath, [scriptPath, 'next', '--json'], {
        cwd,
        encoding: 'utf8',
      });
      expect(next.status).toBe(0);
      const payload = JSON.parse(next.stdout) as {
        should_release: boolean;
        version: string;
        tag: string;
        previous_tag: string;
        previous_version: string;
        commits: Array<{ subject: string }>;
      };
      expect(payload).toMatchObject({
        should_release: true,
        version: '0.4.0',
        tag: 'v0.4.0',
        previous_tag: 'v0.3.1',
        previous_version: '0.3.1',
      });
      expect(payload.commits.map((c) => c.subject)).toEqual(['add telemetry']);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
