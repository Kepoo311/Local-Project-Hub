import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { pathKey } from '../server/paths.js';
import { createProjectService, scanGitProjects } from '../server/scanner.js';
import { createStore } from '../server/store.js';

// Real git, real folders: the scanner's job is to read the filesystem, so a
// mocked fs would prove nothing about the rules in TECH_SPEC §5 (10.2).
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout;
}

// A `.git` entry is what makes a folder a repo, so fixtures only need the
// entry itself: HEAD pointing at an unborn branch is the same shape git writes
// when the folder really has no commits (AGENTS.md: never trust git rev-parse
// on folders inside another repo).
async function makeGitFolder(dir) {
  const dotGit = path.join(dir, '.git');
  await mkdir(dotGit, { recursive: true });
  await writeFile(path.join(dotGit, 'HEAD'), 'ref: refs/heads/main\n');
}

async function makeRepo(dir) {
  await mkdir(dir, { recursive: true });
  await makeGitFolder(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', '--local', 'user.name', 'Scanner Test']);
  git(dir, ['config', '--local', 'user.email', 'scanner@example.invalid']);
  await writeFile(path.join(dir, 'README.md'), '# fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'first commit']);
}

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-scanner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const names = (projects) => projects.map((p) => p.name).sort();

test('the root itself is depth 0, so a repo at the root is found', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(root);

  const { projects, warnings } = await scanGitProjects({ gitRoots: [root], maxDepth: 1 });

  assert.deepEqual(warnings, []);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].path, root);
  assert.equal(projects[0].type, 'git');
});

test('maxDepth limits how deep the walk goes', async (t) => {
  const root = await tempRoot(t);
  // One repo per depth, in separate chains: a repo is never walked into, so a
  // repo nested inside another could not show the depth limit at all.
  await makeGitFolder(path.join(root, 'level1'));
  await makeGitFolder(path.join(root, 'chain', 'level2'));
  await makeGitFolder(path.join(root, 'chain', 'deeper', 'level3'));

  const shallow = await scanGitProjects({ gitRoots: [root], maxDepth: 1 });
  assert.deepEqual(names(shallow.projects), ['level1']);

  const deep = await scanGitProjects({ gitRoots: [root], maxDepth: 2 });
  assert.deepEqual(names(deep.projects), ['level1', 'level2']);

  const deepest = await scanGitProjects({ gitRoots: [root], maxDepth: 3 });
  assert.deepEqual(names(deepest.projects), ['level1', 'level2', 'level3']);
});

test('ignored folders, dot folders, symlinks and junctions are skipped', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'node_modules', 'dep'));
  await makeGitFolder(path.join(root, '.cache', 'hidden'));
  await makeGitFolder(path.join(root, 'visible'));

  const real = await tempRoot(t);
  await makeGitFolder(path.join(real, 'target'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(real, path.join(root, 'linked'), linkType);

  const { projects } = await scanGitProjects({
    gitRoots: [root],
    maxDepth: 3,
    ignoredFolders: ['NODE_MODULES'],
  });

  // The ignored list is case-insensitive, and a link is not followed into the
  // folder it points at (TECH_SPEC §5).
  assert.deepEqual(names(projects), ['visible']);
});

test('a .git file (a worktree checkout) also counts as a repo', async (t) => {
  const root = await tempRoot(t);
  const worktree = path.join(root, 'wt');
  await mkdir(worktree, { recursive: true });
  await writeFile(path.join(worktree, '.git'), 'gitdir: C:/elsewhere/.git/worktrees/wt\n');

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 1 });

  assert.deepEqual(names(projects), ['wt']);
});

test('a repo is recorded but the walk does not go inside it', async (t) => {
  const root = await tempRoot(t);
  const outer = path.join(root, 'outer');
  await makeGitFolder(outer);
  await makeGitFolder(path.join(outer, 'nested'));

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 3 });

  assert.deepEqual(names(projects), ['outer']);
});

test('overlapping roots and duplicated projects collapse to one entry per path', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'repo'));
  const rootAgain = path.join(root, '.', '');

  const { projects } = await scanGitProjects({
    gitRoots: [root, rootAgain, root.toUpperCase() === root ? root : root.toUpperCase()],
    maxDepth: 2,
  });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, 'repo');
  // The stored path keeps the case the user typed.
  assert.equal(projects[0].path, path.join(root, 'repo'));
});

test('a missing root becomes a warning and the scan still returns the rest', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'repo'));
  const missing = path.join(root, 'not-there');

  const { projects, warnings } = await scanGitProjects({
    gitRoots: [missing, root],
    maxDepth: 1,
  });

  assert.deepEqual(names(projects), ['repo']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].path, missing);
  assert.match(warnings[0].message, /not found|cannot|read/i);
});

