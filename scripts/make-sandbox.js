// Recreates sandbox/ so every later phase can be tested without touching real
// projects and without internet (TECH_SPEC §10.1).
//
// Run with `npm run sandbox`, or `npm run sandbox -- --with-roots` to also fill
// gitRoots/localRoots with the generated folders.
import { spawn } from 'node:child_process';
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Fixed port for development, so it can run next to the daily app on 4173
// (TECH_SPEC §2). Roots stay empty unless --with-roots, because folder
// selection is itself part of what the sandbox has to exercise (§10.1).
export const SANDBOX_PORT = 4174;

// Mirrors config.example.json with the sandbox port. Kept in this file so the
// sandbox can be built in any directory (tests use a temp root).
const BASE_CONFIG = {
  port: SANDBOX_PORT,
  gitRoots: [],
  localRoots: [],
  maxDepth: 2,
  ignoredFolders: ['node_modules', '.venv', 'venv', 'vendor', 'dist', 'build', '__pycache__'],
  editors: [
    { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
    { id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true },
    { id: 'explorer', name: 'Explorer', command: 'explorer', args: '{path}', enabled: true },
  ],
};

const IDENTITY = { name: 'Sandbox User', email: 'sandbox@example.invalid' };

export function resolveSandboxTarget(root) {
  return path.join(path.resolve(root), 'sandbox');
}

// The only destructive step in this project: the guard runs before any delete,
// and it accepts nothing but <root>/sandbox itself (TECH_SPEC §10.1).
export function assertSafeSandboxTarget(root, target) {
  const rootPath = path.resolve(root);
  const expected = path.join(rootPath, 'sandbox');
  const resolved = path.resolve(target);

  // Windows paths are case-insensitive, so compare in lowercase (AGENTS.md).
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

  if (!same(resolved, expected)) {
    throw new Error(
      `Refusing to delete ${resolved}: the sandbox target must be exactly ${expected}.`,
    );
  }
  // A second, independent check: the target's parent is the project root and
  // the target is not a filesystem root. Both make "sandbox" unambiguously a
  // single named child folder.
  if (!same(path.dirname(resolved), rootPath)) {
    throw new Error(`Refusing to delete ${resolved}: it is not a direct child of ${rootPath}.`);
  }
  if (same(path.parse(resolved).root, resolved)) {
    throw new Error(`Refusing to delete ${resolved}: it is a filesystem root.`);
  }
  return resolved;
}

async function removeTarget(target) {
  const info = await lstat(target).catch(() => null);
  if (!info) return;
  // A junction or symlink is unlinked, never followed, so the delete can only
  // ever remove the link itself and not whatever it points at.
  if (info.isSymbolicLink()) {
    await rm(target);
    return;
  }
  if (!info.isDirectory()) {
    throw new Error(`Refusing to delete ${target}: it is not a directory.`);
  }
  await rm(target, { recursive: true, force: true });
}

// No shell, args array only: paths here contain spaces, & and quotes
// (AGENTS.md). `-c` flags keep the fixture independent of the user's global
// git settings without changing that global config.
const GIT_BASE_ARGS = ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false'];

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...GIT_BASE_ARGS, ...args], { cwd, shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`git ${args.join(' ')} failed in ${cwd} (${code}): ${stderr.trim()}`));
    });
  });
}

async function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
}

async function commitAll(dir, message) {
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', message]);
}

// Commit identity and line-ending behaviour are set in the repo itself, so the
// user's global git config is never modified (TECH_SPEC §10.1).
async function initRepo(dir, { branch = 'main' } = {}) {
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '-q', '-b', branch]);
  await git(dir, ['config', '--local', 'user.name', IDENTITY.name]);
  await git(dir, ['config', '--local', 'user.email', IDENTITY.email]);
  await git(dir, ['config', '--local', 'core.autocrlf', 'false']);
  await git(dir, ['config', '--local', 'core.safecrlf', 'false']);
}

async function initBare(dir) {
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '-q', '--bare', '-b', 'main']);
}

function readme(title, lines = []) {
  return [`# ${title}`, '', ...lines, ''].join('\n');
}

async function makeCleanRepo(dir, remoteDir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-bersih', ['Clean tree, one remote, main in sync.'])],
    ['src/index.js', "export const answer = 42;\n"],
  ]);
  await initBare(remoteDir);
  await git(dir, ['remote', 'add', 'origin', remoteDir]);
  await git(dir, ['push', '-q', '-u', 'origin', 'main']);
}

