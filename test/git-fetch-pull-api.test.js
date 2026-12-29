import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';
import { configureGitEnvironment } from '../server/gitService.js';

// POST /api/git/fetch and POST /api/git/pull over real HTTP (TECH_SPEC §8.3,
// ticket 01): the route, the guard, the body parser, the git service and the
// scan cache all run. Every fixture is a temp directory pinned by HUB_DATA_DIR,
// and remotes are local bare repos, so no test needs internet.
configureGitEnvironment();

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout.trim();
}

function initRepo(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', '--local', 'user.name', 'Http Test']);
  git(dir, ['config', '--local', 'user.email', 'http@example.invalid']);
  git(dir, ['config', '--local', 'core.autocrlf', 'false']);
  // The machine's global credential helper would prompt on a 401; clearing it
  // per repo keeps the fixture isolated and lets git fail with prompts off.
  git(dir, ['config', '--local', 'credential.helper', '']);
}

function rawRequest(port, { method = 'GET', path: requestPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function makeRepoWithRemote(root, name, { files = { 'a.txt': 'one\n' } } = {}) {
  const repo = path.join(root, name);
  const remote = path.join(root, `${name}-remote.git`);
  const other = path.join(root, `${name}-other`);

  await mkdir(repo, { recursive: true });
  initRepo(repo);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  for (const [file, content] of Object.entries(files)) {
    await writeFile(path.join(repo, file), content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  return { repo, remote, other };
}

async function pushRemoteCommit({ remote, other, files, message }) {
  git(path.dirname(other), ['clone', '-q', remote, other]);
  git(other, ['config', '--local', 'user.name', 'Http Test']);
  git(other, ['config', '--local', 'user.email', 'http@example.invalid']);
  for (const [file, content] of Object.entries(files)) {
    await writeFile(path.join(other, file), content);
  }
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', message]);
  git(other, ['push', '-q', 'origin', 'main']);
}

let root;
let dataDir;
let server;
let port;
let origin;
let fixture;

async function postJson(pathname, body, { headers = {} } = {}) {
  const payload = JSON.stringify(body);
  const res = await rawRequest(port, {
    method: 'POST',
    path: pathname,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(payload)),
      ...headers,
    },
    body: payload,
  });
  return { status: res.status, headers: res.headers, body: JSON.parse(res.body) };
}

function assertErrorEnvelope(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.body.error?.code, code);
  assert.equal(typeof response.body.error?.message, 'string');
  assert.ok(response.body.error.message.length > 0);
}

async function listProjects() {
  const res = await fetch(`${origin}/api/projects`);
  assert.equal(res.status, 200);
  return res.json();
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-git-api-'));
  dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');

  await mkdir(dataDir, { recursive: true });
  await mkdir(gitRoot, { recursive: true });
  await mkdir(localRoot, { recursive: true });

  // One repo that can fast-forward, one with no remote, one local folder.
  const ahead = await makeRepoWithRemote(gitRoot, 'repo-pull');
  const noRemote = path.join(gitRoot, 'repo-solo');
  await mkdir(noRemote);
  initRepo(noRemote);
  await writeFile(path.join(noRemote, 'a.txt'), 'a\n');
  git(noRemote, ['add', '-A']);
  git(noRemote, ['commit', '-q', '-m', 'one']);

  const localPath = path.join(localRoot, 'tugas-satu');
  await mkdir(localPath, { recursive: true });
  await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>x</title>');

  fixture = { gitRoot, localRoot, pull: ahead, noRemote, localPath };

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('POST /api/git/fetch', () => {
  test('fetches, answers { project } and swaps the one row in the cache without a rescan', async () => {
    const before = await listProjects();
    // A new remote commit is only visible after a fetch (TECH_SPEC §6.2).
    await pushRemoteCommit({
      remote: fixture.pull.remote,
      other: path.join(root, 'other-fetch-1'),
      files: { 'remote-fetch.txt': 'x\n' },
      message: 'remote fetch work',
    });

    const res = await postJson('/api/git/fetch', { path: fixture.pull.repo });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.pull.repo);
    assert.equal(res.body.project.git.behind, 1);
    assert.equal(res.body.project.git.ahead, 0);

    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt, 'the cache must not be dropped');
    // The other rows are the very same facts.
    const otherBefore = before.projects.find((p) => p.path === fixture.noRemote);
    const otherAfter = after.projects.find((p) => p.path === fixture.noRemote);
    assert.deepEqual(otherAfter.git, otherBefore.git);
    assert.equal(after.projects.find((p) => p.path === fixture.pull.repo).git.behind, 1);
  });

  test('a path in another letter case is accepted and answers the stored spelling', async () => {
    const res = await postJson('/api/git/fetch', { path: `${fixture.pull.repo.toUpperCase()}\\` });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.pull.repo);
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await postJson('/api/git/fetch', { path: path.join(root, 'nope') });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
  });

  test('a Local project answers 400 VALIDATION_ERROR', async () => {
    const res = await postJson('/api/git/fetch', { path: fixture.localPath });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a repo without a remote answers 400 VALIDATION_ERROR naming the reason', async () => {
    const res = await postJson('/api/git/fetch', { path: fixture.noRemote });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    assert.match(res.body.error.message, /remote/i);
  });

  test('a missing or non-string path answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{}, { path: '' }, { path: '   ' }, { path: 42 }, []]) {
      const res = await postJson('/api/git/fetch', body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('a request without the JSON content type answers 400 VALIDATION_ERROR', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/git/fetch',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });
    const body = JSON.parse(res.body);

    assertErrorEnvelope({ status: res.status, body }, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN', async () => {
    const res = await postJson('/api/git/fetch', { path: fixture.pull.repo }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('GET on the route stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/git/fetch' });

    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error?.code, 'NOT_FOUND');
  });
});

