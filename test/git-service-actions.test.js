import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { GitActionError, fetchRepo, pullRepo, readGitFacts } from '../server/gitService.js';

// fetchRepo and pullRepo against real git and local bare remotes, so no test
// needs internet (TECH_SPEC §10.2). Every fixture is a temp directory; the
// user's repos are never touched.
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout.trim();
}

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-git-actions-'));
  // On Windows a timed-out git leaves its git-remote-http helper alive for a
  // moment; the retries let the cleanup wait that out instead of failing with
  // EBUSY on the directory it still holds.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  return root;
}

function initRepo(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', '--local', 'user.name', 'Git Test']);
  git(dir, ['config', '--local', 'user.email', 'git@example.invalid']);
  git(dir, ['config', '--local', 'core.autocrlf', 'false']);
  // The machine's global credential helper (helper-selector / GCM) would
  // prompt on a 401; clearing it per repo keeps the fixture isolated from the
  // user's git config and lets git fail with prompts disabled.
  git(dir, ['config', '--local', 'credential.helper', '']);
}

function configIdentity(dir) {
  git(dir, ['config', '--local', 'user.name', 'Git Test']);
  git(dir, ['config', '--local', 'user.email', 'git@example.invalid']);
}

async function makeRepoWithRemote(root, name) {
  const repo = path.join(root, name);
  const remote = path.join(root, `${name}-remote.git`);
  const other = path.join(root, `${name}-other`);

  await mkdir(repo);
  initRepo(repo);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  return { repo, remote, other };
}

// Pushes a commit to the remote from a throwaway clone, so the fixture repo is
// behind without any reset that would discard work (AGENTS.md).
async function pushRemoteCommit({ remote, other, files, message }) {
  git(path.dirname(other), ['clone', '-q', remote, other]);
  configIdentity(other);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(other, name), content);
  }
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', message]);
  git(other, ['push', '-q', 'origin', 'main']);
}

