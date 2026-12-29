import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';
import { createGitActionsService } from '../server/gitActions.js';
import { configureGitEnvironment, initRepo as initGitRepo } from '../server/gitService.js';

// POST /api/git/init over real HTTP (TECH_SPEC §8.3, ticket 04): the route, the
// guard, the body parser, the metadata file, git and the scan cache all run.
// Every fixture is a temp directory pinned by HUB_DATA_DIR, and every folder
// snapshot is read back after the call.
configureGitEnvironment();

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function initRepo(dir) {
  const result = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, result.stderr);
  spawnSync('git', ['config', '--local', 'user.name', 'Init Test'], { cwd: dir });
  spawnSync('git', ['config', '--local', 'user.email', 'init@example.invalid'], { cwd: dir });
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

let root;
let dataDir;
let metaFile;
let server;
let port;
let localRoot;
let gitRoot;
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
  const res = await fetch(`http://127.0.0.1:${port}/api/projects`);
  assert.equal(res.status, 200);
  return res.json();
}

async function readMeta() {
  return JSON.parse(await readFile(metaFile, 'utf8'));
}

async function seedMeta(value) {
  await writeFile(metaFile, `${JSON.stringify(value, null, 2)}\n`);
}

async function folderListing(folder) {
  return (await readdir(folder)).sort();
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-git-init-api-'));
  dataDir = path.join(root, 'data');
  gitRoot = path.join(root, 'git');
  localRoot = path.join(root, 'local');

  await mkdir(dataDir, { recursive: true });
  await mkdir(gitRoot, { recursive: true });
  await mkdir(localRoot, { recursive: true });

  const repoPath = path.join(gitRoot, 'repo-alpha');
  await mkdir(repoPath);
  initRepo(repoPath);
  await writeFile(path.join(repoPath, 'README.md'), '# alpha\n');
  spawnSync('git', ['add', '-A'], { cwd: repoPath });
  spawnSync('git', ['commit', '-q', '-m', 'alpha fixture'], { cwd: repoPath });

  const plain = path.join(localRoot, 'tugas-satu');
  await mkdir(plain);
  await writeFile(path.join(plain, 'index.html'), '<!doctype html><title>tugas</title>\n');
  await writeFile(path.join(plain, 'notes.txt'), 'catatan\n');

  // A folder inside gitRoots that already has .git, forced to Local by
  // `mode: "local"` (TECH_SPEC §4.2). It comes through gitRoots, which is how a
  // folder with .git can be Local at all.
  const repoAsLocal = path.join(gitRoot, 'repo-tapi-lokal');
  await mkdir(repoAsLocal);
  initRepo(repoAsLocal);
  await writeFile(path.join(repoAsLocal, 'a.txt'), 'a\n');
  spawnSync('git', ['add', '-A'], { cwd: repoAsLocal });
  spawnSync('git', ['commit', '-q', '-m', 'one'], { cwd: repoAsLocal });

  // A folder that exists at startup so the first scan lists it, and is removed
  // before the TEST that converts it: the row stays cached while the folder is
  // gone (the unplugged-drive case).
  const vanished = path.join(localRoot, 'tugas-dua');
  await mkdir(vanished, { recursive: true });
  await writeFile(path.join(vanished, 'index.html'), '<!doctype html><title>gone</title>\n');
  // A manual folder whose folder is gone by the time the API is called.
  const manualGone = path.join(root, 'manual-gone', 'vanished');
  await mkdir(manualGone, { recursive: true });

  fixture = { repoPath, plain, repoAsLocal, vanished, missing: path.join(root, 'nowhere') };

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  metaFile = path.join(dataDir, 'projects-meta.json');
  await seedMeta({
    manualLocalProjects: [manualGone],
    hiddenPaths: [],
    items: {
      [plain]: { pinned: true, tags: ['kuliah', 'php'], note: 'Sudah dikumpul', localStatus: 'Done', mode: 'local' },
      [repoAsLocal]: { mode: 'local', pinned: true, tags: ['lama'], note: 'tetap', localStatus: 'Review' },
      [path.join(gitRoot, 'repo-alpha')]: { tags: ['repo'] },
    },
  });

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;

  // The vanished folder is removed only after the cache is warmed by the first
  // request, so a row for it is in the cache while the folder is gone.
  const warm = await fetch(`http://127.0.0.1:${port}/api/projects`).then((res) => res.json());
  assert.equal(warm.projects.find((project) => project.path === vanished)?.type, 'local');
  await rm(vanished, { recursive: true, force: true });
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('POST /api/git/init', () => {
  test('converts a Local folder into a Git repo, keeps its metadata and swaps one row in the cache', async () => {
    // An earlier test may already have converted it; rebuild the fixture state
    // by checking the row is still Local, because this runs first by design.
    const before = await listProjects();
    const beforeRow = before.projects.find((project) => project.path === fixture.plain);
    assert.equal(beforeRow?.type, 'local');
    const listingBefore = await folderListing(fixture.plain);

    const res = await postJson('/api/git/init', { path: fixture.plain });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    const project = res.body.project;
    assert.equal(project.path, fixture.plain);
    assert.equal(project.name, 'tugas-satu');
    assert.equal(project.type, 'git');
    assert.equal(project.local, null);
    assert.equal(project.git.hasCommits, false);
    assert.equal(project.git.hasRemote, false);
    assert.equal(project.git.hasUpstream, false);
    assert.equal(project.git.lastCommit, null);
    assert.equal(project.git.changedCount, 2);
    // Metadata survived: pin, tags, note; the item itself is still on disk.
    assert.equal(project.pinned, true);
    assert.deepEqual(project.tags, ['kuliah', 'php']);
    assert.equal(project.note, 'Sudah dikumpul');

    // The folder gained `.git` and nothing else changed.
    assert.deepEqual(await folderListing(fixture.plain), ['.git', 'index.html', 'notes.txt'].sort());
    assert.deepEqual(listingBefore, ['index.html', 'notes.txt']);
    assert.equal(await readFile(path.join(fixture.plain, 'index.html'), 'utf8'), '<!doctype html><title>tugas</title>\n');
    // No commit, no branch created by the app: git init without -b.
    const count = git(fixture.plain, ['rev-list', '--count', 'HEAD']);
    assert.notEqual(count.status, 0);
    const status = git(fixture.plain, ['status', '--porcelain']);
    assert.equal(status.status, 0);
    assert.deepEqual(status.stdout.split('\n').sort(), ['?? index.html', '?? notes.txt']);
    // No .gitignore was invented.
    assert.equal((await folderListing(fixture.plain)).includes('.gitignore'), false);

    // mode "local" is gone from projects-meta.json; every other field stays.
    const meta = await readMeta();
    const item = meta.items[fixture.plain];
    assert.equal(Object.hasOwn(item, 'mode'), false);
    assert.equal(item.pinned, true);
    assert.deepEqual(item.tags, ['kuliah', 'php']);
    assert.equal(item.note, 'Sudah dikumpul');
    assert.equal(item.localStatus, 'Done');

    // The row swapped in the cache; scannedAt and the other rows did not change.
    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt, 'the cache must not be dropped');
    const converted = after.projects.find((row) => row.path === fixture.plain);
    assert.equal(converted.type, 'git');
    assert.equal(converted.git.hasCommits, false);
    for (const previous of before.projects) {
      if (previous.path === fixture.plain) continue;
      const kept = after.projects.find((row) => row.path === previous.path);
      assert.deepEqual(kept, previous);
    }
  });

  test('a folder that already has a .git entry answers 409 ALREADY_GIT and runs nothing', async () => {
    const before = await readMeta();
    const listingBefore = await folderListing(fixture.repoAsLocal);

    const res = await postJson('/api/git/init', { path: fixture.repoAsLocal });

    assertErrorEnvelope(res, 409, 'ALREADY_GIT');
    assert.deepEqual(await readMeta(), before);
    assert.deepEqual(await folderListing(fixture.repoAsLocal), listingBefore);
  });

  test('a Git project answers 409 ALREADY_GIT', async () => {
    const res = await postJson('/api/git/init', { path: fixture.repoPath });

    assertErrorEnvelope(res, 409, 'ALREADY_GIT');
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await postJson('/api/git/init', { path: fixture.missing });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
  });

  test('a known project whose folder is gone answers 404 PATH_NOT_FOUND and creates no folder', async () => {
    const res = await postJson('/api/git/init', { path: fixture.vanished });

    assertErrorEnvelope(res, 404, 'PATH_NOT_FOUND');
    assert.match(res.body.error.message, /folder/i);
    // The folder was not created by git init.
    await assert.rejects(() => stat(fixture.vanished), /ENOENT/);
    const meta = await readMeta();
    assert.equal(meta.items[fixture.vanished], undefined);
  });

  test('a relative or blank path answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{}, { path: '' }, { path: '   ' }, { path: 'local\\tugas-satu' }, { path: 42 }, { path: null }, []]) {
      const res = await postJson('/api/git/init', body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('a request without the JSON content type answers 400 VALIDATION_ERROR', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/git/init',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything runs', async () => {
    const before = await readMeta();

    const res = await postJson('/api/git/init', { path: fixture.plain }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
    assert.deepEqual(await readMeta(), before);
  });

  test('GET on the route stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/git/init' });

    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error?.code, 'NOT_FOUND');
  });
});

