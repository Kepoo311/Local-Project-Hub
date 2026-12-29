import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';
import { configureGitEnvironment } from '../server/gitService.js';

// POST /api/git/fetch-all over real HTTP (TECH_SPEC §6.1, §8.3, ticket 03):
// route, guard, body parser, per-repo lock, git and the scan cache all run.
// Five Git repos, three of them healthy, one with a missing remote and one
// behind a 401 server; a Local folder and a hidden repo must stay out. All
// remotes are local folders or a loopback http server, so nothing hits the
// internet.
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

async function makeRepoWithRemote(root, name) {
  const repo = path.join(root, name);
  const remote = path.join(root, `${name}-remote.git`);
  const other = path.join(root, `${name}-other`);

  await mkdir(repo, { recursive: true });
  initRepo(repo);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  return { repo, remote, other };
}

async function makeSoloRepo(dir) {
  await mkdir(dir, { recursive: true });
  initRepo(dir);
  await writeFile(path.join(dir, 'a.txt'), 'a\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'one']);
  return dir;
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

function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// One throwaway hub per describe block: the fixtures, the data directory, the
// 401 remote server and the Express server share a lifetime so no test depends
// on another one's cache or repository state.
async function createHub() {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-fetch-all-'));
  const dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');

  await mkdir(dataDir, { recursive: true });
  await mkdir(gitRoot, { recursive: true });
  await mkdir(localRoot, { recursive: true });

  // Any request gets a basic-auth challenge, which git with prompts disabled
  // reports as an authentication failure.
  const authServer = await listen((req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"', 'Content-Type': 'text/plain' });
    res.end('unauthorized\n');
  });
  const authPort = authServer.address().port;

  const behind = await makeRepoWithRemote(gitRoot, 'repo-behind');
  const okOne = await makeRepoWithRemote(gitRoot, 'repo-ok-1');
  const okTwo = await makeRepoWithRemote(gitRoot, 'repo-ok-2');

  // The remote points at a path that does not exist: `git fetch` fails GIT_FAILED.
  const missing = path.join(gitRoot, 'repo-missing-remote');
  await makeSoloRepo(missing);
  git(missing, ['remote', 'add', 'origin', path.join(root, 'no-such-remote.git')]);

  // The remote answers HTTP 401: `git fetch` fails GIT_AUTH_FAILED.
  const auth = path.join(gitRoot, 'repo-auth');
  await makeSoloRepo(auth);
  git(auth, ['remote', 'add', 'origin', `http://127.0.0.1:${authPort}/repo.git`]);

  const hidden = await makeRepoWithRemote(gitRoot, 'repo-hidden');

  const localPath = path.join(localRoot, 'tugas-satu');
  await mkdir(localPath, { recursive: true });
  await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>x</title>');

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  // A hidden Git repo is in the metadata file before the first scan, so it is
  // not in GET /api/projects and must not be in fetch-all either.
  const meta = { manualLocalProjects: [], hiddenPaths: [hidden.repo], items: {} };
  await writeFile(path.join(dataDir, 'projects-meta.json'), `${JSON.stringify(meta, null, 2)}\n`);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  const server = await startServer({ port: 0, store });
  const port = server.address().port;

  const hub = {
    root,
    gitRoot,
    localRoot,
    fixture: { behind, okOne, okTwo, missing, auth, hidden, localPath },
    port,
    origin: `http://127.0.0.1:${port}`,
    async postJson(pathname, body, { headers = {} } = {}) {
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
    },
    async listProjects() {
      const res = await fetch(`${hub.origin}/api/projects`);
      assert.equal(res.status, 200);
      return res.json();
    },
    async close() {
      await new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      });
      await new Promise((resolve) => {
        authServer.closeAllConnections?.();
        authServer.close(resolve);
      });
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };

  return hub;
}

function assertErrorEnvelope(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.body.error?.code, code);
  assert.equal(typeof response.body.error?.message, 'string');
  assert.ok(response.body.error.message.length > 0);
}

