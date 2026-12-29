import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// GET /api/projects/hidden and hiding through PATCH /api/projects/meta (ticket
// 03): real HTTP, real scan, real metadata file in a temp HUB_DATA_DIR. The
// ticket's promise is that hiding never touches the folder on disk, so every
// case here snapshots the folder before and after.
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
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

// Names and bytes of everything under a folder, so "identical before and after"
// is a real comparison rather than a check that the folder still exists.
async function snapshotFolder(folder) {
  const entries = {};

  async function walk(current, prefix) {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        entries[`${rel}/`] = 'dir';
        await walk(full, rel);
      } else {
        const bytes = await readFile(full);
        entries[rel] = createHash('sha256').update(bytes).digest('hex');
      }
    }
  }

  await walk(folder, '');
  return entries;
}

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-hidden-api-'));
  const dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');
  const repoPath = path.join(gitRoot, 'repo-alpha');
  const localPath = path.join(localRoot, 'tugas-satu');

  await mkdir(dataDir, { recursive: true });
  await mkdir(repoPath, { recursive: true });
  await mkdir(localPath, { recursive: true });

  git(repoPath, ['init', '-q', '-b', 'main']);
  git(repoPath, ['config', '--local', 'user.name', 'Hidden Test']);
  git(repoPath, ['config', '--local', 'user.email', 'hidden@example.invalid']);
  await writeFile(path.join(repoPath, 'README.md'), '# alpha\n');
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '-q', '-m', 'alpha fixture']);

  await mkdir(path.join(localPath, 'assets'), { recursive: true });
  await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>tugas</title>');
  await writeFile(path.join(localPath, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  return { root, dataDir, repoPath, localPath };
}

async function startFixtureServer(dataDir) {
  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  const server = await startServer({ port: 0, store });
  return { server, port: server.address().port };
}

function stopServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
}

let fixture;
let server;
let port;
let origin;

before(async () => {
  fixture = await makeFixture();
  ({ server, port } = await startFixtureServer(fixture.dataDir));
  origin = `http://127.0.0.1:${port}`;
});