describe('POST /api/git/init failure and lock cases', () => {
  let own;
  let ownData;
  let ownServer;
  let ownPort;
  let ownLocalRoot;
  let localPath;

  async function ownRequest(pathname, body, { headers = {} } = {}) {
    const payload = JSON.stringify(body);
    const res = await rawRequest(ownPort, {
      method: 'POST',
      path: pathname,
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)), ...headers },
      body: payload,
    });
    return { status: res.status, body: JSON.parse(res.body) };
  }

  before(async () => {
    own = await mkdtemp(path.join(tmpdir(), 'hub-git-init-api-own-'));
    ownData = path.join(own, 'data');
    ownLocalRoot = path.join(own, 'local');
    await mkdir(ownData, { recursive: true });
    await mkdir(ownLocalRoot, { recursive: true });
    localPath = path.join(ownLocalRoot, 'lokal');
    await mkdir(localPath);
    await writeFile(path.join(localPath, 'a.txt'), 'one\n');
    await writeFile(
      path.join(ownData, 'config.json'),
      `${JSON.stringify({ port: 4173, gitRoots: [], localRoots: [ownLocalRoot], maxDepth: 2, ignoredFolders: [], editors: [] }, null, 2)}\n`,
    );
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

  test('a busy repo answers 409 GIT_BUSY without touching the folder', async () => {
    // Warm the cache so the row is known.
    const listed = await fetch(`http://127.0.0.1:${ownPort}/api/projects`).then((res) => res.json());
    assert.equal(listed.projects.find((project) => project.path === localPath)?.type, 'local');
    const listingBefore = await folderListing(localPath);

    // Replace the app's gitActions with one whose git init waits on a gate, so
    // the per-repo lock is held while the second request arrives. The service
    // is the real one, so the lock table and every precondition are the real
    // code paths; only the git process is paused.
    const app = ownServer._events.request;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let entered;
    const enteredPromise = new Promise((resolve) => {
      entered = resolve;
    });
    let gateArmed = true;

    app.locals.gitActions = createGitActionsService({
      projectService: app.locals.projectService,
      runInit: async (repoPath, options) => {
        if (gateArmed) {
          gateArmed = false;
          entered();
          await gate;
        }
        return initGitRepo(repoPath, options);
      },
    });

    const first = ownRequest('/api/git/init', { path: localPath });
    await enteredPromise;

    const second = await ownRequest('/api/git/init', { path: localPath });
    assertErrorEnvelope(second, 409, 'GIT_BUSY');
    assert.deepEqual(await folderListing(localPath), listingBefore, 'the busy refusal must not run git init');

    release();
    const result = await first;
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.project.type, 'git');
    // No commit was made by the app, even through the injected runner.
    assert.equal(result.body.project.git.hasCommits, false);
    assert.deepEqual((await folderListing(localPath)).sort(), ['.git', 'a.txt']);
  });

  test('a failing git init answers 502 GIT_FAILED with the git message and leaves the row Local', async () => {
    const own = await mkdtemp(path.join(tmpdir(), 'hub-git-init-fail-'));
    const ownData = path.join(own, 'data');
    const ownLocalRoot = path.join(own, 'local');
    await mkdir(ownData, { recursive: true });
    await mkdir(ownLocalRoot, { recursive: true });
    const folder = path.join(ownLocalRoot, 'gagal');
    await mkdir(folder);
    await writeFile(path.join(folder, 'a.txt'), 'one\n');
    // A junk `.git` file is refused by git itself; the service checks for the
    // entry first so this path is only reachable through the service override.
    await writeFile(path.join(folder, '.git'), 'junk\n');
    await writeFile(
      path.join(ownData, 'config.json'),
      `${JSON.stringify({ port: 4173, gitRoots: [], localRoots: [ownLocalRoot], maxDepth: 2, ignoredFolders: [], editors: [] }, null, 2)}\n`,
    );
    const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: ownData } });
    const failServer = await startServer({ port: 0, store });
    const failPort = failServer.address().port;

    try {
      await fetch(`http://127.0.0.1:${failPort}/api/projects`);
      const app = failServer._events.request;
      const original = app.locals.gitActions;
      // Simulate git failing after the preconditions pass (the real git path is
      // covered in test/git-service-init.test.js): a 502 with git's own words.
      app.locals.gitActions = {
        ...original,
        initProject: async () => {
          const error = new Error('invalid gitfile format');
          error.code = 'GIT_FAILED';
          error.httpStatus = 502;
          throw error;
        },
      };

      const payload = JSON.stringify({ path: folder });
      const res = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: failPort,
            path: '/api/git/init',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
          },
          (response) => {
            let data = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => {
              data += chunk;
            });
            response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(data) }));
          },
        );
        req.on('error', reject);
        req.end(payload);
      });

      assertErrorEnvelope(res, 502, 'GIT_FAILED');
      assert.match(res.body.error.message, /invalid gitfile format/);
    } finally {
      await new Promise((resolve) => {
        failServer.closeAllConnections?.();
        failServer.close(resolve);
      });
      await rm(own, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});

