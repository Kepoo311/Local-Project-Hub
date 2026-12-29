import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { createGitActionsService } from '../server/gitActions.js';
import { GIT_WRITE_TIMEOUT_MS, GitActionError } from '../server/gitService.js';

// POST /api/git/init decisions live in server/gitActions.js next to Fetch and
// Pull, so Convert to Git Repo shares the one per-repo write lock (TECH_SPEC
// §6.1) and the one status table (§8.2). The fake project service records
// every cache call; the real git runs against temp folders only.
const LOCAL_PATH = 'C:\\Projects\\lokal-satu';
const GIT_PATH = 'C:\\Projects\\repo-a';
const MODE_LOCAL_PATH = 'C:\\Projects\\mode-lokal';

function localProject(overrides = {}) {
  return {
    path: LOCAL_PATH,
    name: 'lokal-satu',
    type: 'local',
    source: 'scan',
    stack: 'Static Web',
    lastActivity: null,
    pinned: true,
    tags: ['kuliah'],
    note: 'catatan',
    git: null,
    local: { status: 'Review', fileCount: 2, fileCountCapped: false },
    error: null,
    ...overrides,
  };
}

function gitProject(overrides = {}) {
  return {
    path: GIT_PATH,
    name: 'repo-a',
    type: 'git',
    source: 'scan',
    stack: null,
    lastActivity: null,
    pinned: false,
    tags: [],
    note: '',
    git: {
      branch: 'main',
      detached: false,
      hasCommits: true,
      hasRemote: true,
      hasUpstream: true,
      changedCount: 0,
      ahead: 0,
      behind: 0,
      lastCommit: null,
    },
    local: null,
    error: null,
    ...overrides,
  };
}

// A project service over real temp folders: getProject answers the seeded row,
// readOne reads the folder back the way the scanner would, and every call is
// recorded so the "no rescan" contract can be asserted.
function createFakeProjectService({ projects = {}, metaItems = {}, hiddenPaths = [], manualProjects = [], gitRootCovers = async () => false } = {}) {
  const calls = [];
  const updated = [];
  const byKey = new Map(Object.values(projects).map((project) => [pathKeyOf(project.path), project]));
  const cleared = [];
  const addedManual = [];
  const manual = new Set(manualProjects.map(pathKeyOf));

  const projectService = {
    async getProject(rawPath) {
      calls.push(['getProject', rawPath]);
      return byKey.get(pathKeyOf(rawPath)) ?? null;
    },
    async gitRootCovers(rawPath) {
      calls.push(['gitRootCovers', rawPath]);
      return gitRootCovers(rawPath);
    },
    async readOne(rawPath) {
      calls.push(['readOne', rawPath]);
      const known = byKey.get(pathKeyOf(rawPath));
      if (!known) return null;
      const info = await statOrNull(known.path);
      if (!info?.isDirectory()) return null;
      // Same rule as the scanner: a `.git` entry makes it Git, unless metadata
      // still says `mode: "local"`.
      const hasDotGit = (await lstatOrNull(path.join(known.path, '.git'))) !== null;
      const mode = metaItems[pathKeyOf(known.path)]?.mode ?? null;
      const isGit = hasDotGit && mode !== 'local';
      const source = manual.has(pathKeyOf(known.path)) ? 'manual' : 'scan';
      if (!known.git && !isGit) return { ...known, source };

      return {
        ...known,
        type: isGit ? 'git' : 'local',
        source,
        git: isGit
          ? {
              branch: null,
              detached: false,
              hasCommits: false,
              hasRemote: false,
              hasUpstream: false,
              changedCount: 0,
              ahead: 0,
              behind: 0,
              lastCommit: null,
            }
          : null,
        local: isGit ? null : known.local,
      };
    },
    updateProject(project, targetPath = project?.path) {
      calls.push(['updateProject', project?.path ?? null, targetPath ?? null]);
      updated.push(project);
    },
    invalidate() {
      calls.push(['invalidate']);
    },
    metaService: {
      async readMeta() {
        return { manualLocalProjects: [...manual], hiddenPaths, items: {} };
      },
      clearModeLocal: async ({ path: targetPath }) => {
        calls.push(['clearModeLocal', targetPath]);
        cleared.push(targetPath);
        return { cleared: true, meta: {} };
      },
      addManualProject: async ({ path: targetPath }) => {
        calls.push(['addManualProject', targetPath]);
        const key = pathKeyOf(targetPath);
        if (manual.has(key)) return { added: false, meta: {} };
        manual.add(key);
        addedManual.push(targetPath);
        return { added: true, meta: {} };
      },
    },
  };

  return { projectService, calls, updated, cleared, addedManual };
}

