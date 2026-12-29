import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { createGitChangesService, readGitChanges } from '../server/gitChanges.js';
import { GitActionError } from '../server/gitService.js';

// GET /api/git/changes (TECH_SPEC §8.3, ticket 02) against real repositories in
// a temp folder: modified, staged add, untracked, deleted, renamed, binary and
// a repo without commits. No test touches the user's repos or sandbox/.
function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${repo}: ${result.stderr}`);
  return result.stdout.trim();
}

function initRepo(repo) {
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', '--local', 'user.name', 'Changes Test']);
  git(repo, ['config', '--local', 'user.email', 'changes@example.invalid']);
  git(repo, ['config', '--local', 'core.autocrlf', 'false']);
  git(repo, ['config', '--local', 'credential.helper', '']);
}

async function tempRepo(t, name) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-git-changes-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const repo = path.join(root, name);
  await mkdir(repo);
  initRepo(repo);
  return repo;
}

async function commitBase(repo, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(repo, file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
}

function byPath(files, target) {
  return files.find((entry) => entry.path === target);
}

test('reads modified, staged add, untracked, deleted, renamed and binary files', async (t) => {
  const repo = await tempRepo(t, 'repo-berubah');
  await commitBase(repo, {
    'app.js': 'line1\nline2\n',
    'staged.txt': 's1\n',
    'del.txt': 'd1\n',
    'old name.txt': 'o1\nline2\nline3\nline4\nline5\n',
    'logo.png': Buffer.from([0, 1, 2, 3, 255, 254, 0, 10, 13]),
    'spasi nama.txt': 'x\n',
  });

  await writeFile(path.join(repo, 'app.js'), 'line1\nchanged\n');
  await writeFile(path.join(repo, 'staged.txt'), 's1\ns2\n');
  git(repo, ['add', 'staged.txt']);
  await writeFile(path.join(repo, 'untracked.txt'), 'u\n');
  await rm(path.join(repo, 'del.txt'));
  await mkdir(path.join(repo, 'baru'), { recursive: true });
  git(repo, ['mv', 'old name.txt', 'baru/renamed.txt']);
  await writeFile(path.join(repo, 'logo.png'), Buffer.from([0, 9, 9, 9, 0, 10]));
  await writeFile(path.join(repo, 'spasi nama.txt'), 'x2\n');

  const { files } = await readGitChanges(repo);

  assert.deepEqual(byPath(files, 'app.js'), { path: 'app.js', code: 'M', additions: 1, deletions: 1 });
  // A staged add of a brand new file would be A; a staged change to a tracked
  // file is M, because the numbers come from diff HEAD as one row.
  assert.deepEqual(byPath(files, 'staged.txt'), { path: 'staged.txt', code: 'M', additions: 1, deletions: 0 });
  assert.deepEqual(byPath(files, 'untracked.txt'), { path: 'untracked.txt', code: '??', additions: null, deletions: null });
  assert.deepEqual(byPath(files, 'del.txt'), { path: 'del.txt', code: 'D', additions: 0, deletions: 1 });
  assert.deepEqual(byPath(files, 'logo.png'), { path: 'logo.png', code: 'M', additions: null, deletions: null });
  assert.deepEqual(byPath(files, 'spasi nama.txt'), { path: 'spasi nama.txt', code: 'M', additions: 1, deletions: 1 });
  // The rename is reported under the destination path, never the origin.
  assert.equal(byPath(files, 'old name.txt'), undefined);
  assert.equal(byPath(files, 'baru/renamed.txt')?.code, 'R');
  // 6 tracked changes plus 1 untracked.
  assert.equal(files.length, 7);
});

test('a staged new file is A with its line count from diff HEAD', async (t) => {
  const repo = await tempRepo(t, 'repo-added');
  await commitBase(repo, { 'app.js': 'a\n' });

  await mkdir(path.join(repo, 'dir'), { recursive: true });
  await writeFile(path.join(repo, 'dir', 'baru.txt'), 'one\ntwo\nthree\n');
  git(repo, ['add', 'dir/baru.txt']);

  const { files } = await readGitChanges(repo);

  assert.deepEqual(files, [
    { path: 'dir/baru.txt', code: 'A', additions: 3, deletions: 0 },
  ]);
});

test('non-ASCII names stay intact and use forward slashes', async (t) => {
  const repo = await tempRepo(t, 'repo-unicode');
  await commitBase(repo, { 'temp.txt': 't\n' });

  await mkdir(path.join(repo, 'catatan'), { recursive: true });
  await writeFile(path.join(repo, 'catatan', 'ünïcode-ファイル.txt'), 'isi\n');
  await writeFile(path.join(repo, 'spasi nama.txt'), 'dua\n');

  const { files } = await readGitChanges(repo);

  assert.deepEqual(
    files.map((entry) => [entry.path, entry.code]),
    [
      ['catatan/ünïcode-ファイル.txt', '??'],
      ['spasi nama.txt', '??'],
    ],
  );
});

test('a repo without commits reports its untracked files with null numbers', async (t) => {
  const repo = await tempRepo(t, 'repo-unborn');
  await writeFile(path.join(repo, 'README.md'), 'hi\n');
  await mkdir(path.join(repo, 'catatan'), { recursive: true });
  await writeFile(path.join(repo, 'catatan', 'awal.txt'), 'awal\n');

  const { files } = await readGitChanges(repo, { hasCommits: false });

  assert.deepEqual(files, [
    { path: 'README.md', code: '??', additions: null, deletions: null },
    { path: 'catatan/awal.txt', code: '??', additions: null, deletions: null },
  ]);
});

test('a clean repo answers an empty list and never changes the worktree', async (t) => {
  const repo = await tempRepo(t, 'repo-clean');
  await commitBase(repo, { 'a.txt': 'a\n' });

  const before = git(repo, ['status', '--porcelain']);
  const result = await readGitChanges(repo);

  assert.deepEqual(result, { files: [] });
  assert.equal(git(repo, ['status', '--porcelain']), before);
});

// A minimal projectService double, matching the shape scanner.js exposes.
function fakeProjectService(project) {
  return {
    async getProject() {
      return project;
    },
  };
}

function gitProject(overrides = {}) {
  return {
    path: 'C:\\Projects\\repo-a',
    name: 'repo-a',
    type: 'git',
    source: 'scan',
    git: { branch: 'main', detached: false, hasCommits: true, changedCount: 0, lastCommit: null },
    error: null,
    ...overrides,
  };
}

function expectGitError(code, httpStatus) {
  return (error) => {
    assert.ok(error instanceof GitActionError, `expected GitActionError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    assert.ok(error.message.length > 0);
    return true;
  };
}