function expectGitError(code, httpStatus) {
  return (error) => {
    assert.ok(error instanceof GitActionError, `expected GitActionError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  };
}

test('fetchRepo refreshes behind from the remote without moving the local branch', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'fetch-repo');
  await pushRemoteCommit({ remote, other, files: { 'remote.txt': 'x\n' }, message: 'remote work' });

  // Ahead/behind count against the last fetch (TECH_SPEC §6.2), so before the
  // fetch the row still says in sync even though the remote moved on.
  const before = await readGitFacts(repo);
  assert.equal(before.behind, 0);

  await fetchRepo(repo);

  const after = await readGitFacts(repo);
  assert.equal(after.behind, 1, 'fetch must make the new remote commit visible as behind');
  assert.equal(after.ahead, 0);
  // Fetch only updates remote-tracking refs; the working tree is untouched.
  assert.equal(after.lastCommit.hash, before.lastCommit.hash);
  await assert.rejects(() => readFile(path.join(repo, 'remote.txt'), 'utf8'));
});

test('fetchRepo on a repo in sync with its remote keeps behind 0', async (t) => {
  const root = await tempRoot(t);
  const { repo } = await makeRepoWithRemote(root, 'fetch-synced');

  await fetchRepo(repo);

  const facts = await readGitFacts(repo);
  assert.equal(facts.behind, 0);
  assert.equal(facts.ahead, 0);
});

test('fetchRepo clears a stale ahead count once the remote has the same commit', async (t) => {
  // The local commit reaches the remote through another clone, so the tracking
  // ref is stale and `git status` still says ahead 1; fetch refreshes it to 0.
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'fetch-ahead');
  await writeFile(path.join(repo, 'local.txt'), 'local\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'local work']);

  const stale = await readGitFacts(repo);
  assert.equal(stale.ahead, 1);

  git(path.dirname(other), ['clone', '-q', remote, other]);
  configIdentity(other);
  git(other, ['pull', '-q', repo, 'main']);
  git(other, ['push', '-q', 'origin', 'main']);

  await fetchRepo(repo);

  const after = await readGitFacts(repo);
  assert.equal(after.ahead, 0);
  assert.equal(after.behind, 0);
});

test('fetchRepo runs only git fetch (no pull, no file changes)', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'fetch-only');
  await pushRemoteCommit({ remote, other, files: { 'remote.txt': 'x\n' }, message: 'remote work' });

  await fetchRepo(repo);

  await assert.rejects(() => readFile(path.join(repo, 'remote.txt'), 'utf8'));
});

test('pullRepo fast-forwards to the remote commit and counts the changed files', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'pull-ff');
  await pushRemoteCommit({
    remote,
    other,
    files: { 'a.txt': 'two\n', 'new.txt': 'new\n' },
    message: 'remote work',
  });

  const result = await pullRepo(repo);

  assert.deepEqual(result, { filesChanged: 2 });
  const facts = await readGitFacts(repo);
  assert.equal(facts.behind, 0);
  assert.equal(facts.ahead, 0);
  assert.equal(facts.lastCommit.message, 'remote work');
  assert.equal(await readFile(path.join(repo, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(await readFile(path.join(repo, 'new.txt'), 'utf8'), 'new\n');
});

test('pullRepo never creates a merge commit: it uses --ff-only', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'pull-ff-only');
  await pushRemoteCommit({ remote, other, files: { 'b.txt': 'b\n' }, message: 'remote work' });

  await pullRepo(repo);

  const parents = git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').slice(1);
  assert.equal(parents.length, 1, 'a fast-forwarded commit must keep one parent');
});

test('pullRepo answers NOT_FAST_FORWARD on a diverged branch without touching files', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'pull-diverged');
  await writeFile(path.join(repo, 'local.txt'), 'local\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'local work']);
  await pushRemoteCommit({ remote, other, files: { 'remote.txt': 'remote\n' }, message: 'remote work' });
  git(repo, ['fetch', '-q', 'origin']);

  const headBefore = git(repo, ['rev-parse', 'HEAD']);
  const statusBefore = git(repo, ['status', '--porcelain']);

  await assert.rejects(() => pullRepo(repo), (error) => {
    expectGitError('NOT_FAST_FORWARD', 409)(error);
    assert.match(error.message, /main/);
    assert.match(error.message, /merge/i);
    assert.match(error.message, /rebase/i);
    assert.match(error.message, /outside/i);
    return true;
  });

  assert.equal(git(repo, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(git(repo, ['status', '--porcelain']), statusBefore);
  await assert.rejects(() => readFile(path.join(repo, 'remote.txt'), 'utf8'));
});

test('pullRepo answers GIT_FAILED when a local change would be overwritten, and leaves it alone', async (t) => {
  const root = await tempRoot(t);
  const { repo, remote, other } = await makeRepoWithRemote(root, 'pull-dirty');
  await pushRemoteCommit({ remote, other, files: { 'a.txt': 'remote change\n' }, message: 'remote edit' });
  await writeFile(path.join(repo, 'a.txt'), 'local change\n');

  await assert.rejects(() => pullRepo(repo), (error) => {
    expectGitError('GIT_FAILED', 502)(error);
    assert.match(error.message, /commit your changes|stash|overwritten/i);
    return true;
  });

  assert.equal(await readFile(path.join(repo, 'a.txt'), 'utf8'), 'local change\n');
  assert.equal(git(repo, ['status', '--porcelain']), 'M a.txt');
});

test('fetchRepo answers GIT_FAILED with the git message when the remote is gone', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'no-remote-target');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  git(repo, ['remote', 'add', 'origin', path.join(root, 'does-not-exist.git')]);

  await assert.rejects(() => fetchRepo(repo), (error) => {
    expectGitError('GIT_FAILED', 502)(error);
    assert.match(error.message, /does not appear to be a git repository/i);
    return true;
  });
});

test('fetchRepo answers GIT_AUTH_FAILED when git needs credentials and prompting is off', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'auth-repo');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);

  const server = http.createServer((req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="hub-test"' });
    res.end('denied');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;
  git(repo, ['remote', 'add', 'origin', `http://127.0.0.1:${port}/repo.git`]);

  await assert.rejects(() => fetchRepo(repo, { timeoutMs: 5000 }), (error) => {
    expectGitError('GIT_AUTH_FAILED', 502)(error);
    assert.match(error.message, /authentication|username|credentials|password/i);
    return true;
  });
});

test('pullRepo answers GIT_AUTH_FAILED for the same 401 remote', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'auth-pull');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);

  const server = http.createServer((req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="hub-test"' });
    res.end('denied');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;
  // A branch tracking a remote branch that does not exist locally, so the only
  // thing that can fail is the HTTP exchange.
  git(repo, ['remote', 'add', 'origin', `http://127.0.0.1:${port}/repo.git`]);
  git(repo, ['config', 'branch.main.remote', 'origin']);
  git(repo, ['config', 'branch.main.merge', 'refs/heads/main']);

  await assert.rejects(() => pullRepo(repo, { timeoutMs: 5000 }), (error) => {
    expectGitError('GIT_AUTH_FAILED', 502)(error);
    return true;
  });
});

test('fetchRepo answers GIT_TIMEOUT after the injected limit with no output', async (t) => {
  // Accepts the connection and never answers, so git prints nothing and the
  // no-output budget is what ends it. Set up before the fixture root so the
  // socket cleanup hook runs before the directory is removed (after hooks run
  // in registration order).
  const sockets = new Set();
  const server = http.createServer(() => {});
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    // Destroying the socket is what lets git's leftover remote helper notice
    // the connection is gone and exit, so the temp folder can be removed.
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;

  const root = await tempRoot(t);
  const repo = path.join(root, 'hang-repo');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  git(repo, ['remote', 'add', 'origin', `http://127.0.0.1:${port}/repo.git`]);

  const started = Date.now();
  await assert.rejects(() => fetchRepo(repo, { timeoutMs: 700 }), (error) => {
    expectGitError('GIT_TIMEOUT', 504)(error);
    assert.match(error.message, /seconds|timed out/i);
    return true;
  });
  // The injected limit is honoured: no waiting for the 60 second default.
  assert.ok(Date.now() - started < 10_000, 'the timeout must use the injected limit');
});

test('pullRepo with nothing to pull answers filesChanged 0', async (t) => {
  const root = await tempRoot(t);
  const { repo } = await makeRepoWithRemote(root, 'pull-clean');

  const result = await pullRepo(repo);

  assert.deepEqual(result, { filesChanged: 0 });
});