test('a root that exists but cannot be listed becomes a warning', async (t) => {
  // The trap this guards: lstat succeeds on an unreadable folder, so a probe
  // that only stats would drop the root silently (TECH_SPEC §5: an unreadable
  // root belongs in warnings). Windows has no chmod, so deny read through an
  // ACL; skip where that cannot be set up.
  const root = await mkdtemp(path.join(tmpdir(), 'hub-scanner-'));
  await makeGitFolder(path.join(root, 'repo'));
  const locked = path.join(root, 'locked');
  await mkdir(path.join(locked, 'inside'), { recursive: true });

  const deny = spawnSync('icacls', [locked, '/deny', `${process.env.USERNAME}:(OI)(CI)(RX)`], {
    encoding: 'utf8',
  });
  if (deny.status !== 0) {
    await rm(root, { recursive: true, force: true });
    return t.skip('icacls could not apply the deny ACL on this machine');
  }

  // One hook, in this order: lift the deny ACL first, or the tree cannot be
  // removed at all and the test dies in teardown instead of on its assertion.
  t.after(async () => {
    spawnSync('icacls', [locked, '/remove:d', process.env.USERNAME], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  });

  const { projects, warnings } = await scanGitProjects({ gitRoots: [root, locked], maxDepth: 1 });

  assert.deepEqual(names(projects), ['repo']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].path, locked);
  assert.match(warnings[0].message, /cannot be read|permissions/i);
});

test('the walk stops at a real symlinked directory even at maxDepth 5', async (t) => {
  const root = await tempRoot(t);
  const real = await tempRoot(t);
  await makeGitFolder(path.join(real, 'deep'));
  await symlink(real, path.join(root, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 5 });

  assert.deepEqual(names(projects), []);
  assert.ok(!projects.some((p) => pathKey(p.path).includes('deep')));
});

test('git reads run at most 6 at a time, no matter how many repos are found', async (t) => {
  const root = await tempRoot(t);
  for (let i = 0; i < 10; i += 1) await makeGitFolder(path.join(root, `repo-${i}`));

  let inFlight = 0;
  let peak = 0;
  const readProject = async (repoPath) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 10));
    inFlight -= 1;
    return { path: repoPath, name: path.basename(repoPath) };
  };

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 1, readProject });

  assert.equal(projects.length, 10);
  assert.equal(peak, 6);
});

test('a repo git cannot read stays in the list with an error instead of failing the scan', async (t) => {
  const root = await tempRoot(t);
  const broken = path.join(root, 'broken-repo');
  await mkdir(broken, { recursive: true });
  // A .git file pointing nowhere makes `git status` fail without touching
  // anything outside the temp root.
  await writeFile(path.join(broken, '.git'), 'gitdir: C:/nowhere/not-a-repo\n');
  await makeGitFolder(path.join(root, 'good-repo'));

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 1 });

  const brokenProject = projects.find((p) => p.name === 'broken-repo');
  assert.ok(brokenProject, 'the unreadable repo must still be listed');
  assert.equal(brokenProject.error?.code, 'GIT_FAILED');
  assert.equal(typeof brokenProject.error?.message, 'string');
  assert.equal(brokenProject.git.changedCount, 0);
  assert.equal(projects.some((p) => p.name === 'good-repo'), true);
});

test('a project carries the TECH_SPEC §4.4 fields and the facts read from git', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'repo');
  await makeRepo(repo);

  const { projects } = await scanGitProjects({ gitRoots: [root], maxDepth: 1 });
  const [project] = projects;

  assert.equal(project.name, 'repo');
  assert.equal(project.type, 'git');
  assert.equal(project.source, 'scan');
  assert.equal(project.stack, null);
  assert.equal(project.pinned, false);
  assert.deepEqual(project.tags, []);
  assert.equal(project.note, '');
  assert.equal(project.local, null);
  assert.equal(project.error, null);
  assert.equal(project.git.branch, 'main');
  assert.equal(project.git.hasCommits, true);
  assert.equal(project.git.changedCount, 0);
  assert.match(project.git.lastCommit.hash, /^[0-9a-f]{40}$/);
  assert.equal(project.git.lastCommit.message, 'first commit');
  assert.equal(typeof project.lastActivity, 'string');
  assert.ok(!Number.isNaN(Date.parse(project.lastActivity)));
});

