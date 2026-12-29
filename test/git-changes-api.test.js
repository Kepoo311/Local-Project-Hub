import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';
import { createGitChangesService, readGitChanges } from '../server/gitChanges.js';
import { configureGitEnvironment } from '../server/gitService.js';

// GET /api/git/changes over real HTTP (TECH_SPEC §8.3, ticket 02): the route,
// the guard, the git service and the scan cache all run. Every fixture is a
// temp directory pinned by HUB_DATA_DIR, so the user's config.json and repos
// are never touched.
configureGitEnvironment();

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${repo}: ${result.stderr}`);
  return result.stdout.trim();
}

function initRepo(repo) {
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', '--local', 'user.name', 'Http Test']);
  git(repo, ['config', '--local', 'user.email', 'http@example.invalid']);
  git(repo, ['config', '--local', 'core.autocrlf', 'false']);
  git(repo, ['config', '--local', 'credential.helper', '']);
}

async function sendChanges(query, { headers = {} } = {}) {
  const res = await rawRequest(port, { path: `/api/git/changes${query}`, headers });
  return { status: res.status, headers: res.headers, body: JSON.parse(res.body) };
}

function changesUrl(repoPath) {
  return `?path=${encodeURIComponent(repoPath)}`;
}

let root;
let dataDir;
let server;
let port;
let repoChanged;
let repoUnborn;
let localPath;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-git-changes-api-'));
  dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');

  await mkdir(dataDir, { recursive: true });
  await mkdir(gitRoot, { recursive: true });
  await mkdir(localRoot, { recursive: true });

  // The ticket's own fixture: one modified, one staged add, one untracked.
  repoChanged = path.join(gitRoot, 'repo-berubah');
  await mkdir(repoChanged);
  initRepo(repoChanged);
  await writeFile(path.join(repoChanged, 'app.js'), 'line1\nline2\n');
  await mkdir(path.join(repoChanged, 'dir'));
  await writeFile(path.join(repoChanged, 'dir', 'base.txt'), 'base\n');
  git(repoChanged, ['add', '-A']);
  git(repoChanged, ['commit', '-q', '-m', 'base']);
  await writeFile(path.join(repoChanged, 'app.js'), 'line1\nchanged\n');
  await writeFile(path.join(repoChanged, 'staged.txt'), 's1\n');
  git(repoChanged, ['add', 'staged.txt']);
  await writeFile(path.join(repoChanged, 'untracked.txt'), 'u\n');

  // A repo with no commits yet.
  repoUnborn = path.join(gitRoot, 'repo-unborn');
  await mkdir(repoUnborn);
  initRepo(repoUnborn);
  await writeFile(path.join(repoUnborn, 'README.md'), 'hi\n');

  localPath = path.join(localRoot, 'tugas-satu');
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

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
});

function rawRequest(targetPort, { path: requestPath = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: targetPort, path: requestPath, method: 'GET', headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('GET /api/git/changes', () => {
  test('answers { files } with M, A and untracked for the repo-berubah fixture', async () => {
    const res = await sendChanges(changesUrl(repoChanged));

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      files: [
        { path: 'app.js', code: 'M', additions: 1, deletions: 1 },
        { path: 'staged.txt', code: 'A', additions: 1, deletions: 0 },
        { path: 'untracked.txt', code: '??', additions: null, deletions: null },
      ],
    });
  });

  test('a repo without commits answers its untracked files with null numbers', async () => {
    const res = await sendChanges(changesUrl(repoUnborn));

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      files: [{ path: 'README.md', code: '??', additions: null, deletions: null }],
    });
  });

  test('a path in another letter case is accepted and answers the stored spelling', async () => {
    const res = await sendChanges(changesUrl(`${repoChanged.toUpperCase()}\\`));

    assert.equal(res.status, 200);
    assert.equal(res.body.files.length, 3);
  });

  test('a missing or empty path answers 400 VALIDATION_ERROR', async () => {
    for (const query of ['', '?path=', '?path=%20%20']) {
      const res = await sendChanges(query);

      assert.equal(res.status, 400, query);
      assert.equal(res.body.error?.code, 'VALIDATION_ERROR');
      assert.equal(typeof res.body.error?.message, 'string');
      assert.ok(res.body.error.message.length > 0);
    }
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await sendChanges(changesUrl(path.join(root, 'nope')));

    assert.equal(res.status, 404);
    assert.equal(res.body.error?.code, 'PROJECT_NOT_FOUND');
  });

  test('a Local project answers 400 VALIDATION_ERROR', async () => {
    const res = await sendChanges(changesUrl(localPath));

    assert.equal(res.status, 400);
    assert.equal(res.body.error?.code, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything runs', async () => {
    const res = await sendChanges(changesUrl(repoChanged), { headers: { Origin: 'http://evil.test' } });

    assert.equal(res.status, 403);
    assert.equal(res.body.error?.code, 'FORBIDDEN_ORIGIN');
  });

  test('an unknown path under /api/git stays a JSON 404', async () => {
    const res = await rawRequest(port, { path: '/api/git/changes/extra' });
    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error?.code, 'NOT_FOUND');
  });
});

describe('GET /api/git/changes when the repo cannot be read', () => {
  let ownRoot;
  let ownServer;
  let ownPort;
  let broken;
  let ownRepo;

  before(async () => {
    ownRoot = await mkdtemp(path.join(tmpdir(), 'hub-git-changes-broken-'));
    const ownData = path.join(ownRoot, 'data');
    const gitRoot = path.join(ownRoot, 'git');
    await mkdir(ownData, { recursive: true });
    await mkdir(gitRoot, { recursive: true });

    // A directory that becomes a repo without .git while the row is cached
    // cannot happen through the scanner; the failure path is instead a repo
    // whose git metadata is unreadable. A plain folder with a bogus .git file
    // makes `git status` fail with a fatal message, so the row exists with an
    // error and the service answers GIT_FAILED.
    broken = path.join(gitRoot, 'repo-broken');
    await mkdir(broken);
    await writeFile(path.join(broken, '.git'), 'gitdir: C:/definitely/not/here\n');
    await writeFile(path.join(broken, 'a.txt'), 'a\n');

    ownRepo = path.join(gitRoot, 'repo-ok');
    await mkdir(ownRepo);
    initRepo(ownRepo);
    await writeFile(path.join(ownRepo, 'a.txt'), 'a\n');
    git(ownRepo, ['add', '-A']);
    git(ownRepo, ['commit', '-q', '-m', 'one']);
    await writeFile(path.join(ownRepo, 'a.txt'), 'changed\n');

    const config = { port: 4173, gitRoots: [gitRoot], localRoots: [], maxDepth: 2, ignoredFolders: [], editors: [] };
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
    await rm(ownRoot, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  });

  test('a repo whose git read failed answers 502 GIT_FAILED', async () => {
    const res = await fetch(`http://127.0.0.1:${ownPort}/api/git/changes${changesUrl(broken)}`);
    const body = await res.json();

    assert.equal(res.status, 502);
    assert.equal(body.error?.code, 'GIT_FAILED');
  });

  test('the readable repo in the same scan still answers 200', async () => {
    const res = await fetch(`http://127.0.0.1:${ownPort}/api/git/changes${changesUrl(ownRepo)}`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body.files, [{ path: 'a.txt', code: 'M', additions: 1, deletions: 1 }]);
  });

  test('a read that runs out of time answers 502 GIT_FAILED, not 504 GIT_TIMEOUT', async () => {
    // The route keeps the read on GIT_FAILED for a timeout (ticket 02): only
    // fetch and pull have a GIT_TIMEOUT code. `core.fsmonitor` points at a
    // helper that sleeps so `git status` stays silent until the limit fires;
    // the limit is injected small so the test never waits 15 seconds.
    const slow = path.join(ownRoot, 'git', 'repo-slow');
    await mkdir(slow);
    initRepo(slow);
    await writeFile(path.join(slow, 'a.txt'), 'a\n');
    git(slow, ['add', '-A']);
    git(slow, ['commit', '-q', '-m', 'one']);
    // Warm the cache before the slow helper exists so the scan itself is fast.
    await fetch(`http://127.0.0.1:${ownPort}/api/projects?refresh=true`);

    const helper = path.join(ownRoot, 'slow-fsmonitor.cmd');
    await writeFile(helper, '@ping -n 6 127.0.0.1 >nul\r\n');
    git(slow, ['config', '--local', 'core.fsmonitor', helper.replace(/\\/g, '/')]);

    const app = ownServer._events.request;
    const original = app.locals.gitChanges;
    app.locals.gitChanges = createGitChangesService({
      projectService: app.locals.projectService,
      runChanges: (repoPath, options) => readGitChanges(repoPath, { ...options, timeoutMs: 400 }),
    });

    try {
      const res = await fetch(`http://127.0.0.1:${ownPort}/api/git/changes${changesUrl(slow)}`);
      const body = await res.json();

      assert.equal(res.status, 502);
      assert.equal(body.error?.code, 'GIT_FAILED');
      assert.equal(typeof body.error?.message, 'string');
    } finally {
      app.locals.gitChanges = original;
    }
  });
});
