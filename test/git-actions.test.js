import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createGitActionsService } from '../server/gitActions.js';
import { GIT_WRITE_TIMEOUT_MS, GitActionError } from '../server/gitService.js';

// POST /api/git/fetch and /api/git/pull decisions live in server/gitActions.js
// (AGENTS.md: routes only validate and call a service). These tests pin the
// per-repo lock, the preconditions that never reach git, and the single-row
// cache swap from TECH_SPEC §5 performance and §6.1.

const REPO_PATH = 'C:\\Projects\\repo-a';
const OTHER_PATH = 'C:\\Projects\\repo-b';

function gitBlock(overrides = {}) {
  return {
    branch: 'main',
    detached: false,
    hasCommits: true,
    hasRemote: true,
    hasUpstream: true,
    changedCount: 0,
    ahead: 0,
    behind: 0,
    lastCommit: null,
    ...overrides,
  };
}

function gitProject(overrides = {}) {
  return {
    path: REPO_PATH,
    name: 'repo-a',
    type: 'git',
    source: 'scan',
    stack: null,
    lastActivity: null,
    pinned: false,
    tags: [],
    note: '',
    git: gitBlock(),
    local: null,
    error: null,
    ...overrides,
  };
}

function localProject(overrides = {}) {
  return {
    path: 'C:\\Projects\\lokal',
    name: 'lokal',
    type: 'local',
    source: 'scan',
    stack: 'Static Web',
    lastActivity: null,
    pinned: false,
    tags: [],
    note: '',
    git: null,
    local: { status: 'In Progress', fileCount: 1, fileCountCapped: false },
    error: null,
    ...overrides,
  };
}

