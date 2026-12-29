import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { GitActionError, initRepo } from '../server/gitService.js';

// `git init` only makes a repository: no commit, no `.gitignore`, no `-b`
// (TECH_SPEC §8.3, ticket 04 notes). Every fixture is a temp folder; the
// user's repos are never touched.
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-git-init-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  return root;
}

function expectGitError(code, httpStatus, pattern = null) {
  return (error) => {
    assert.ok(error instanceof GitActionError, `expected GitActionError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    if (pattern) assert.match(error.message, pattern);
    return true;
  };
}

test('initRepo makes a repository with no commit and leaves every file alone', async (t) => {
  const root = await tempRoot(t);
  const folder = path.join(root, 'lokal');
  await mkdir(folder);
  await writeFile(path.join(folder, 'index.html'), '<!doctype html><title>lokal</title>\n');
  await writeFile(path.join(folder, 'notes.txt'), 'catatan\n');

  const before = (await readdir(folder)).sort();
  assert.deepEqual(before, ['index.html', 'notes.txt']);

  await initRepo(folder);

  const after = (await readdir(folder)).sort();
  // Only `.git` was added: no .gitignore, nothing else written.
  assert.deepEqual(after, ['.git', 'index.html', 'notes.txt']);
  // The files themselves are byte-for-byte the ones that were there.
  assert.equal(await readFile(path.join(folder, 'index.html'), 'utf8'), '<!doctype html><title>lokal</title>\n');
  assert.equal(await readFile(path.join(folder, 'notes.txt'), 'utf8'), 'catatan\n');

  // No commit: the branch is unborn, so there is no HEAD to count.
  const count = git(folder, ['rev-list', '--count', 'HEAD']);
  assert.notEqual(count.status, 0);
  const head = git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  assert.notEqual(head.status, 0);

  // The files are untracked, not staged or committed.
  const status = git(folder, ['status', '--porcelain']);
  assert.equal(status.status, 0);
  assert.deepEqual(status.stdout.split('\n').sort(), ['?? index.html', '?? notes.txt']);
});

test('initRepo leaves the branch name to the user git config (no -b)', async (t) => {
  const root = await tempRoot(t);
  const folder = path.join(root, 'default-branch');
  await mkdir(folder);

  await initRepo(folder);

  // `git init` with no `-b` takes init.defaultBranch from the user's config.
  // Reading the configured value from a throwaway repo shows the same source,
  // and the new repo's HEAD must point at that same branch name.
  const probe = path.join(root, 'probe');
  await mkdir(probe);
  git(probe, ['init', '-q']);
  const expected = git(probe, ['symbolic-ref', '--short', 'HEAD']);
  assert.equal(expected.status, 0);

  const actual = git(folder, ['symbolic-ref', '--short', 'HEAD']);
  assert.equal(actual.status, 0);
  assert.equal(actual.stdout, expected.stdout);
});

test('initRepo answers GIT_FAILED when the folder is gone', async (t) => {
  const root = await tempRoot(t);

  await assert.rejects(
    () => initRepo(path.join(root, 'not-there')),
    expectGitError('GIT_FAILED', 502),
  );
});

test('initRepo answers GIT_FAILED with git\'s own message on a failure git reports', async (t) => {
  const root = await tempRoot(t);
  const folder = path.join(root, 'blocked');
  await mkdir(folder);
  // A `.git` file with junk is not a valid gitfile, so `git init` refuses with
  // a fatal message of its own. The service checks for `.git` before calling
  // here, so this path is only reachable through gitService directly.
  await writeFile(path.join(folder, '.git'), 'not a gitdir link\n');

  await assert.rejects(
    () => initRepo(folder),
    expectGitError('GIT_FAILED', 502, /invalid gitfile format|gitfile/i),
  );
});
