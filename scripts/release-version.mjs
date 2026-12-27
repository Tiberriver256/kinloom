/**
 * Standard SemVer conventional commits, including on 0.x.
 * BREAKING CHANGE or type!: major, so 0.2.0 becomes 1.0.0.
 * feat: minor, so 0.2.0 becomes 0.3.0.
 * fix, perf, and revert: patch, so 0.2.0 becomes 0.2.1.
 * chore, docs, test, ci, refactor, style, and any other type: no release.
 * --bump patch|minor|major and --force-version replace that calculation.
 *
 * https://www.conventionalcommits.org/en/v1.0.0/
 * https://semver.org/
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_MODULE_CHANGELOGS_PATH, syncBuiltinModuleChangelogs } from './sync-changelogs.mjs';

const GIT_FORMAT = '%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%s%x1f%b%x1f';
const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const TEMPLATE_DEPENDENCY_PACKAGE_JSONS = ['templates/starter/package.json'];
const BUMPS = new Set(['auto', 'patch', 'minor', 'major']);
const LEVEL_RANK = { none: 0, patch: 1, minor: 2, major: 3 };

const NON_RELEASABLE_FILE_RE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?)$|\.md$/i;
const RELEASABLE_PATH_PATTERNS = [
  /^packages\/[^/]+\/package\.json$/,
  /^packages\/[^/]+\/src\/.+$/,
  /^packages\/[^/]+\/migrations\/.+$/,
  /^packages\/[^/]+\/scripts\/.+$/,
  /^packages\/[^/]+\/bin\/.+$/,
  /^packages\/[^/]+\/styles\/.+$/,
  /^packages\/[^/]+\/tokens\.json$/,
  /^packages\/[^/]+\/kinloom[^/]*\.json$/,
  /^packages\/[^/]+\/kinloom\.css$/,
  /^scripts\/worker-spa\/.+$/,
  /^scripts\/package-worker-release\.mjs$/,
];

export function isReleasablePath(filePath) {
  if (typeof filePath !== 'string') return false;
  const normalized = filePath.replaceAll('\\', '/').replace(/^\.\//, '').trim();
  if (!normalized) return false;
  if (NON_RELEASABLE_FILE_RE.test(normalized)) return false;
  return RELEASABLE_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

const SOURCE_RULES = [
  {
    path: 'packages/core/src/version.ts',
    pattern: /export const KINLOOM_CORE_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const KINLOOM_CORE_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/server/src/version.ts',
    pattern: /export const KINLOOM_SERVER_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const KINLOOM_SERVER_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/worker/src/index.ts',
    pattern: /export const KINLOOM_WORKER_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const KINLOOM_WORKER_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/ui/src/version.ts',
    pattern: /export const KINLOOM_UI_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const KINLOOM_UI_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/cli/src/client.ts',
    pattern: /kinloom-cli\/(\d+\.\d+\.\d+)/g,
    replace(version) {
      return `kinloom-cli/${version}`;
    },
  },
  {
    path: 'packages/book-backend-static/src/index.ts',
    pattern: /export const STATIC_BOOK_BACKEND_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const STATIC_BOOK_BACKEND_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/book-backend-github-actions/src/index.ts',
    pattern: /export const GITHUB_ACTIONS_BOOK_BACKEND_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const GITHUB_ACTIONS_BOOK_BACKEND_VERSION = '${version}';`;
    },
  },
  {
    path: 'packages/book-backend-cloudflare-container/src/index.ts',
    pattern: /export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION = '(\d+\.\d+\.\d+)';/g,
    replace(version) {
      return `export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION = '${version}';`;
    },
  },
];

const CATEGORY_TITLES = [
  ['breaking', 'Breaking Changes'],
  ['features', 'Features'],
  ['fixes', 'Bug Fixes'],
  ['performance', 'Performance'],
  ['other', 'Other'],
];

function assertSemver(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Version must be x.y.z, received ${version}`);
  }
}

function normalizeVersion(input) {
  const version = input.startsWith('v') ? input.slice(1) : input;
  assertSemver(version);
  return version;
}

function compareSemver(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function nextVersion(current, level) {
  assertSemver(current);
  const [major, minor, patch] = current.split('.').map(Number);
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Cannot bump level ${level}`);
}

export function parseCommitMessage(subject, body = '') {
  const match = /^(?<type>[A-Za-z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?: (?<description>.+)$/.exec(
    subject.trim()
  );
  const breakingFooter = /^BREAKING[ -]CHANGE:/im.test(body);
  if (!match) {
    return {
      type: null,
      scope: null,
      subject: subject.trim(),
      breaking: breakingFooter,
      level: breakingFooter ? 'major' : 'none',
    };
  }
  const type = match.groups.type.toLowerCase();
  const breaking = Boolean(match.groups.bang) || breakingFooter;
  let level = 'none';
  if (breaking) level = 'major';
  else if (type === 'feat') level = 'minor';
  else if (type === 'fix' || type === 'perf' || type === 'revert') level = 'patch';
  return {
    type,
    scope: match.groups.scope ?? null,
    subject: match.groups.description.trim(),
    breaking,
    level,
  };
}

function categoryFor(parsed) {
  if (parsed.breaking) return 'breaking';
  if (parsed.type === 'feat') return 'features';
  if (parsed.type === 'fix' || parsed.type === 'revert') return 'fixes';
  if (parsed.type === 'perf') return 'performance';
  return 'other';
}

export function classifyCommit(commit) {
  const parsed = parseCommitMessage(commit.subject, commit.body ?? '');
  const files = Array.isArray(commit.files)
    ? commit.files.map((file) => String(file).replaceAll('\\', '/').trim()).filter(Boolean)
    : null;
  const releasableFiles = files === null ? null : files.filter(isReleasablePath);
  const hasReleasablePaths = releasableFiles === null ? true : releasableFiles.length > 0;
  return {
    sha: commit.sha,
    shortSha: commit.shortSha,
    authorName: commit.authorName,
    type: parsed.type,
    scope: parsed.scope,
    subject: parsed.subject,
    breaking: parsed.breaking,
    level: hasReleasablePaths ? parsed.level : 'none',
    category: categoryFor(parsed),
    releasable: hasReleasablePaths,
    ...(files !== null ? { files, releasableFiles } : {}),
  };
}

export function parseGitLog(raw) {
  const commits = [];
  for (const record of raw.split('\x1e')) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const fields = record.split('\x1f');
    const sha = (fields[0] ?? '').trim();
    const shortSha = (fields[1] ?? '').trim();
    const authorName = (fields[2] ?? '').trim();
    const subject = (fields[4] ?? '').trim();
    const body = (fields[5] ?? '').trim();
    if (!sha || !subject || subject.startsWith('Merge ')) continue;
    const files =
      fields.length >= 7
        ? fields[6]
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
        : undefined;
    commits.push(
      classifyCommit({
        sha,
        shortSha,
        authorName,
        subject,
        body,
        ...(files !== undefined ? { files } : {}),
      })
    );
  }
  return commits;
}

export function renderNotes(commits) {
  const sections = [];
  for (const [key, title] of CATEGORY_TITLES) {
    const rows = commits.filter((commit) => commit.category === key);
    if (rows.length === 0) continue;
    const lines = [`## ${title}`, ''];
    for (const commit of rows) {
      const scope = commit.scope ? `**${commit.scope}:** ` : '';
      lines.push(`* ${scope}${commit.subject} (${commit.shortSha}) by ${commit.authorName}`);
    }
    sections.push(lines.join('\n'));
  }
  return sections.join('\n\n');
}

export function planRelease({ current, commits, bump = 'auto', forceVersion = null }) {
  assertSemver(current);
  if (!BUMPS.has(bump)) throw new Error(`Unknown bump ${bump}`);
  if (forceVersion) {
    const version = normalizeVersion(forceVersion);
    const order = compareSemver(version, current);
    if (order < 0) throw new Error(`force-version ${version} is not newer than ${current}`);
    if (order === 0) {
      return {
        shouldRelease: false,
        version: null,
        tag: null,
        bump: null,
        reason: 'force-version matches current',
      };
    }
    return { shouldRelease: true, version, tag: `v${version}`, bump: null, reason: 'force-version' };
  }
  if (bump !== 'auto') {
    const version = nextVersion(current, bump);
    return { shouldRelease: true, version, tag: `v${version}`, bump, reason: `explicit ${bump}` };
  }
  const level = commits.reduce((highest, commit) => {
    return LEVEL_RANK[commit.level] > LEVEL_RANK[highest] ? commit.level : highest;
  }, 'none');
  if (level === 'none') {
    return {
      shouldRelease: false,
      version: null,
      tag: null,
      bump: null,
      reason: 'no releasable commits',
    };
  }
  const version = nextVersion(current, level);
  return {
    shouldRelease: true,
    version,
    tag: `v${version}`,
    bump: level,
    reason: `conventional ${level}`,
  };
}

export function buildReleaseNotes({ notesMarkdown, logins = [], compareUrl = '', generatedBody = '' }) {
  const parts = [];
  if (notesMarkdown.trim()) parts.push(notesMarkdown.trim());
  const safeLogins = [
    ...new Set(logins.filter((login) => /^[A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?$/.test(login))),
  ].sort();
  if (safeLogins.length > 0) {
    parts.push(['## GitHub contributors', '', ...safeLogins.map((login) => `* @${login}`)].join('\n'));
  }
  if (compareUrl) parts.push(`**Full Changelog**: ${compareUrl}`);
  if (generatedBody.trim()) parts.push(generatedBody.trim());
  return parts.length === 0 ? '' : `${parts.join('\n\n')}\n`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function rewriteKinloomRange(range, version) {
  const match = /^([\^~])?(\d+\.\d+\.\d+)$/.exec(range);
  if (!match) return range;
  return `${match[1] ?? ''}${version}`;
}

export function rewriteKinloomDependenciesOnly(text, version) {
  assertSemver(version);
  const data = JSON.parse(text);
  let next = text;
  for (const field of DEP_FIELDS) {
    const deps = data[field];
    if (!deps) continue;
    for (const [name, range] of Object.entries(deps)) {
      if (!name.startsWith('@kinloom/')) continue;
      const updated = rewriteKinloomRange(range, version);
      if (updated === range) continue;
      const pattern = new RegExp(
        `(${escapeRegExp(JSON.stringify(name))}\\s*:\\s*")${escapeRegExp(range)}(")`
      );
      if (!pattern.test(next)) throw new Error(`missing dependency ${name}`);
      next = next.replace(pattern, `$1${updated}$2`);
    }
  }
  return next;
}

export function rewritePackageJson(text, version) {
  assertSemver(version);
  const versionPattern = /("version"\s*:\s*")\d+\.\d+\.\d+(")/;
  if (!versionPattern.test(text)) throw new Error('package.json is missing a version');
  const next = text.replace(versionPattern, `$1${version}$2`);
  return rewriteKinloomDependenciesOnly(next, version);
}

function sourceMatches(text, rule) {
  return [...text.matchAll(new RegExp(rule.pattern.source, 'g'))];
}

export function rewriteSource(text, rule, version) {
  assertSemver(version);
  const matches = sourceMatches(text, rule);
  if (matches.length !== 1) {
    throw new Error(`${rule.path} contains ${matches.length} version markers`);
  }
  return text.replace(new RegExp(rule.pattern.source), rule.replace(version));
}

export function readSourceVersion(text, rule) {
  const matches = sourceMatches(text, rule);
  if (matches.length !== 1) return null;
  return matches[0][1];
}

export function listPackageJsons(root) {
  const packagesDir = path.join(root, 'packages');
  const rels = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/package.json`)
    .filter((rel) => fs.existsSync(path.join(root, rel)))
    .sort();
  const demo = 'examples/demo/package.json';
  if (!fs.existsSync(path.join(root, demo))) throw new Error(`missing ${demo}`);
  const docs = 'apps/docs/package.json';
  if (!fs.existsSync(path.join(root, docs))) throw new Error(`missing ${docs}`);
  return [...rels, demo, docs];
}

export const SOURCE_PATHS = SOURCE_RULES.map((rule) => rule.path);

export function listReleaseBumpFiles(root) {
  const files = new Set([
    ...listPackageJsons(root),
    ...TEMPLATE_DEPENDENCY_PACKAGE_JSONS.filter((rel) => fs.existsSync(path.join(root, rel))),
    ...SOURCE_PATHS,
  ]);
  if (fs.existsSync(path.join(root, BUILTIN_MODULE_CHANGELOGS_PATH))) {
    files.add(BUILTIN_MODULE_CHANGELOGS_PATH);
  }
  if (fs.existsSync(path.join(root, 'package-lock.json'))) {
    files.add('package-lock.json');
  }
  return [...files].sort();
}

function kinloomBareVersion(range) {
  const match = /^([\^~])?(\d+\.\d+\.\d+)$/.exec(range);
  return match ? match[2] : null;
}

export function verifyRelease(root, version) {
  assertSemver(version);
  const mismatches = [];
  for (const rel of listPackageJsons(root)) {
    const json = JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
    if (json.version !== version) mismatches.push(`${rel} version is ${json.version}`);
    for (const field of DEP_FIELDS) {
      for (const [name, range] of Object.entries(json[field] ?? {})) {
        if (!name.startsWith('@kinloom/')) continue;
        const bare = kinloomBareVersion(range);
        if (bare !== version) mismatches.push(`${rel} ${name} is ${range}`);
      }
    }
  }
  for (const rel of TEMPLATE_DEPENDENCY_PACKAGE_JSONS) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const json = JSON.parse(fs.readFileSync(full, 'utf8'));
    for (const field of DEP_FIELDS) {
      for (const [name, range] of Object.entries(json[field] ?? {})) {
        if (!name.startsWith('@kinloom/')) continue;
        const bare = kinloomBareVersion(range);
        if (bare !== version) mismatches.push(`${rel} ${name} is ${range}`);
      }
    }
  }
  for (const rule of SOURCE_RULES) {
    const text = fs.readFileSync(path.join(root, rule.path), 'utf8');
    const found = readSourceVersion(text, rule);
    if (found !== version) mismatches.push(`${rule.path} version is ${found ?? 'missing'}`);
  }
  return mismatches;
}

export function applyVersionFiles(root, version) {
  assertSemver(version);
  for (const rel of listPackageJsons(root)) {
    const full = path.join(root, rel);
    const next = rewritePackageJson(fs.readFileSync(full, 'utf8'), version);
    fs.writeFileSync(full, next);
  }
  for (const rel of TEMPLATE_DEPENDENCY_PACKAGE_JSONS) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const next = rewriteKinloomDependenciesOnly(fs.readFileSync(full, 'utf8'), version);
    fs.writeFileSync(full, next);
  }
  for (const rule of SOURCE_RULES) {
    const full = path.join(root, rule.path);
    const next = rewriteSource(fs.readFileSync(full, 'utf8'), rule, version);
    fs.writeFileSync(full, next);
  }
  syncBuiltinModuleChangelogs(root, version);
}

function listSemverTags(cwd, { mergedOnly = false } = {}) {
  try {
    const args = mergedOnly ? ['tag', '--merged', 'HEAD', '--list', 'v*'] : ['tag', '--list', 'v*'];
    const raw = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((tag) => versionFromTag(tag) !== null)
      .sort((left, right) => compareSemver(versionFromTag(right), versionFromTag(left)));
  } catch {
    return [];
  }
}

function discoverWorkspaceVersion(cwd) {
  const packagesDir = path.join(cwd, 'packages');
  if (!fs.existsSync(packagesDir)) return null;
  let highest = null;
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = path.join(packagesDir, entry.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof data.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.version)) continue;
    if (!highest || compareSemver(data.version, highest) > 0) {
      highest = data.version;
    }
  }
  return highest;
}

function findReleaseCommit(cwd, version) {
  try {
    const raw = execFileSync('git', ['log', '--format=%H%x1f%s', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const expectedSubject = `chore(release): v${version}`;
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      const [sha, subject] = line.split('\x1f');
      if (sha && subject?.trim() === expectedSubject) {
        return sha;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function discoverReleaseBase(cwd, explicitFromTag = null) {
  if (explicitFromTag) {
    const version = versionFromTag(explicitFromTag);
    if (!version) throw new Error(`Tag ${explicitFromTag} is not vX.Y.Z`);
    return {
      current: version,
      previousTag: explicitFromTag,
      commitBaseRef: explicitFromTag,
    };
  }

  const mergedTags = listSemverTags(cwd, { mergedOnly: true });
  const reachableTag = mergedTags[0] ?? null;
  const allTags = listSemverTags(cwd);
  const highestTag = allTags[0] ?? null;
  const workspaceVersion = discoverWorkspaceVersion(cwd);

  const candidates = [
    reachableTag ? versionFromTag(reachableTag) : null,
    highestTag ? versionFromTag(highestTag) : null,
    workspaceVersion,
  ].filter(Boolean);
  if (candidates.length === 0) {
    throw new Error('No v* tag found. Pass --from-tag.');
  }
  candidates.sort((left, right) => compareSemver(right, left));
  const current = candidates[0];
  const currentTag = `v${current}`;

  if (mergedTags.includes(currentTag)) {
    return {
      current,
      previousTag: currentTag,
      commitBaseRef: currentTag,
    };
  }

  const releaseCommit = findReleaseCommit(cwd, current);
  const previousTag = allTags.includes(currentTag) ? currentTag : (reachableTag ?? highestTag);
  const commitBaseRef = releaseCommit ?? reachableTag ?? highestTag;
  if (!commitBaseRef) {
    throw new Error('No v* tag found. Pass --from-tag.');
  }
  return {
    current,
    previousTag,
    commitBaseRef,
  };
}

function versionFromTag(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  return match ? match[1] : null;
}

function loadCommits(cwd, fromRef) {
  const raw = execFileSync(
    'git',
    [
      '-c',
      'core.quotepath=false',
      'log',
      `${fromRef}..HEAD`,
      '--reverse',
      '--name-only',
      '--no-renames',
      `--format=${GIT_FORMAT}`,
    ],
    {
      cwd,
      encoding: 'utf8',
    }
  );
  return parseGitLog(raw);
}

function releasePayload(cwd, flags) {
  const { current, previousTag, commitBaseRef } = discoverReleaseBase(cwd, flags['from-tag'] ?? null);
  const commits = loadCommits(cwd, commitBaseRef);
  const plan = planRelease({
    current,
    commits,
    bump: flags.bump ?? 'auto',
    forceVersion: flags['force-version'] ?? null,
  });
  return {
    should_release: plan.shouldRelease,
    version: plan.version,
    tag: plan.tag,
    previous_tag: previousTag,
    previous_version: current,
    bump: plan.bump,
    reason: plan.reason,
    policy: 'standard-semver',
    notes_markdown: renderNotes(commits),
    commits: commits.map((commit) => ({
      sha: commit.sha,
      short_sha: commit.shortSha,
      author_name: commit.authorName,
      type: commit.type,
      scope: commit.scope,
      subject: commit.subject,
      breaking: commit.breaking,
      category: commit.category,
      releasable: commit.releasable,
    })),
  };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command) throw new Error('Usage: release-version.mjs <next|bump|verify|notes> [options]');
  const flags = {};
  const positionals = [];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--json') {
      flags.json = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const value = rest[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      flags[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    positionals.push(arg);
  }
  return { command, flags, positionals };
}

function commandNotes(flags) {
  if (!flags.plan || !flags.out) throw new Error('notes requires --plan and --out');
  const plan = JSON.parse(fs.readFileSync(flags.plan, 'utf8'));
  const logins = flags['logins-file'] ? fs.readFileSync(flags['logins-file'], 'utf8').split(/\r?\n/) : [];
  const generatedBody =
    flags['generated-file'] && fs.existsSync(flags['generated-file'])
      ? fs.readFileSync(flags['generated-file'], 'utf8')
      : '';
  const body = buildReleaseNotes({
    notesMarkdown: plan.notes_markdown ?? '',
    logins,
    compareUrl: flags['compare-url'] ?? '',
    generatedBody,
  });
  fs.writeFileSync(flags.out, body);
}

function main() {
  const { command, flags, positionals } = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  if (command === 'next') {
    const payload = releasePayload(cwd, flags);
    if (flags.json) console.log(JSON.stringify(payload, null, 2));
    else {
      console.log(`should_release: ${payload.should_release}`);
      console.log(`version: ${payload.version ?? ''}`);
      console.log(`tag: ${payload.tag ?? ''}`);
      console.log(`reason: ${payload.reason}`);
      if (payload.notes_markdown) console.log(`\n${payload.notes_markdown}`);
    }
    return;
  }
  if (command === 'bump') {
    const version = normalizeVersion(positionals[0] ?? '');
    applyVersionFiles(cwd, version);
    const result = spawnSync('npm', ['install', '--package-lock-only', '--ignore-scripts'], {
      cwd,
      stdio: 'inherit',
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
    console.log(`bumped version files to ${version}`);
    return;
  }
  if (command === 'verify') {
    const version = normalizeVersion(positionals[0] ?? '');
    const mismatches = verifyRelease(cwd, version);
    if (mismatches.length > 0) {
      for (const line of mismatches) console.error(line);
      process.exit(1);
    }
    console.log(`versions match ${version}`);
    return;
  }
  if (command === 'notes') {
    commandNotes(flags);
    return;
  }
  throw new Error(`Unknown command ${command}`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