describe('createGitChangesService', () => {
  test('reads the stored project path, not the request spelling, and passes hasCommits', async () => {
    const known = gitProject({ git: { branch: 'main', hasCommits: false, changedCount: 0, lastCommit: null } });
    const calls = [];
    const service = createGitChangesService({
      projectService: fakeProjectService(known),
      runChanges: async (repoPath, options) => {
        calls.push([repoPath, options]);
        return { files: [] };
      },
    });

    const result = await service.getChanges({ path: 'c:/projects/REPO-A/' });

    assert.deepEqual(result, { files: [] });
    assert.deepEqual(calls, [[known.path, { hasCommits: false }]]);
  });

  test('an empty path answers 400 VALIDATION_ERROR without reading the project', async () => {
    let asked = false;
    const service = createGitChangesService({
      projectService: { async getProject() { asked = true; return null; } },
      runChanges: async () => ({ files: [] }),
    });

    for (const value of [undefined, '', '   ', 42]) {
      await assert.rejects(() => service.getChanges({ path: value }), expectGitError('VALIDATION_ERROR', 400));
    }
    await assert.rejects(() => service.getChanges(), expectGitError('VALIDATION_ERROR', 400));
    assert.equal(asked, false);
  });

  test('an unknown project answers 404 PROJECT_NOT_FOUND without running git', async () => {
    let ran = false;
    const service = createGitChangesService({
      projectService: fakeProjectService(null),
      runChanges: async () => { ran = true; return { files: [] }; },
    });

    await assert.rejects(() => service.getChanges({ path: 'C:\\nope' }), expectGitError('PROJECT_NOT_FOUND', 404));
    assert.equal(ran, false);
  });

  test('a Local project answers 400 VALIDATION_ERROR without running git', async () => {
    let ran = false;
    const local = gitProject({ type: 'local', git: null, local: { status: 'In Progress', fileCount: 1, fileCountCapped: false } });
    const service = createGitChangesService({
      projectService: fakeProjectService(local),
      runChanges: async () => { ran = true; return { files: [] }; },
    });

    await assert.rejects(() => service.getChanges({ path: local.path }), expectGitError('VALIDATION_ERROR', 400));
    assert.equal(ran, false);
  });

  test('a project whose read failed answers 502 GIT_FAILED with its cause', async () => {
    let ran = false;
    const broken = gitProject({ git: null, error: { code: 'GIT_FAILED', message: 'Git could not read this repository.' } });
    const service = createGitChangesService({
      projectService: fakeProjectService(broken),
      runChanges: async () => { ran = true; return { files: [] }; },
    });

    await assert.rejects(() => service.getChanges({ path: broken.path }), expectGitError('GIT_FAILED', 502));
    assert.equal(ran, false);
  });

  test('a git failure propagates as GIT_FAILED (502) and a generic error is wrapped', async () => {
    const known = gitProject();
    const failure = new GitActionError('GIT_FAILED', 'fatal: bad object HEAD');
    const service = createGitChangesService({
      projectService: fakeProjectService(known),
      runChanges: async () => { throw failure; },
    });
    await assert.rejects(() => service.getChanges({ path: known.path }), (error) => error === failure);

    const wrapped = createGitChangesService({
      projectService: fakeProjectService(known),
      runChanges: async () => { throw new Error('spawn failed'); },
    });
    await assert.rejects(() => wrapped.getChanges({ path: known.path }), (error) => {
      expectGitError('GIT_FAILED', 502)(error);
      assert.match(error.message, /spawn failed/);
      return true;
    });
  });

  test('a repo that stops being a git repo answers GIT_FAILED from readGitChanges', async (t) => {
    const notRepo = await mkdtemp(path.join(tmpdir(), 'hub-git-changes-bad-'));
    t.after(() => rm(notRepo, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
    await writeFile(path.join(notRepo, 'a.txt'), 'a\n');

    await assert.rejects(() => readGitChanges(notRepo), (error) => {
      expectGitError('GIT_FAILED', 502)(error);
      return true;
    });
  });

  test('a read that runs out of time answers GIT_FAILED 502, not GIT_TIMEOUT 504 (ticket 02)', async (t) => {
    // `core.fsmonitor` makes every `git status` start a helper; a helper that
    // sleeps keeps git silent until the injected block limit fires. A read is
    // not a fetch/pull, so ticket 02 keeps it on GIT_FAILED (§8.2) instead of
    // the 504 the write actions use.
    const root = await mkdtemp(path.join(tmpdir(), 'hub-git-changes-slow-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
    const repo = path.join(root, 'repo-slow');
    await mkdir(repo);
    initRepo(repo);
    await commitBase(repo, { 'a.txt': 'a\n' });
    const helper = path.join(root, 'slow-fsmonitor.cmd');
    await writeFile(helper, '@ping -n 6 127.0.0.1 >nul\r\n');
    git(repo, ['config', '--local', 'core.fsmonitor', helper.replace(/\\/g, '/')]);

    const started = Date.now();
    await assert.rejects(() => readGitChanges(repo, { timeoutMs: 400 }), (error) => {
      expectGitError('GIT_FAILED', 502)(error);
      assert.match(error.message, /seconds|timed out|timeout|block/i);
      return true;
    });
    assert.ok(Date.now() - started < 10_000, 'the injected timeout must be honoured');
  });
});