async function makeChangedRepo(dir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-berubah', ['Committed history plus uncommitted work.'])],
    ['app.js', "console.log('version 1');\n"],
    ['notes.txt', 'catatan awal\n'],
  ]);
  // One modified, one staged add and one untracked file: three distinct
  // `changedCount` sources for the Git layer to count.
  await writeFile(path.join(dir, 'app.js'), "console.log('version 2');\n");
  await writeFile(path.join(dir, 'staged.txt'), 'already staged\n');
  await git(dir, ['add', 'staged.txt']);
  await writeFile(path.join(dir, 'untracked.txt'), 'not added yet\n');
}

async function makeEmptyRepo(dir) {
  // A repo with no commits at all: git.log() throws on it (AGENTS.md pitfall).
  await initRepo(dir);
  await writeFile(path.join(dir, 'README.md'), readme('repo-kosong', ['Nothing committed yet.']));
}

async function makeDetachedRepo(dir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-detached', ['HEAD is detached from main.'])],
    ['a.txt', 'first\n'],
  ]);
  await git(dir, ['checkout', '-q', '--detach', 'HEAD']);
}

async function makeNoRemoteRepo(dir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-tanpa-remote', ['Commits, but no remote configured.'])],
    ['main.py', 'print("halo")\n'],
  ]);
}

async function makeAheadRepo(dir, remoteDir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-ahead', ['Three commits ahead of its upstream.'])],
    ['app.js', "console.log('base');\n"],
  ]);
  await initBare(remoteDir);
  await git(dir, ['remote', 'add', 'origin', remoteDir]);
  await git(dir, ['push', '-q', '-u', 'origin', 'main']);
  // Three local commits that never reach the remote: ahead = 3.
  for (let i = 1; i <= 3; i += 1) {
    await writeFile(path.join(dir, `local-${i}.txt`), `local commit ${i}\n`);
    await commitAll(dir, `local work ${i}`);
  }
}

async function makeBehindRepo(dir, remoteDir, scratchRoot) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-behind', ['One commit behind its upstream.'])],
    ['app.js', "console.log('base');\n"],
  ]);
  await initBare(remoteDir);
  await git(dir, ['remote', 'add', 'origin', remoteDir]);
  await git(dir, ['push', '-q', '-u', 'origin', 'main']);

  // The extra commit is pushed from a throwaway clone, so the fixture repo is
  // behind without any reset that would discard work (AGENTS.md) and its
  // working tree stays clean.
  const cloneDir = path.join(scratchRoot, 'clone-behind');
  await git(scratchRoot, ['clone', '-q', remoteDir, cloneDir]);
  await git(cloneDir, ['config', '--local', 'user.name', IDENTITY.name]);
  await git(cloneDir, ['config', '--local', 'user.email', IDENTITY.email]);
  await writeFile(path.join(cloneDir, 'remote-only.txt'), 'added on the remote\n');
  await commitAll(cloneDir, 'work pushed from another clone');
  await git(cloneDir, ['push', '-q', 'origin', 'main']);
  await rm(cloneDir, { recursive: true, force: true });

  // Only the remote-tracking ref is stale; fetch makes @{u} see the new commit.
  await git(dir, ['fetch', '-q', 'origin']);
}

// Commits one snapshot per entry, so each file pair gives the repo real history.
async function writeFilesWithCommits(dir, entries) {
  for (const [name, content] of entries) {
    await writeFiles(dir, { [name]: content });
    await commitAll(dir, `add ${name}`);
  }
}

async function makeNestedRepo(dir) {
  await initRepo(dir);
  await writeFilesWithCommits(dir, [
    ['README.md', readme('repo-dalam', ['One level below git/, to prove maxDepth works.'])],
    ['lib/util.js', 'export const id = (v) => v;\n'],
  ]);
}