describe('projectService.readOne', () => {
  // TECH_SPEC §5 performance: adding a manual folder or showing a hidden one
  // again reads only that one project instead of rescanning every root.
  test('reads one folder from disk without scanning and without touching the cache', async (t) => {
    const root = await tempRoot(t);
    const repo = path.join(root, 'repo');
    const plain = path.join(root, 'plain');
    const gone = path.join(root, 'not-there');
    await makeRepo(repo);
    await mkdir(plain, { recursive: true });
    await writeFile(path.join(plain, 'index.html'), '<!doctype html>');

    const dataDir = path.join(root, 'data');
    await mkdir(dataDir, { recursive: true });
    await writeFile(
      path.join(dataDir, 'config.json'),
      `${JSON.stringify({ port: 4173, gitRoots: [root], localRoots: [], maxDepth: 1, ignoredFolders: [], editors: [] })}\n`,
    );
    const store = createStore({ dataDir, defaultConfig: { port: 4173, gitRoots: [], localRoots: [], maxDepth: 1, ignoredFolders: [], editors: [] } });
    let scanCalls = 0;
    const service = createProjectService({
      store,
      scan: async () => {
        scanCalls += 1;
        return { projects: [], warnings: [] };
      },
    });

    const repoProject = await service.readOne(repo);
    assert.equal(repoProject.path, repo);
    assert.equal(repoProject.type, 'git');
    assert.equal(repoProject.source, 'scan');
    assert.equal(repoProject.git.branch, 'main');

    // A manual entry reports `source: "manual"`, and the `mode: "local"`
    // item moves a repo to the Local side, the same as in a full scan.
    await writeFile(
      path.join(dataDir, 'projects-meta.json'),
      `${JSON.stringify({
        manualLocalProjects: [plain],
        hiddenPaths: [],
        items: { [pathKey(repo)]: { mode: 'local', pinned: true, tags: ['kerja'], note: 'catatan' } },
      })}\n`,
    );
    const forcedLocal = await service.readOne(repo);
    assert.equal(forcedLocal.type, 'local');
    assert.equal(forcedLocal.pinned, true);
    assert.deepEqual(forcedLocal.tags, ['kerja']);
    assert.equal(forcedLocal.note, 'catatan');

    const plainProject = await service.readOne(plain);
    assert.equal(plainProject.type, 'local');
    assert.equal(plainProject.source, 'manual');
    assert.equal(plainProject.local.status, 'In Progress');

    assert.equal(await service.readOne(gone), null);
    assert.equal(await service.readOne(''), null);
    assert.equal(scanCalls, 0, 'readOne must not walk any root');

    // Nothing was cached either: getProjects still does the first scan.
    const { projects } = await service.getProjects();
    assert.equal(scanCalls, 1);
    assert.deepEqual(projects, []);
  });
});

describe('projectService.gitRootCovers', () => {
  // Convert to Git Repo has to know whether the git scan will still find the
  // folder after it becomes a repo; `localRoots` skips repos, so only a folder
  // under a gitRoot at most maxDepth levels deep is covered (TECH_SPEC §5).
  function storeWith(config) {
    return { readConfig: async () => config };
  }

  test('a root covers itself at depth 0 and children up to maxDepth', async () => {
    const service = createProjectService({
      store: storeWith({ gitRoots: ['C:\\Projects'], maxDepth: 2 }),
    });

    assert.equal(await service.gitRootCovers('C:\\Projects'), true);
    assert.equal(await service.gitRootCovers('C:\\Projects\\anak'), true);
    assert.equal(await service.gitRootCovers('C:\\Projects\\anak\\cucu'), true);
    assert.equal(await service.gitRootCovers('C:\\Projects\\anak\\cucu\\dalam'), false);
  });

  test('a folder outside every gitRoot is not covered', async () => {
    const service = createProjectService({
      store: storeWith({ gitRoots: ['C:\\Projects'], maxDepth: 2 }),
    });

    assert.equal(await service.gitRootCovers('C:\\Lainnya\\tugas'), false);
    // A sibling whose name merely starts with the root's name is not inside it.
    assert.equal(await service.gitRootCovers('C:\\Projects-lain\\tugas'), false);
  });

  test('letter case and trailing separators do not change the answer', async () => {
    const service = createProjectService({
      store: storeWith({ gitRoots: ['C:\\Projects\\RepoA'], maxDepth: 2 }),
    });

    assert.equal(await service.gitRootCovers('c:/projects/repoa/anak/'), true);
    assert.equal(await service.gitRootCovers('C:\\PROJECTS\\REPOA\\ANAK\\CUCU'), true);
  });

  test('a missing or out-of-range maxDepth is clamped like the scan does', async () => {
    const missing = createProjectService({ store: storeWith({ gitRoots: ['C:\\Projects'] }) });
    const tooBig = createProjectService({
      store: storeWith({ gitRoots: ['C:\\Projects'], maxDepth: 99 }),
    });
    const zero = createProjectService({
      store: storeWith({ gitRoots: ['C:\\Projects'], maxDepth: 0 }),
    });

    // Missing depth falls back to the default 2; 99 clamps to 5; 0 clamps to 1.
    assert.equal(await missing.gitRootCovers('C:\\Projects\\a\\b'), true);
    assert.equal(await missing.gitRootCovers('C:\\Projects\\a\\b\\c'), false);
    assert.equal(await tooBig.gitRootCovers('C:\\Projects\\a\\b\\c\\d\\e'), true);
    assert.equal(await tooBig.gitRootCovers('C:\\Projects\\a\\b\\c\\d\\e\\f'), false);
    assert.equal(await zero.gitRootCovers('C:\\Projects\\a'), true);
    assert.equal(await zero.gitRootCovers('C:\\Projects\\a\\b'), false);
  });

  test('no gitRoots at all covers nothing', async () => {
    const service = createProjectService({
      store: storeWith({ gitRoots: [], maxDepth: 2 }),
    });

    assert.equal(await service.gitRootCovers('C:\\Projects\\anak'), false);
  });
});