describe('POST /api/git/pull', () => {
  test('pulls a fast-forward, answers { project, filesChanged }, and counts changed files', async () => {
    const before = await listProjects();
    await pushRemoteCommit({
      remote: fixture.pull.remote,
      other: path.join(root, 'other-pull-1'),
      files: { 'a.txt': 'two\n', 'remote-pull.txt': 'y\n' },
      message: 'remote pull work',
    });
    // Fetch first so the cached row knows it is behind; the pull is the same.
    await postJson('/api/git/fetch', { path: fixture.pull.repo });

    const res = await postJson('/api/git/pull', { path: fixture.pull.repo });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.pull.repo);
    assert.equal(res.body.project.git.behind, 0);
    assert.equal(res.body.project.git.ahead, 0);
    assert.equal(res.body.project.git.lastCommit.message, 'remote pull work');
    // a.txt (changed), remote-fetch.txt (pushed by the fetch test above) and
    // remote-pull.txt are the files between the old and new HEAD.
    assert.equal(res.body.filesChanged, 3);
    assert.equal(await readFile(path.join(fixture.pull.repo, 'a.txt'), 'utf8'), 'two\n');
    assert.equal(await readFile(path.join(fixture.pull.repo, 'remote-pull.txt'), 'utf8'), 'y\n');
    assert.equal(await readFile(path.join(fixture.pull.repo, 'remote-fetch.txt'), 'utf8'), 'x\n');

    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt, 'the cache must not be dropped');
  });

  test('a pull with nothing new answers filesChanged 0', async () => {
    const res = await postJson('/api/git/pull', { path: fixture.pull.repo });

    assert.equal(res.status, 200);
    assert.equal(res.body.filesChanged, 0);
  });

  test('a Local project answers 400 VALIDATION_ERROR', async () => {
    const res = await postJson('/api/git/pull', { path: fixture.localPath });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a repo without a remote answers 400 VALIDATION_ERROR naming the reason', async () => {
    const res = await postJson('/api/git/pull', { path: fixture.noRemote });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    assert.match(res.body.error.message, /remote/i);
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await postJson('/api/git/pull', { path: path.join(root, 'nope') });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
  });

  test('a missing path answers 400 VALIDATION_ERROR', async () => {
    const res = await postJson('/api/git/pull', {});

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything runs', async () => {
    const res = await postJson('/api/git/pull', { path: fixture.pull.repo }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });
});