// Non-Git folders. Each carries the marker for one row of the stack-detection
// table (TECH_SPEC §5), and laravel-contoh carries two markers on purpose so the
// composer.json-before-package.json priority is testable.
const LOCAL_FOLDERS = {
  'laporan-dokumen': {
    'ringkasan.docx': 'PK\u0003\u0004 sandbox placeholder, extension is what matters\n',
    'daftar-hadir.xlsx': 'PK\u0003\u0004 sandbox placeholder\n',
  },
  'praktikum-python': {
    'requirements.txt': 'numpy==2.0.0\n',
    'hitung.py': 'def luas(panjang, lebar):\n    return panjang * lebar\n',
  },
  'web-statis': {
    'index.html': '<!doctype html>\n<title>Web statis</title>\n<h1>Web statis</h1>\n',
    'css/site.css': 'body { font-family: sans-serif; }\n',
  },
  'laravel-contoh': {
    'composer.json': '{\n  "name": "sandbox/laravel-contoh",\n  "require": { "laravel/framework": "^11.0" }\n}\n',
    'package.json': '{\n  "name": "laravel-contoh",\n  "private": true\n}\n',
    'routes/web.php': "<?php\n\nRoute::get('/', fn () => view('welcome'));\n",
    // vendor/ is in the default ignoredFolders list, so the scanner's skip rule
    // has something real to skip.
    'vendor/autoload.php': "<?php\n// never scanned\n",
  },
  "a & b's (x) 100%": {
    'package.json': '{\n  "name": "awkward folder name",\n  "private": true\n}\n',
    'index.js': "module.exports = 100;\n",
  },
};

export async function buildSandbox({ root = REPO_ROOT, withRoots = false, log = () => {} } = {}) {
  const target = resolveSandboxTarget(root);
  assertSafeSandboxTarget(root, target);

  await removeTarget(target);

  const gitDir = path.join(target, 'git');
  const lokalDir = path.join(target, 'lokal');
  const remotesDir = path.join(target, '_remotes');
  const dataDir = path.join(target, '.data');
  const scratchRoot = path.join(target, '.scratch-build');

  await mkdir(gitDir, { recursive: true });
  await mkdir(lokalDir, { recursive: true });
  await mkdir(remotesDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(scratchRoot, { recursive: true });

  const repo = (name) => path.join(gitDir, name);

  await makeCleanRepo(repo('repo-bersih'), path.join(remotesDir, 'remote-bersih.git'));
  log('git/repo-bersih        clean, main, upstream in sync');
  await makeChangedRepo(repo('repo-berubah'));
  log('git/repo-berubah       modified + staged + untracked');
  await makeEmptyRepo(repo('repo-kosong'));
  log('git/repo-kosong        no commits');
  await makeDetachedRepo(repo('repo-detached'));
  log('git/repo-detached      HEAD detached');
  await makeNoRemoteRepo(repo('repo-tanpa-remote'));
  log('git/repo-tanpa-remote  commits, no remote');
  await makeAheadRepo(repo('repo-ahead'), path.join(remotesDir, 'remote-ahead.git'));
  log('git/repo-ahead         ahead 3 of upstream');
  await makeBehindRepo(repo('repo-behind'), path.join(remotesDir, 'remote-behind.git'), scratchRoot);
  log('git/repo-behind        behind 1 of upstream');
  await makeNestedRepo(path.join(gitDir, 'grup', 'repo-dalam'));
  log('git/grup/repo-dalam    nested at depth 2');

  for (const [name, files] of Object.entries(LOCAL_FOLDERS)) {
    await writeFiles(path.join(lokalDir, name), files);
    log(`lokal/${name}`);
  }

  const config = {
    ...BASE_CONFIG,
    gitRoots: withRoots ? [gitDir] : [],
    localRoots: withRoots ? [lokalDir] : [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  await writeFile(
    path.join(dataDir, 'projects-meta.json'),
    `${JSON.stringify({ manualLocalProjects: [], hiddenPaths: [], items: {} }, null, 2)}\n`,
  );
  log(`.data/config.json      port ${SANDBOX_PORT}, roots ${withRoots ? 'filled' : 'empty'}`);

  // The clone used to create the behind state is build scratch, not a fixture.
  await rm(scratchRoot, { recursive: true, force: true });

  return { target, config };
}

export function parseArgs(argv) {
  return { withRoots: argv.includes('--with-roots') };
}

async function main() {
  const { withRoots } = parseArgs(process.argv.slice(2));
  const { target } = await buildSandbox({ root: REPO_ROOT, withRoots, log: (line) => console.log(`  ${line}`) });
  console.log(`Sandbox ready at ${target}`);
  if (!withRoots) {
    console.log('Roots are empty on purpose. Add them with: npm run sandbox -- --with-roots');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