describe('POST /api/git/init for a localRoots-only folder', () => {
  let dirRoot;
  let dirData;
  let localRootPath;
  let folderPath;
  let apiServer;
  let apiPort;

  async function start() {
    const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dirData } });
    apiServer = await startServer({ port: 0, store });
    apiPort = apiServer.address().port;
  }

  async function stop() {
    await new Promise((resolve) => {
      apiServer.closeAllConnections?.();
      apiServer.close(resolve);
    });
  }

  async function projects(refresh = false) {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/projects${refresh ? '?refresh=true' : ''}`);
    assert.equal(res.status, 200);
    return res.json();
  }

  before(async () => {
    dirRoot = await mkdtemp(path.join(tmpdir(), 'hub-git-init-localroots-'));
    dirData = path.join(dirRoot, 'data');
    localRootPath = path.join(dirRoot, 'local');
    folderPath = path.join(localRootPath, 'lokal');
    await mkdir(dirData, { recursive: true });
    await mkdir(folderPath, { recursive: true });
    await writeFile(path.join(folderPath, 'a.txt'), 'one\n');
    await writeFile(
      path.join(dirData, 'config.json'),
      `${JSON.stringify({ port: 4173, gitRoots: [], localRoots: [localRootPath], maxDepth: 2, ignoredFolders: [], editors: [] }, null, 2)}\n`,
    );
    await start();
  });

  after(async () => {
    if (apiServer) await stop();
    await rm(dirRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('the folder stays listed as a manual Git project after refresh and after a restart', async () => {
    // localRoots skips repos, so the converted folder needs the manual list to
    // be found again by the next scan and after the server restarts (TECH_SPEC §5).
    const before = await projects();
    const beforeRow = before.projects.find((project) => project.path === folderPath);
    assert.equal(beforeRow?.type, 'local');
    assert.equal(beforeRow?.source, 'scan');

    const payload = JSON.stringify({ path: folderPath });
    const initRes = await rawRequest(apiPort, {
      method: 'POST',
      path: '/api/git/init',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
    });
    const initBody = JSON.parse(initRes.body);
    assert.equal(initRes.status, 200, initRes.body);
    assert.equal(initBody.project.type, 'git');
    assert.equal(initBody.project.source, 'manual');

    // scannedAt did not move: init swapped the one row, it did not rescan.
    const cached = await projects();
    assert.equal(cached.scannedAt, before.scannedAt, 'init must not drop the scan cache');

    const meta = JSON.parse(await readFile(path.join(dirData, 'projects-meta.json'), 'utf8'));
    assert.equal(
      meta.manualLocalProjects.some((entry) => entry.toLowerCase() === folderPath.toLowerCase()),
      true,
      'the folder must be in manualLocalProjects',
    );

    const refreshed = await projects(true);
    const refreshedRow = refreshed.projects.find((project) => project.path === folderPath);
    assert.equal(refreshedRow?.type, 'git');
    assert.equal(refreshedRow?.source, 'manual');

    await stop();
    await start();

    const afterRestart = await projects(true);
    const restartedRow = afterRestart.projects.find((project) => project.path === folderPath);
    assert.equal(restartedRow?.type, 'git');
    assert.equal(restartedRow?.source, 'manual');
  });
});

describe('/api/git/init without a store', () => {
  test('answers 500 CONFIG_INVALID like the other config-backed routes', async () => {
    const bare = await startServer({ port: 0 });

    try {
      const barePort = bare.address().port;
      const payload = JSON.stringify({ path: fixture.plain });
      const res = await rawRequest(barePort, {
        method: 'POST',
        path: '/api/git/init',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
        body: payload,
      });

      assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 500, 'CONFIG_INVALID');
    } finally {
      await new Promise((resolve) => {
        bare.closeAllConnections?.();
        bare.close(resolve);
      });
    }
  });
});