describe('ticket 01 failure codes over HTTP', () => {
  let own;
  let ownData;
  let ownServer;
  let ownPort;
  let repo;
  let remote;
  let localPath;

  before(async () => {
    own = await mkdtemp(path.join(tmpdir(), 'hub-git-api-codes-'));
    ownData = path.join(own, 'data');
    const gitRoot = path.join(own, 'git');
    const localRoot = path.join(own, 'local');
    await mkdir(ownData, { recursive: true });
    await mkdir(gitRoot, { recursive: true });
    await mkdir(localRoot, { recursive: true });

    ({ repo, remote } = await makeRepoWithRemote(gitRoot, 'repo-codes'));
    localPath = path.join(localRoot, 'lokal');
    await mkdir(localPath, { recursive: true });
    await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>l</title>');

    const config = { port: 4173, gitRoots: [gitRoot], localRoots: [localRoot], maxDepth: 2, ignoredFolders: [], editors: [] };
    await writeFile(path.join(ownData, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

    const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: ownData } });
    ownServer = await startServer({ port: 0, store });
    ownPort = ownServer.address().port;
  });

  after(async () => {
    await new Promise((resolve) => {
      ownServer.closeAllConnections?.();
      ownServer.close(resolve);
    });
    await rm(own, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  async function send(pathname, body) {
    const payload = JSON.stringify(body);
    const res = await rawRequest(ownPort, {
      method: 'POST',
      path: pathname,
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
    });
    return { status: res.status, body: JSON.parse(res.body) };
  }

  test('a diverged pull answers 409 NOT_FAST_FORWARD without changing files', async () => {
    await writeFile(path.join(repo, 'local.txt'), 'local\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'local work']);
    await pushRemoteCommit({ remote, other: path.join(own, 'other-diverge'), files: { 'remote.txt': 'r\n' }, message: 'remote work' });
    git(repo, ['fetch', '-q', 'origin']);
    await fetch(`http://127.0.0.1:${ownPort}/api/projects?refresh=true`);

    const headBefore = git(repo, ['rev-parse', 'HEAD']);
    const statusBefore = git(repo, ['status', '--porcelain']);

    const res = await send('/api/git/pull', { path: repo });

    assertErrorEnvelope(res, 409, 'NOT_FAST_FORWARD');
    assert.match(res.body.error.message, /merge|rebase/i);
    assert.match(res.body.error.message, /outside/i);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.equal(git(repo, ['status', '--porcelain']), statusBefore);
    await assert.rejects(() => readFile(path.join(repo, 'remote.txt'), 'utf8'));
  });

  test('a pull whose local changes would be overwritten answers 502 GIT_FAILED and leaves the file alone', async () => {
    const dirtyRoot = path.join(own, 'git');
    const dirty = path.join(dirtyRoot, 'repo-dirty');
    const bare = path.join(own, 'repo-dirty-remote.git');

    await mkdir(dirty, { recursive: true });
    initRepo(dirty);
    await writeFile(path.join(dirty, 'a.txt'), 'one\n');
    git(dirty, ['add', '-A']);
    git(dirty, ['commit', '-q', '-m', 'base']);
    git(own, ['init', '-q', '--bare', '-b', 'main', bare]);
    git(dirty, ['remote', 'add', 'origin', bare]);
    git(dirty, ['push', '-q', '-u', 'origin', 'main']);
    await pushRemoteCommit({ remote: bare, other: path.join(own, 'other-dirty'), files: { 'a.txt': 'remote change\n' }, message: 'remote edit' });
    await writeFile(path.join(dirty, 'a.txt'), 'local change\n');
    // The route only accepts a known project, so the scan has to see this row.
    await fetch(`http://127.0.0.1:${ownPort}/api/projects?refresh=true`);

    const res = await send('/api/git/pull', { path: dirty });

    assertErrorEnvelope(res, 502, 'GIT_FAILED');
    assert.match(res.body.error.message, /commit your changes|stash|overwritten/i);
    assert.equal(await readFile(path.join(dirty, 'a.txt'), 'utf8'), 'local change\n');
  });

  test('a repo without a remote answers 400 VALIDATION_ERROR naming the reason', async () => {
    const solo = path.join(own, 'git', 'repo-solo');
    await mkdir(solo, { recursive: true });
    initRepo(solo);
    await writeFile(path.join(solo, 'a.txt'), 'a\n');
    git(solo, ['add', '-A']);
    git(solo, ['commit', '-q', '-m', 'one']);
    await fetch(`http://127.0.0.1:${ownPort}/api/projects?refresh=true`);

    const res = await send('/api/git/fetch', { path: solo });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    assert.match(res.body.error.message, /remote/i);
  });

  test('a Local project answers 400 VALIDATION_ERROR', async () => {
    const res = await send('/api/git/pull', { path: localPath });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a stale cached ahead/behind does not block a pull that can fast-forward', async () => {
    const { repo: stale, remote: staleRemote, other: staleOther } = await makeRepoWithRemote(path.join(own, 'git'), 'repo-stale');
    await writeFile(path.join(stale, 'local.txt'), 'local\n');
    git(stale, ['add', '-A']);
    git(stale, ['commit', '-q', '-m', 'local work']);

    git(path.dirname(staleOther), ['clone', '-q', staleRemote, staleOther]);
    git(staleOther, ['config', '--local', 'user.name', 'Http Test']);
    git(staleOther, ['config', '--local', 'user.email', 'http@example.invalid']);
    await writeFile(path.join(staleOther, 'remote.txt'), 'remote\n');
    git(staleOther, ['add', '-A']);
    git(staleOther, ['commit', '-q', '-m', 'remote work']);
    git(staleOther, ['push', '-q', 'origin', 'main']);

    // A fetch makes the cached row ahead 1 / behind 1: the old pre-check would
    // refuse the pull before git ever runs.
    git(stale, ['fetch', '-q', 'origin']);
    const warm = await fetch(`http://127.0.0.1:${ownPort}/api/projects?refresh=true`).then((res) => res.json());
    const cachedRow = warm.projects.find((project) => project.path === stale);
    assert.equal(cachedRow?.git.ahead, 1);
    assert.equal(cachedRow?.git.behind, 1);

    // Outside the app the two lines were merged and pushed, so the remote now
    // descends from the local commit and `pull --ff-only` is legitimate.
    git(staleOther, ['fetch', '-q', stale, 'main']);
    git(staleOther, ['merge', '-q', '--no-edit', 'FETCH_HEAD']);
    git(staleOther, ['push', '-q', 'origin', 'main']);

    const res = await send('/api/git/pull', { path: stale });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.project.git.ahead, 0);
    assert.equal(res.body.project.git.behind, 0);
    assert.equal(res.body.filesChanged, 1);
    assert.equal(await readFile(path.join(stale, 'remote.txt'), 'utf8'), 'remote\n');
    assert.equal(await readFile(path.join(stale, 'local.txt'), 'utf8'), 'local\n');
  });
});