function pathKeyOf(value) {
  return String(value).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function createFakeProjectService({ projects = {}, readOneResult } = {}) {
  const calls = [];
  const updated = [];
  const byKey = new Map(Object.values(projects).map((project) => [pathKeyOf(project.path), project]));

  const projectService = {
    async getProject(rawPath) {
      calls.push(['getProject', rawPath]);
      return byKey.get(pathKeyOf(rawPath)) ?? null;
    },
    async readOne(rawPath) {
      calls.push(['readOne', rawPath]);
      if (readOneResult !== undefined) return readOneResult;
      return byKey.get(pathKeyOf(rawPath)) ?? null;
    },
    updateProject(project, targetPath = project?.path) {
      calls.push(['updateProject', project?.path ?? null, targetPath ?? null]);
      updated.push(project);
    },
    invalidate() {
      calls.push(['invalidate']);
    },
  };

  return { projectService, calls, updated };
}

function expectGitActionError(code, httpStatus, messagePattern = null) {
  return (error) => {
    assert.ok(error instanceof GitActionError, `expected GitActionError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  };
}

describe('fetchProject', () => {
  test('runs fetch, swaps the one cached row and answers { project }', async () => {
    const known = gitProject();
    const fresh = gitProject({ git: gitBlock({ behind: 1 }) });
    const { projectService, calls, updated } = createFakeProjectService({
      projects: { [known.path]: known },
      readOneResult: fresh,
    });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      timeoutMs: 4321,
      runFetch: async (repoPath, options) => {
        runCalls.push([repoPath, options]);
      },
    });

    const result = await service.fetchProject({ path: known.path });

    assert.deepEqual(result, { project: fresh });
    assert.deepEqual(runCalls, [[known.path, { timeoutMs: 4321 }]]);
    assert.deepEqual(calls, [
      ['getProject', known.path],
      ['readOne', known.path],
      ['updateProject', fresh.path, fresh.path],
    ]);
    assert.equal(updated[0], fresh);
    assert.equal(calls.some(([name]) => name === 'invalidate'), false);
  });

  test('uses the 60 second write timeout when none is injected', async () => {
    const known = gitProject();
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath, options) => {
        runCalls.push([repoPath, options]);
      },
    });

    await service.fetchProject({ path: known.path });

    assert.equal(GIT_WRITE_TIMEOUT_MS, 60000);
    assert.deepEqual(runCalls, [[known.path, { timeoutMs: GIT_WRITE_TIMEOUT_MS }]]);
  });

  test('an unknown path answers PROJECT_NOT_FOUND without running git', async () => {
    const { projectService } = createFakeProjectService({ projects: {} });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        ran = true;
      },
      runPull: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.fetchProject({ path: 'C:\\Projects\\nope' }), expectGitActionError('PROJECT_NOT_FOUND', 404));
    await assert.rejects(() => service.pullProject({ path: 'C:\\Projects\\nope' }), expectGitActionError('PROJECT_NOT_FOUND', 404));
    assert.equal(ran, false);
  });

  test('a Local project answers VALIDATION_ERROR without running git', async () => {
    const local = localProject();
    const { projectService, calls } = createFakeProjectService({ projects: { [local.path]: local } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        ran = true;
      },
      runPull: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.fetchProject({ path: local.path }), expectGitActionError('VALIDATION_ERROR', 400));
    await assert.rejects(() => service.pullProject({ path: local.path }), expectGitActionError('VALIDATION_ERROR', 400));
    assert.equal(ran, false);
    assert.equal(calls.some(([name]) => name === 'readOne'), false);
  });

  test('a repo without a remote answers VALIDATION_ERROR naming the reason and never runs git', async () => {
    const known = gitProject({ git: gitBlock({ hasRemote: false, hasUpstream: false }) });
    const { projectService, calls } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        ran = true;
      },
    });

    await assert.rejects(
      () => service.fetchProject({ path: known.path }),
      expectGitActionError('VALIDATION_ERROR', 400, /remote/i),
    );
    assert.equal(ran, false);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('a project whose read failed answers GIT_FAILED with its cause', async () => {
    const known = gitProject({
      error: { code: 'GIT_FAILED', message: 'Git could not read this repository.' },
      git: gitBlock({ hasRemote: false, hasUpstream: false }),
    });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        ran = true;
      },
    });

    await assert.rejects(
      () => service.fetchProject({ path: known.path }),
      expectGitActionError('GIT_FAILED', 502, /could not read this repository/),
    );
    assert.equal(ran, false);
  });

  test('a path in another letter case runs git and swaps the cache under the stored spelling', async () => {
    const known = gitProject();
    const fresh = gitProject();
    const { projectService, calls } = createFakeProjectService({
      projects: { [known.path]: known },
      readOneResult: fresh,
    });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        runCalls.push(repoPath);
      },
    });

    const result = await service.fetchProject({ path: 'c:/projects/REPO-A/' });

    assert.equal(result.project, fresh);
    assert.deepEqual(runCalls, [known.path]);
    assert.deepEqual(calls, [
      ['getProject', 'c:/projects/REPO-A/'],
      ['readOne', known.path],
      ['updateProject', known.path, known.path],
    ]);
  });

  test('a failed git fetch propagates the error and does not swap the cached row', async () => {
    const known = gitProject();
    const { projectService, calls } = createFakeProjectService({ projects: { [known.path]: known } });
    const failure = new GitActionError('GIT_TIMEOUT', 'Git did not answer within 60 seconds.');
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        throw failure;
      },
    });

    await assert.rejects(() => service.fetchProject({ path: known.path }), (error) => error === failure);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });
});

describe('pullProject', () => {
  test('runs pull --ff-only, answers { project, filesChanged } and swaps the one cached row', async () => {
    const known = gitProject();
    const fresh = gitProject({ git: gitBlock({ ahead: 0, behind: 0 }) });
    const { projectService, calls } = createFakeProjectService({
      projects: { [known.path]: known },
      readOneResult: fresh,
    });
    const runCalls = [];
    const service = createGitActionsService({
      projectService,
      timeoutMs: 4321,
      runPull: async (repoPath, options) => {
        runCalls.push([repoPath, options]);
        return { filesChanged: 2 };
      },
    });

    const result = await service.pullProject({ path: known.path });

    assert.deepEqual(result, { project: fresh, filesChanged: 2 });
    assert.deepEqual(runCalls, [[known.path, { timeoutMs: 4321 }]]);
    assert.deepEqual(calls, [
      ['getProject', known.path],
      ['readOne', known.path],
      ['updateProject', fresh.path, fresh.path],
    ]);
    assert.equal(calls.some(([name]) => name === 'invalidate'), false);
  });

  test('a detached HEAD answers VALIDATION_ERROR naming the cause before git runs', async () => {
    const known = gitProject({ git: gitBlock({ detached: true, branch: null, hasUpstream: false }) });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.pullProject({ path: known.path }), expectGitActionError('VALIDATION_ERROR', 400, /detached/i));
    assert.equal(ran, false);
  });

  test('a repo without a remote answers VALIDATION_ERROR naming the reason before git runs', async () => {
    const known = gitProject({ git: gitBlock({ hasRemote: false, hasUpstream: false }) });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        ran = true;
      },
    });

    await assert.rejects(() => service.pullProject({ path: known.path }), expectGitActionError('VALIDATION_ERROR', 400, /remote/i));
    assert.equal(ran, false);
  });

  test('a branch without an upstream answers VALIDATION_ERROR naming the branch', async () => {
    const known = gitProject({ git: gitBlock({ branch: 'feature', hasUpstream: false, ahead: 0, behind: 0 }) });
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        ran = true;
      },
    });

    await assert.rejects(
      () => service.pullProject({ path: known.path }),
      expectGitActionError('VALIDATION_ERROR', 400, /upstream/i),
    );
    await assert.rejects(() => service.pullProject({ path: known.path }), /feature/);
    assert.equal(ran, false);
  });

  test('cached ahead and behind facts never block a pull before git runs', async () => {
    // The cached ahead/behind numbers can be stale (the user merged and pushed
    // outside the app), so they must not refuse a pull: git itself decides
    // with `pull --ff-only` and answers NOT_FAST_FORWARD when truly diverged.
    const known = gitProject({ git: gitBlock({ ahead: 2, behind: 1 }) });
    const fresh = gitProject({ git: gitBlock({ ahead: 0, behind: 0 }) });
    const { projectService, calls } = createFakeProjectService({
      projects: { [known.path]: known },
      readOneResult: fresh,
    });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        ran = true;
        return { filesChanged: 1 };
      },
    });

    const result = await service.pullProject({ path: known.path });

    assert.equal(ran, true);
    assert.deepEqual(result, { project: fresh, filesChanged: 1 });
    assert.deepEqual(calls, [
      ['getProject', known.path],
      ['readOne', known.path],
      ['updateProject', fresh.path, fresh.path],
    ]);
  });

  test('a NOT_FAST_FORWARD from git is propagated and the cached row is not swapped', async () => {
    const known = gitProject({ git: gitBlock({ ahead: 2, behind: 1 }) });
    const { projectService, calls } = createFakeProjectService({ projects: { [known.path]: known } });
    const failure = new GitActionError(
      'NOT_FAST_FORWARD',
      'Branch "main" has diverged from its upstream and needs a merge or rebase outside this app.',
    );
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        ran = true;
        throw failure;
      },
    });

    await assert.rejects(() => service.pullProject({ path: known.path }), (error) => error === failure);
    assert.equal(ran, true);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });

  test('a failed git pull propagates the error and does not swap the cached row', async () => {
    const known = gitProject();
    const { projectService, calls } = createFakeProjectService({ projects: { [known.path]: known } });
    const failure = new GitActionError('NOT_FAST_FORWARD', 'Branch "main" has diverged.');
    const service = createGitActionsService({
      projectService,
      runPull: async () => {
        throw failure;
      },
    });

    await assert.rejects(() => service.pullProject({ path: known.path }), (error) => error === failure);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });
});

describe('one write operation per repo', () => {
  test('a second write for the same repo answers GIT_BUSY without calling git again, and the lock is released', async () => {
    const repoA = gitProject();
    const repoB = gitProject({ path: OTHER_PATH, name: 'repo-b' });
    const { projectService } = createFakeProjectService({
      projects: { [repoA.path]: repoA, [repoB.path]: repoB },
    });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const startedPromise = new Promise((resolve) => {
      started = resolve;
    });
    const runCalls = [];

    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        runCalls.push(['fetch', repoPath]);
        started();
        await gate;
      },
      runPull: async (repoPath) => {
        runCalls.push(['pull', repoPath]);
        return { filesChanged: 0 };
      },
    });

    const first = service.fetchProject({ path: repoA.path });
    await startedPromise;

    // Same repo, other letter case and another operation: both are refused
    // before git is invoked a second time.
    await assert.rejects(() => service.fetchProject({ path: repoA.path.toUpperCase() }), expectGitActionError('GIT_BUSY', 409));
    await assert.rejects(() => service.pullProject({ path: repoA.path }), expectGitActionError('GIT_BUSY', 409));
    assert.equal(runCalls.length, 1);

    // Another repository is not blocked by repo A's lock.
    const other = await service.pullProject({ path: repoB.path });
    assert.equal(other.filesChanged, 0);

    release();
    const result = await first;
    assert.equal(result.project.path, repoA.path);

    // Once the first operation finishes, repo A can run again.
    const again = await service.pullProject({ path: repoA.path });
    assert.equal(again.filesChanged, 0);
    assert.equal(runCalls.filter(([kind, repoPath]) => kind === 'fetch' && repoPath === repoA.path).length, 1);
    assert.equal(runCalls.filter(([kind, repoPath]) => kind === 'pull' && repoPath === repoA.path).length, 1);
  });

  test('the lock is released even when the operation fails', async () => {
    const known = gitProject();
    const { projectService } = createFakeProjectService({ projects: { [known.path]: known } });
    let attempts = 0;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        attempts += 1;
        if (attempts === 1) throw new GitActionError('GIT_FAILED', 'remote missing');
      },
    });

    await assert.rejects(() => service.fetchProject({ path: known.path }), expectGitActionError('GIT_FAILED', 502));
    const second = await service.fetchProject({ path: known.path });
    assert.equal(second.project.path, known.path);
    assert.equal(attempts, 2);
  });
});
