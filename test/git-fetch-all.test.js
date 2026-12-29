import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FETCH_ALL_CONCURRENCY, createGitActionsService } from '../server/gitActions.js';
import { GitActionError } from '../server/gitService.js';

// POST /api/git/fetch-all (TECH_SPEC §6.1, §8.3, ticket 03): every known Git
// project is fetched with at most four in flight, a failure only affects its
// own item, and a repo that is already running another write is reported
// GIT_BUSY instead of failing the whole request. The service reuses the
// per-repo lock, the preconditions and the single-row swap of ticket 01.

const ROOT = 'C:\\Projects';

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

function gitProject(name, overrides = {}) {
  return {
    path: `${ROOT}\\${name}`,
    name,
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

function localProject(name) {
  return {
    path: `${ROOT}\\${name}`,
    name,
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
  };
}

function pathKeyOf(value) {
  return String(value).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function createFakeProjectService({ projects = [], fresh = {} } = {}) {
  const calls = [];
  const updated = [];
  const byKey = new Map(projects.map((project) => [pathKeyOf(project.path), project]));
  const freshByKey = new Map(Object.entries(fresh).map(([key, project]) => [pathKeyOf(key), project]));

  const projectService = {
    async getProjects() {
      calls.push(['getProjects']);
      return { projects, warnings: [], scannedAt: '2026-01-01T00:00:00.000Z' };
    },
    async getProject(rawPath) {
      calls.push(['getProject', rawPath]);
      return byKey.get(pathKeyOf(rawPath)) ?? null;
    },
    async readOne(rawPath) {
      calls.push(['readOne', rawPath]);
      const key = pathKeyOf(rawPath);
      return freshByKey.get(key) ?? byKey.get(key) ?? null;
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

describe('fetchAllProjects', () => {
  test('fetches every Git project in order, swaps only successful rows, and reports per-item results', async () => {
    const repoA = gitProject('repo-a');
    const repoB = gitProject('repo-b');
    const repoC = gitProject('repo-c');
    const local = localProject('lokal');
    const freshA = gitProject('repo-a', { git: gitBlock({ behind: 2 }) });
    const freshC = gitProject('repo-c', { git: gitBlock({ behind: 1 }) });
    const { projectService, calls, updated } = createFakeProjectService({
      projects: [repoA, local, repoB, repoC],
      fresh: { [repoA.path]: freshA, [repoC.path]: freshC },
    });
    const failure = new GitActionError('GIT_FAILED', 'Remote not found.');
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        if (repoPath === repoB.path) throw failure;
      },
    });

    const result = await service.fetchAllProjects();

    assert.deepEqual(result, {
      results: [
        { path: repoA.path, ok: true },
        { path: repoB.path, ok: false, error: { code: 'GIT_FAILED', message: 'Remote not found.' } },
        { path: repoC.path, ok: true },
      ],
    });
    // Success items carry only `{ path, ok }` (ticket 03 acceptance).
    assert.deepEqual(Object.keys(result.results[0]).sort(), ['ok', 'path']);
    assert.deepEqual(
      calls.filter(([name]) => name === 'readOne').map(([, repoPath]) => repoPath),
      [repoA.path, repoC.path],
    );
    assert.deepEqual(updated, [freshA, freshC]);
    assert.equal(calls.some(([name]) => name === 'invalidate'), false);
    assert.equal(calls.filter(([name]) => name === 'getProjects').length, 1);
  });

  test('results keep the project order even when a later repo finishes first', async () => {
    const repoA = gitProject('repo-a');
    const repoB = gitProject('repo-b');
    const { projectService } = createFakeProjectService({ projects: [repoA, repoB] });
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        if (repoPath === repoA.path) await new Promise((resolve) => setTimeout(resolve, 40));
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.deepEqual(results, [
      { path: repoA.path, ok: true },
      { path: repoB.path, ok: true },
    ]);
  });

  test('a repo already running another write is reported GIT_BUSY while the others still fetch', async () => {
    const repoA = gitProject('repo-a');
    const repoB = gitProject('repo-b');
    const { projectService } = createFakeProjectService({ projects: [repoA, repoB] });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const startedPromise = new Promise((resolve) => {
      started = resolve;
    });
    const fetched = [];

    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        fetched.push(repoPath);
        if (repoPath === repoA.path) {
          started();
          await gate;
        }
      },
    });

    const first = service.fetchProject({ path: repoA.path });
    await startedPromise;

    const { results } = await service.fetchAllProjects();

    assert.deepEqual(results, [
      {
        path: repoA.path,
        ok: false,
        error: {
          code: 'GIT_BUSY',
          message: 'This repository is already running another Git operation. Try again in a moment.',
        },
      },
      { path: repoB.path, ok: true },
    ]);
    assert.deepEqual(fetched, [repoA.path, repoB.path]);

    release();
    await first;
  });

  test('a repo without a remote is reported VALIDATION_ERROR and the others still fetch', async () => {
    const solo = gitProject('repo-solo', { git: gitBlock({ hasRemote: false, hasUpstream: false }) });
    const repoB = gitProject('repo-b');
    const { projectService } = createFakeProjectService({ projects: [solo, repoB] });
    const fetched = [];
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        fetched.push(repoPath);
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.equal(results.length, 2);
    assert.equal(results[0].path, solo.path);
    assert.equal(results[0].ok, false);
    assert.equal(results[0].error.code, 'VALIDATION_ERROR');
    assert.match(results[0].error.message, /remote/i);
    assert.deepEqual(results[1], { path: repoB.path, ok: true });
    assert.deepEqual(fetched, [repoB.path]);
  });

  test('a repo whose read failed is reported GIT_FAILED with its cause', async () => {
    const broken = gitProject('repo-broken', {
      error: { code: 'GIT_FAILED', message: 'Git could not read this repository.' },
      git: gitBlock({ hasRemote: false, hasUpstream: false }),
    });
    const repoB = gitProject('repo-b');
    const { projectService } = createFakeProjectService({ projects: [broken, repoB] });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        if (repoPath === repoB.path) ran = true;
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.equal(results[0].ok, false);
    assert.equal(results[0].error.code, 'GIT_FAILED');
    assert.match(results[0].error.message, /could not read this repository/);
    assert.deepEqual(results[1], { path: repoB.path, ok: true });
    assert.equal(ran, true);
  });

  test('timeout and auth failures keep their TECH_SPEC §8.2 codes', async () => {
    const auth = gitProject('repo-auth');
    const timeout = gitProject('repo-timeout');
    const { projectService } = createFakeProjectService({ projects: [auth, timeout] });
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        if (repoPath === auth.path) throw new GitActionError('GIT_AUTH_FAILED', 'Git could not authenticate.');
        throw new GitActionError('GIT_TIMEOUT', 'Git did not answer within 60 seconds.');
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.deepEqual(
      results.map((item) => item.error?.code),
      ['GIT_AUTH_FAILED', 'GIT_TIMEOUT'],
    );
  });

  test('an unexpected error becomes GIT_FAILED for that item only', async () => {
    const repoA = gitProject('repo-a');
    const repoB = gitProject('repo-b');
    const { projectService } = createFakeProjectService({ projects: [repoA, repoB] });
    const service = createGitActionsService({
      projectService,
      runFetch: async (repoPath) => {
        if (repoPath === repoA.path) throw new Error('spawn failed');
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.equal(results[0].ok, false);
    assert.equal(results[0].error.code, 'GIT_FAILED');
    assert.equal(results[0].error.message, 'spawn failed');
    assert.deepEqual(results[1], { path: repoB.path, ok: true });
  });

  test('runs at most four fetches at a time and more than one', async () => {
    const repos = Array.from({ length: 10 }, (_, index) => gitProject(`repo-${String(index).padStart(2, '0')}`));
    const { projectService } = createFakeProjectService({ projects: repos });
    let active = 0;
    let peak = 0;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 25));
        active -= 1;
      },
    });

    const { results } = await service.fetchAllProjects();

    assert.equal(FETCH_ALL_CONCURRENCY, 4);
    assert.equal(results.length, 10);
    assert.equal(results.every((item) => item.ok), true);
    assert.ok(peak <= 4, `peak in-flight fetches ${peak} exceeded 4`);
    assert.ok(peak > 1, `expected concurrent fetches, peak was ${peak}`);
  });

  test('a project list with no Git projects answers an empty results array', async () => {
    const { projectService, calls } = createFakeProjectService({ projects: [localProject('lokal')] });
    let ran = false;
    const service = createGitActionsService({
      projectService,
      runFetch: async () => {
        ran = true;
      },
    });

    const result = await service.fetchAllProjects();

    assert.deepEqual(result, { results: [] });
    assert.equal(ran, false);
    assert.equal(calls.some(([name]) => name === 'readOne' || name === 'updateProject'), false);
  });
});