after(async () => {
  await stopServer(server);
  await rm(fixture.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function patchMeta(body, { contentType = 'application/json', headers = {} } = {}) {
  const payload = JSON.stringify(body);
  const res = await rawRequest(port, {
    method: 'PATCH',
    path: '/api/projects/meta',
    headers: {
      ...(contentType ? { 'Content-Type': contentType } : {}),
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

async function listProjects({ refresh = false } = {}) {
  const res = await fetch(`${origin}/api/projects${refresh ? '?refresh=true' : ''}`);
  assert.equal(res.status, 200);
  return res.json();
}

async function listHidden(headers = {}) {
  const res = await fetch(`${origin}/api/projects/hidden`, { headers });
  return { status: res.status, body: await res.json() };
}

describe('GET /api/projects/hidden and hiding a project', () => {
  test('the fixture scans one Git repo and one Local folder, and nothing is hidden yet', async () => {
    const body = await listProjects();

    assert.equal(body.projects.length, 2);
    const hidden = await listHidden();
    assert.equal(hidden.status, 200);
    assert.deepEqual(hidden.body, { paths: [] });
  });

  test('hidden: true on the Local folder answers { project: null }, drops it from the list and leaves the folder untouched', async () => {
    const before = await listProjects();
    const diskBefore = await snapshotFolder(fixture.localPath);

    const res = await patchMeta({ path: fixture.localPath, hidden: true });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { project: null });

    // No full rescan: scannedAt stays, only the one row left the cache.
    const afterHide = await listProjects();
    assert.equal(afterHide.scannedAt, before.scannedAt);
    assert.equal(afterHide.projects.some((p) => p.path === fixture.localPath), false);
    assert.equal(afterHide.projects.some((p) => p.path === fixture.repoPath), true);

    const hidden = await listHidden();
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.paths.length, 1);
    assert.equal(hidden.body.paths[0].toLowerCase(), fixture.localPath.toLowerCase());

    assert.deepEqual(await snapshotFolder(fixture.localPath), diskBefore);
  });

  test('hidden: true on the Git repo works the same way', async () => {
    const diskBefore = await snapshotFolder(fixture.repoPath);

    const res = await patchMeta({ path: fixture.repoPath, hidden: true });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { project: null });

    const afterHide = await listProjects();
    assert.equal(afterHide.projects.some((p) => p.path === fixture.repoPath), false);

    const hidden = await listHidden();
    assert.equal(hidden.body.paths.length, 2);

    assert.deepEqual(await snapshotFolder(fixture.repoPath), diskBefore);
  });

  test('hidden: false restores both rows right away and empties the hidden list', async () => {
    const localBefore = await snapshotFolder(fixture.localPath);
    const repoBefore = await snapshotFolder(fixture.repoPath);
    const beforeRestore = await listProjects();

    for (const target of [fixture.localPath, fixture.repoPath]) {
      const res = await patchMeta({ path: target, hidden: false });
      assert.equal(res.status, 200);
      assert.equal(res.body.project.path, target);
    }

    const hidden = await listHidden();
    assert.equal(hidden.status, 200);
    assert.deepEqual(hidden.body, { paths: [] });

    // The rows are already back in the cache: no refresh and no rescan needed.
    const cached = await listProjects();
    assert.equal(cached.scannedAt, beforeRestore.scannedAt);
    assert.equal(cached.projects.some((p) => p.path === fixture.localPath), true);
    assert.equal(cached.projects.some((p) => p.path === fixture.repoPath), true);

    const refreshed = await listProjects({ refresh: true });
    assert.equal(refreshed.projects.some((p) => p.path === fixture.localPath), true);
    assert.equal(refreshed.projects.some((p) => p.path === fixture.repoPath), true);

    assert.deepEqual(await snapshotFolder(fixture.localPath), localBefore);
    assert.deepEqual(await snapshotFolder(fixture.repoPath), repoBefore);
  });

  test('an unknown path with hidden: true answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await patchMeta({ path: path.join(fixture.root, 'not-a-project'), hidden: true });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
    assert.deepEqual((await listHidden()).body, { paths: [] });
  });

  test('GET /api/projects/hidden with a foreign Origin answers 403 FORBIDDEN_ORIGIN', async () => {
    const res = await rawRequest(port, { path: '/api/projects/hidden', headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 403, 'FORBIDDEN_ORIGIN');
  });

  test('PATCH without Content-Type answers 400 VALIDATION_ERROR', async () => {
    const res = await patchMeta({ path: fixture.localPath, hidden: true }, { contentType: null });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual((await listHidden()).body, { paths: [] });
  });

  test('a hidden path is still rejected when a foreign Origin asks to un-hide it', async () => {
    assert.equal((await patchMeta({ path: fixture.localPath, hidden: true })).status, 200);

    const res = await patchMeta({ path: fixture.localPath, hidden: false }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
    assert.equal((await listHidden()).body.paths.length, 1);

    // Put the fixture back the way the other cases expect.
    assert.equal((await patchMeta({ path: fixture.localPath, hidden: false })).status, 200);
    assert.deepEqual((await listHidden()).body, { paths: [] });
  });

  test('GET on /api/projects/hidden/meta stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/projects/hidden/nope' });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 404, 'NOT_FOUND');
  });
});

describe('GET /api/projects/hidden without a store', () => {
  test('answers 500 CONFIG_INVALID like the other config-backed routes', async () => {
    const bare = await startServer({ port: 0 });

    try {
      const barePort = bare.address().port;
      const res = await rawRequest(barePort, { path: '/api/projects/hidden' });

      assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 500, 'CONFIG_INVALID');
    } finally {
      await stopServer(bare);
    }
  });
});