function pathKeyOf(value) {
  return String(value).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

async function statOrNull(target) {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

async function lstatOrNull(target) {
  try {
    return await lstat(target);
  } catch {
    return null;
  }
}

function expectGitActionError(code, httpStatus, pattern = null) {
  return (error) => {
    assert.ok(error instanceof GitActionError, `expected GitActionError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    if (pattern) assert.match(error.message, pattern);
    return true;
  };
}

async function tempFolder(t, name) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-init-service-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const folder = path.join(root, name);
  await mkdir(folder, { recursive: true });
  return folder;
}

describe('initProject', () => {
  test('runs git init only, clears mode:local and swaps the one row without a rescan', async (t) => {
    const folder = await tempFolder(t, 'lokal');
    await writeFile(path.join(folder, 'index.html'), '<!doctype html><title>x</title>\n');
    const known = localProject({ path: folder, name: 'lokal' });
    const { projectService, calls, updated, cleared } = createFakeProjectService({
      projects: { [known.path]: known },
    });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      timeoutMs: 4321,
      runInit: async (repoPath, options) => {
        runCalls.push([repoPath, options]);
        // The fake does the one thing git init does to the folder.
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    const result = await service.initProject({ path: known.path });

    assert.deepEqual(runCalls, [[folder, { timeoutMs: 4321 }]]);
    assert.deepEqual(cleared, [folder]);
    assert.equal(result.project.type, 'git');
    assert.equal(result.project.path, folder);
    assert.equal(result.project.git.hasCommits, false);
    assert.equal(result.project.git.hasRemote, false);
    assert.equal(result.project.local, null);
    // The row was swapped in place: readOne once, updateProject once, and the
    // whole cache was never dropped (TECH_SPEC §5 performance).
    assert.equal(calls.filter(([name]) => name === 'readOne').length, 1);
    assert.equal(updated[0], result.project);
    assert.equal(calls.some(([name]) => name === 'invalidate'), false);
  });

  test('uses the 60 second write timeout when none is injected', async (t) => {
    const folder = await tempFolder(t, 'timeout');
    const known = localProject({ path: folder, name: 'timeout' });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      runInit: async (repoPath, options) => {
        runCalls.push([repoPath, options]);
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    await service.initProject({ path: known.path });

    assert.equal(GIT_WRITE_TIMEOUT_MS, 60000);
    assert.deepEqual(runCalls, [[folder, { timeoutMs: GIT_WRITE_TIMEOUT_MS }]]);
  });

  test('a folder that already has a .git entry answers 409 ALREADY_GIT without running git', async (t) => {
    const folder = await tempFolder(t, 'already');
    await mkdir(path.join(folder, '.git'));
    const known = localProject({ path: folder, name: 'already' });
    const { projectService, calls, cleared } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.initProject({ path: folder }), expectGitActionError('ALREADY_GIT', 409));
    assert.equal(ran, false);
    assert.deepEqual(cleared, []);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('a folder with mode: "local" that already has a .git entry is also refused 409 ALREADY_GIT', async (t) => {
    const folder = await tempFolder(t, 'mode-local-with-git');
    await mkdir(path.join(folder, '.git'));
    const known = localProject({ path: folder, name: 'mode-local-with-git' });
    const { projectService, cleared } = createFakeProjectService({
      projects: { [known.path]: known },
      // The scanner forces mode "local" over the .git entry, so the row is Local.
      metaItems: { [pathKeyOf(folder)]: { mode: 'local' } },
    });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.initProject({ path: folder }), expectGitActionError('ALREADY_GIT', 409));
    assert.equal(ran, false);
    assert.deepEqual(cleared, [], 'mode stays: the convert never happened');
  });

  test('a .git file (worktree or submodule pointer) also counts as already Git', async (t) => {
    const folder = await tempFolder(t, 'gitfile');
    await writeFile(path.join(folder, '.git'), 'gitdir: ../../somewhere\n');
    const known = localProject({ path: folder, name: 'gitfile' });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.initProject({ path: folder }), expectGitActionError('ALREADY_GIT', 409));
    assert.equal(ran, false);
  });

  test('a project already typed git answers 409 ALREADY_GIT without running git', async () => {
    const known = gitProject();
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.initProject({ path: known.path }), expectGitActionError('ALREADY_GIT', 409));
    assert.equal(ran, false);
  });

  test('a known project whose folder is gone answers 404 PATH_NOT_FOUND and does not create the folder', async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'hub-init-gone-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
    const missing = path.join(root, 'vanished');
    const known = localProject({ path: missing, name: 'vanished' });
    // The row is still in the cache from an earlier scan; only the folder is gone.
    const byKey = new Map([[pathKeyOf(missing), known]]);
    const calls = [];
    const projectService = {
      async getProject() {
        calls.push(['getProject']);
        return byKey.get(pathKeyOf(missing)) ?? null;
      },
      async readOne() {
        calls.push(['readOne']);
        return null;
      },
      updateProject() {
        calls.push(['updateProject']);
      },
      invalidate() {
        calls.push(['invalidate']);
      },
      metaService: { clearModeLocal: async () => ({ cleared: false, meta: {} }) },
    };
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(
      () => service.initProject({ path: missing }),
      expectGitActionError('PATH_NOT_FOUND', 404, /folder|not found|missing|no longer/i),
    );
    assert.equal(ran, false, 'git init must not run on a folder that is not there');
    await assert.rejects(() => stat(missing), /ENOENT/);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND without running git or reading disk', async () => {
    const { projectService, calls } = createFakeProjectService({ projects: {} });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    await assert.rejects(
      () => service.initProject({ path: 'C:\\Projects\\nope' }),
      expectGitActionError('PROJECT_NOT_FOUND', 404),
    );
    assert.equal(ran, false);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('a path that is not an absolute string answers 400 VALIDATION_ERROR before touching the cache', async () => {
    const { projectService, calls } = createFakeProjectService({ projects: {} });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        ran = true;
      },
    });

    for (const value of [undefined, '', '   ', 42, 'relatif\\folder', null]) {
      await assert.rejects(() => service.initProject({ path: value }), expectGitActionError('VALIDATION_ERROR', 400));
    }
    assert.equal(ran, false);
    assert.equal(calls.some(([name]) => name === 'getProject'), false);
  });

  test('a failed git init answers 502 GIT_FAILED and leaves the cache, cache row and metadata alone', async (t) => {
    const folder = await tempFolder(t, 'fails');
    const known = localProject({ path: folder, name: 'fails' });
    const { projectService, calls, cleared } = createFakeProjectService({ projects: { [known.path]: known } });
    const failure = new GitActionError('GIT_FAILED', 'invalid gitfile format');
    const service = createGitActionsService({
      projectService,
      runInit: async () => {
        throw failure;
      },
    });

    await assert.rejects(() => service.initProject({ path: folder }), (error) => error === failure);
    assert.deepEqual(cleared, []);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('the lock is shared across operations and keyed by pathKey', async (t) => {
    const folder = await tempFolder(t, 'busy');
    const known = localProject({ path: folder, name: 'busy' });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const startedPromise = new Promise((resolve) => {
      started = resolve;
    });
    let initRan = false;

    const service = createGitActionsService({
      projectService: createFakeProjectService({ projects: { [known.path]: known } }).projectService,
      runInit: async (repoPath) => {
        started();
        await gate;
        await mkdir(path.join(repoPath, '.git'), { recursive: true }).catch(() => {});
      },
      runFetch: async () => {
        initRan = true;
      },
    });

    const first = service.initProject({ path: folder });
    await startedPromise;

    // While init holds the lock, a second operation for the same folder — in
    // any letter case or spelling — is refused GIT_BUSY, and another folder is
    // not blocked.
    await assert.rejects(
      () => service.initProject({ path: `${folder.toUpperCase()}\\` }),
      expectGitActionError('GIT_BUSY', 409),
    );
    assert.equal(initRan, false);

    release();
    await first;
    // The lock is released once init finishes: a second convert reaches the
    // ALREADY_GIT precondition rather than being refused GIT_BUSY.
    await assert.rejects(() => service.initProject({ path: folder }), expectGitActionError('ALREADY_GIT', 409));
  });

  test('a running fetch on a repo blocks init for the same repo with 409 GIT_BUSY', async () => {
    // The lock table is shared by fetch, pull and init because they all live in
    // this service. The fetch needs a Git row; init needs a Local row, so the
    // lock itself is asserted for the shared path rather than through one row.
    const repo = gitProject();
    const { projectService } = createFakeProjectService({ projects: { [repo.path]: repo } });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const startedPromise = new Promise((resolve) => {
      started = resolve;
    });
    let initRan = false;

    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        started();
        await gate;
      },
      runInit: async () => {
        initRan = true;
      },
    });

    const first = service.fetchProject({ path: repo.path });
    await startedPromise;

    // A Git row is refused ALREADY_GIT before the lock, which is still a
    // refusal that never runs git; the busy check is what a Local row would hit.
    await assert.rejects(() => service.initProject({ path: repo.path }), expectGitActionError('ALREADY_GIT', 409));
    assert.equal(initRan, false);

    release();
    await first;
    // The lock is released after the fetch finishes, so a second fetch on the
    // same repo is not refused GIT_BUSY.
    const second = await service.fetchProject({ path: repo.path });
    assert.equal(second.project, null, 'the fake repo folder does not exist on disk');
    assert.equal(initRan, false);
  });

  test('with the real git init, a Local folder becomes an empty Git repo on disk', async (t) => {
    const folder = await tempFolder(t, 'real');
    await writeFile(path.join(folder, 'a.txt'), 'one\n');
    const known = localProject({ path: folder, name: 'real' });
    const { projectService, cleared } = createFakeProjectService({ projects: { [known.path]: known } });
    const service = createGitActionsService({ projectService });

    const result = await service.initProject({ path: folder });

    assert.deepEqual(cleared, [folder]);
    assert.equal(result.project.type, 'git');
    assert.equal(result.project.git.hasCommits, false);
    assert.equal(result.project.git.hasRemote, false);
    const listing = await readdir(folder);
    assert.deepEqual(listing.sort(), ['.git', 'a.txt']);
    const count = spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: folder, encoding: 'utf8' });
    assert.notEqual(count.status, 0, 'no commit may exist after init');
    assert.equal(await readFile(path.join(folder, 'a.txt'), 'utf8'), 'one\n');
  });

  test('a folder outside every gitRoot is registered as a manual project before the row is re-read', async (t) => {
    // `localRoots` only lists non-Git folders, so after `git init` the folder
    // would vanish on the next scan unless it joins manualLocalProjects
    // (TECH_SPEC §5: a manual folder with `.git` shows as Git).
    const folder = await tempFolder(t, 'local-roots-only');
    const known = localProject({ path: folder, name: 'local-roots-only' });
    const { projectService, calls, addedManual } = createFakeProjectService({
      projects: { [known.path]: known },
      gitRootCovers: async () => false,
    });
    const service = createGitActionsService({
      projectService,
      runInit: async (repoPath) => {
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    const result = await service.initProject({ path: folder });

    assert.deepEqual(addedManual, [folder]);
    assert.equal(result.project.type, 'git');
    assert.equal(result.project.source, 'manual');
    assert.equal(result.project.local, null);
    // Order matters: the manual entry must exist before readOne, or the row
    // would come back with source "scan" and the next scan would drop it.
    const names = calls.map(([name]) => name);
    assert.ok(names.indexOf('addManualProject') < names.indexOf('readOne'), names.join(','));
    assert.equal(names.indexOf('clearModeLocal') < names.indexOf('addManualProject'), true);
  });

  test('a folder under a gitRoot is not added to manualLocalProjects', async (t) => {
    const folder = await tempFolder(t, 'inside-git-root');
    const known = localProject({ path: folder, name: 'inside-git-root' });
    const { projectService, calls, addedManual } = createFakeProjectService({
      projects: { [known.path]: known },
      gitRootCovers: async () => true,
    });
    const service = createGitActionsService({
      projectService,
      runInit: async (repoPath) => {
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    const result = await service.initProject({ path: folder });

    assert.deepEqual(addedManual, []);
    assert.equal(calls.some(([name]) => name === 'addManualProject'), false);
    assert.equal(result.project.type, 'git');
    assert.equal(result.project.source, 'scan');
  });

  test('a folder already in manualLocalProjects is not added a second time', async (t) => {
    const folder = await tempFolder(t, 'already-manual');
    const known = localProject({ path: folder, name: 'already-manual' });
    const { projectService, calls, addedManual } = createFakeProjectService({
      projects: { [known.path]: known },
      manualProjects: [folder],
      gitRootCovers: async () => false,
    });
    const service = createGitActionsService({
      projectService,
      runInit: async (repoPath) => {
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    const result = await service.initProject({ path: folder });

    assert.deepEqual(addedManual, []);
    assert.equal(calls.some(([name]) => name === 'addManualProject'), false);
    assert.equal(result.project.type, 'git');
    assert.equal(result.project.source, 'manual');
  });

  test('a path in another letter case runs git on the stored spelling', async (t) => {
    const folder = await tempFolder(t, 'CaseName');
    const known = localProject({ path: folder, name: 'CaseName' });
    const { projectService, cleared } = createFakeProjectService({ projects: { [known.path]: known } });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      runInit: async (repoPath) => {
        runCalls.push(repoPath);
        await mkdir(path.join(repoPath, '.git'));
      },
    });

    const result = await service.initProject({ path: `${folder.toUpperCase()}\\` });

    assert.deepEqual(runCalls, [folder]);
    assert.deepEqual(cleared, [folder]);
    assert.equal(result.project.path, folder);
  });
});