describe('POST /api/git/fetch-all over HTTP', () => {
  let hub;

  before(async () => {
    hub = await createHub();
  });

  after(async () => {
    await hub.close();
  });

  test('five Git repos answer 3 ok and 2 failed in GET /api/projects order, Local and hidden left out', async () => {
    const before = await hub.listProjects();
    const gitProjects = before.projects.filter((project) => project.type === 'git');
    assert.equal(gitProjects.length, 5);
    assert.equal(before.projects.some((project) => project.type === 'local'), true);
    assert.equal(gitProjects.some((project) => project.path === hub.fixture.hidden.repo), false);

    const res = await hub.postJson('/api/git/fetch-all', {});

    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.results.map((item) => item.path),
      gitProjects.map((project) => project.path),
      'results must follow the GET /api/projects order',
    );
    assert.equal(res.body.results.length, 5);

    const okItems = res.body.results.filter((item) => item.ok === true);
    const failedItems = res.body.results.filter((item) => item.ok === false);
    assert.equal(okItems.length, 3);
    assert.equal(failedItems.length, 2);
    for (const item of okItems) {
      assert.deepEqual(Object.keys(item).sort(), ['ok', 'path'], 'an ok item carries only { path, ok }');
    }

    const byPath = new Map(failedItems.map((item) => [item.path, item.error]));
    assert.equal(byPath.get(hub.fixture.missing)?.code, 'GIT_FAILED');
    assert.equal(typeof byPath.get(hub.fixture.missing)?.message, 'string');
    assert.ok(byPath.get(hub.fixture.missing).message.length > 0);
    assert.equal(byPath.get(hub.fixture.auth)?.code, 'GIT_AUTH_FAILED');
    assert.equal(typeof byPath.get(hub.fixture.auth)?.message, 'string');
    assert.ok(byPath.get(hub.fixture.auth).message.length > 0);
    assert.equal(res.body.results.some((item) => item.path === hub.fixture.localPath), false);
    assert.equal(res.body.results.some((item) => item.path === hub.fixture.hidden.repo), false);

    const after = await hub.listProjects();
    assert.equal(after.scannedAt, before.scannedAt, 'fetch-all must not drop the scan cache');
    assert.deepEqual(
      after.projects.find((project) => project.path === hub.fixture.auth).git,
      before.projects.find((project) => project.path === hub.fixture.auth).git,
      'a failed repo keeps its old git facts',
    );
  });

  test('a request without the JSON content type answers 400 VALIDATION_ERROR', async () => {
    const res = await rawRequest(hub.port, {
      method: 'POST',
      path: '/api/git/fetch-all',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });
    const body = JSON.parse(res.body);

    assertErrorEnvelope({ status: res.status, body }, 400, 'VALIDATION_ERROR');
  });

  test('a non-object JSON body answers 400 VALIDATION_ERROR', async () => {
    for (const body of [[], 'x', 42]) {
      const res = await hub.postJson('/api/git/fetch-all', body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN', async () => {
    const res = await hub.postJson('/api/git/fetch-all', {}, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('GET on the route stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(hub.port, { path: '/api/git/fetch-all' });

    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error?.code, 'NOT_FOUND');
  });
});

describe('POST /api/git/fetch-all cache rules and the no-remote repo', () => {
  let hub;

  before(async () => {
    hub = await createHub();
  });

  after(async () => {
    await hub.close();
  });

  test('successful rows are swapped, failed rows keep their old facts, scannedAt does not change', async () => {
    const before = await hub.listProjects();
    assert.equal(before.projects.find((project) => project.path === hub.fixture.behind.repo).git.behind, 0);
    const authBefore = before.projects.find((project) => project.path === hub.fixture.auth);
    const missingBefore = before.projects.find((project) => project.path === hub.fixture.missing);
    const localBefore = before.projects.find((project) => project.path === hub.fixture.localPath);

    // A commit pushed after the scan is only visible after a fetch; only the
    // successful row may pick it up.
    await pushRemoteCommit({
      remote: hub.fixture.behind.remote,
      other: path.join(hub.root, 'other-behind'),
      files: { 'remote.txt': 'new\n' },
      message: 'remote work',
    });

    const res = await hub.postJson('/api/git/fetch-all', {});
    assert.equal(res.status, 200);

    const after = await hub.listProjects();
    assert.equal(after.scannedAt, before.scannedAt, 'fetch-all must not drop the scan cache');
    assert.equal(after.projects.find((project) => project.path === hub.fixture.behind.repo).git.behind, 1);
    assert.deepEqual(
      after.projects.find((project) => project.path === hub.fixture.auth).git,
      authBefore.git,
      'a failed repo keeps its old git facts',
    );
    assert.deepEqual(after.projects.find((project) => project.path === hub.fixture.missing).git, missingBefore.git);
    assert.deepEqual(after.projects.find((project) => project.path === hub.fixture.localPath), localBefore);

    // A second run keeps the failed rows untouched as well and answers the
    // same 3 ok / 2 failed split.
    const again = await hub.postJson('/api/git/fetch-all', {});
    assert.equal(again.status, 200);
    assert.equal(again.body.results.filter((item) => item.ok).length, 3);
    assert.equal(again.body.results.filter((item) => item.ok === false).length, 2);
    const afterAgain = await hub.listProjects();
    assert.equal(afterAgain.scannedAt, before.scannedAt);
    assert.equal(afterAgain.projects.find((project) => project.path === hub.fixture.behind.repo).git.behind, 1);
  });

  test('a repo without a remote answers VALIDATION_ERROR for its own item and the others still fetch', async () => {
    const solo = await makeSoloRepo(path.join(hub.gitRoot, 'repo-solo'));
    const refreshed = await fetch(`${hub.origin}/api/projects?refresh=true`);
    assert.equal(refreshed.status, 200);

    const res = await hub.postJson('/api/git/fetch-all', {});

    assert.equal(res.status, 200);
    const item = res.body.results.find((entry) => entry.path === solo);
    assert.equal(item?.ok, false);
    assert.equal(item?.error?.code, 'VALIDATION_ERROR');
    assert.match(item.error.message, /remote/i);
    const others = res.body.results.filter((entry) => entry.path !== solo);
    assert.equal(others.length, 5);
    assert.equal(others.filter((entry) => entry.ok).length, 3);
    assert.equal(others.filter((entry) => entry.ok === false).length, 2);
  });
});
