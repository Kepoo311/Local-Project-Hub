import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// PATCH /api/projects/meta over real HTTP (TECH_SPEC §8.3, ticket 02): the
// route, the guard, the body parser, the metadata file and the scan cache all
// run together. Every fixture lives in a temp directory pinned by HUB_DATA_DIR.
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

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-meta-api-'));
  const dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');
  const repoPath = path.join(gitRoot, 'repo-alpha');
  const localPath = path.join(localRoot, 'tugas-satu');
  const otherLocalPath = path.join(localRoot, 'tugas-dua');

  await mkdir(dataDir, { recursive: true });
  await mkdir(repoPath, { recursive: true });
  await mkdir(localPath, { recursive: true });
  await mkdir(otherLocalPath, { recursive: true });

  git(repoPath, ['init', '-q', '-b', 'main']);
  git(repoPath, ['config', '--local', 'user.name', 'Meta Test']);
  git(repoPath, ['config', '--local', 'user.email', 'meta@example.invalid']);
  await writeFile(path.join(repoPath, 'README.md'), '# alpha\n');
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '-q', '-m', 'alpha fixture']);

  await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>tugas</title>');
  await writeFile(path.join(otherLocalPath, 'notes.txt'), 'catatan\n');

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  return { root, dataDir, repoPath, localPath, otherLocalPath, metaFile: path.join(dataDir, 'projects-meta.json') };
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

async function listProjects() {
  const res = await fetch(`${origin}/api/projects`);
  assert.equal(res.status, 200);
  return res.json();
}

async function readMetaFile() {
  return readFile(fixture.metaFile, 'utf8');
}

describe('PATCH /api/projects/meta', () => {
  test('the fixture scans one Git repo and two Local folders', async () => {
    const body = await listProjects();

    assert.equal(body.projects.length, 3);
    assert.deepEqual(
      body.projects.map((project) => project.type).sort(),
      ['git', 'local', 'local'],
    );
    for (const project of body.projects) {
      assert.equal(project.pinned, false);
      assert.deepEqual(project.tags, []);
      assert.equal(project.note, '');
    }
  });

  test('pinning a project answers the updated row and keeps it pinned without a rescan', async () => {
    const before = await listProjects();

    const res = await patchMeta({ path: fixture.repoPath, pinned: true });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.repoPath);
    assert.equal(res.body.project.pinned, true);
    // The git facts of the cached row survive the swap.
    assert.deepEqual(res.body.project.git, before.projects.find((p) => p.path === fixture.repoPath).git);

    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt);
    const row = after.projects.find((p) => p.path === fixture.repoPath);
    assert.equal(row.pinned, true);
    // Pinned first (DESIGN.md > Layout).
    assert.equal(after.projects[0].path, fixture.repoPath);
  });

  test('changing localStatus answers a row whose local.status is the new value', async () => {
    const res = await patchMeta({ path: fixture.localPath, localStatus: 'Review' });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.type, 'local');
    assert.equal(res.body.project.local.status, 'Review');
    // The file facts of the Local row are kept.
    assert.equal(typeof res.body.project.local.fileCount, 'number');

    const after = await listProjects();
    assert.equal(after.projects.find((p) => p.path === fixture.localPath).local.status, 'Review');
    // The other Local folder is untouched.
    assert.equal(after.projects.find((p) => p.path === fixture.otherLocalPath).local.status, 'In Progress');
  });

  test('a path in another letter case updates the same project and keeps the stored spelling', async () => {
    const res = await patchMeta({ path: `${fixture.localPath.toUpperCase()}\\`, pinned: true });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.localPath);
    assert.equal(res.body.project.pinned, true);

    const after = await listProjects();
    assert.equal(after.projects.filter((p) => p.path.toLowerCase() === fixture.localPath.toLowerCase()).length, 1);
    assert.equal(after.projects.find((p) => p.path === fixture.localPath).pinned, true);
  });

  test('tags and note round-trip, normalized to lowercase unique tags', async () => {
    const res = await patchMeta({
      path: fixture.localPath,
      tags: ['Kuliah ', 'PHP', 'kuliah'],
      note: 'Sudah dikumpul',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.project.tags, ['kuliah', 'php']);
    assert.equal(res.body.project.note, 'Sudah dikumpul');
    // Untouched fields are kept.
    assert.equal(res.body.project.pinned, true);
    assert.equal(res.body.project.local.status, 'Review');

    const after = await listProjects();
    const row = after.projects.find((p) => p.path === fixture.localPath);
    assert.deepEqual(row.tags, ['kuliah', 'php']);
    assert.equal(row.note, 'Sudah dikumpul');
  });

  test('a partial patch keeps the fields it does not name', async () => {
    const res = await patchMeta({ path: fixture.localPath, localStatus: 'Done' });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.local.status, 'Done');
    assert.equal(res.body.project.pinned, true);
    assert.deepEqual(res.body.project.tags, ['kuliah', 'php']);
    assert.equal(res.body.project.note, 'Sudah dikumpul');

    const again = await patchMeta({ path: fixture.localPath, note: 'Revisi' });

    assert.equal(again.status, 200);
    assert.equal(again.body.project.note, 'Revisi');
    assert.deepEqual(again.body.project.tags, ['kuliah', 'php']);
    assert.equal(again.body.project.local.status, 'Done');
  });

  test('an invalid value answers 400 VALIDATION_ERROR and leaves the file alone', async () => {
    const before = await readMetaFile();
    const cases = [
      { localStatus: 'Selesai' },
      { localStatus: 3 },
      { tags: Array.from({ length: 11 }, (_, index) => `tag-${index}`) },
      { tags: ['x'.repeat(25)] },
      { tags: ['ok', ''] },
      { tags: 'bukan-array' },
      { note: 'n'.repeat(2001) },
      { pinned: 'yes' },
      { hidden: 'true' },
    ];

    for (const changes of cases) {
      const res = await patchMeta({ path: fixture.localPath, ...changes });
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }

    assert.equal(await readMetaFile(), before);
  });

  test('missing, blank or non-string path answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{}, { path: '' }, { path: '   ' }, { path: 42 }, { path: null }, []]) {
      const res = await patchMeta(body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    for (const changes of [{ pinned: true }, { hidden: true }, { hidden: false }, {}]) {
      const res = await patchMeta({ path: path.join(fixture.root, 'not-a-project'), ...changes });
      assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
    }
  });

  test('hidden: true answers { project: null } and the project leaves the list without a rescan', async () => {
    const before = await listProjects();

    const res = await patchMeta({ path: fixture.otherLocalPath, hidden: true });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { project: null });

    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt);
    assert.equal(after.projects.some((p) => p.path === fixture.otherLocalPath), false);
    // The metadata of the hidden folder is kept on disk (TECH_SPEC §4.2).
    const stored = JSON.parse(await readMetaFile());
    assert.ok(stored.hiddenPaths.some((entry) => entry.toLowerCase() === fixture.otherLocalPath.toLowerCase()));
  });

  test('hidden: false on a hidden path answers the restored row and the next GET keeps the same scannedAt', async () => {
    const before = await listProjects();

    const res = await patchMeta({ path: fixture.otherLocalPath, hidden: false });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.otherLocalPath);
    assert.equal(res.body.project.type, 'local');
    assert.equal(res.body.project.local.status, 'In Progress');
    // Only the one row was read again, so the cache was not dropped
    // (TECH_SPEC §5 performance): the other projects keep their scannedAt.
    const after = await listProjects();
    assert.equal(after.scannedAt, before.scannedAt);
    const row = after.projects.find((p) => p.path === fixture.otherLocalPath);
    assert.ok(row, 'the un-hidden project should be listed again');
    assert.equal(row.local.status, 'In Progress');
    assert.equal(after.projects.length, before.projects.length + 1);
  });

  test('hidden: false on a known project with no metadata yet keeps the project listed', async () => {
    const res = await patchMeta({ path: fixture.otherLocalPath, hidden: false });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.otherLocalPath);
    assert.equal(res.body.project.pinned, false);

    const after = await listProjects();
    assert.ok(after.projects.some((p) => p.path === fixture.otherLocalPath));
  });

  test('a request without Content-Type: application/json answers 400 VALIDATION_ERROR', async () => {
    const res = await patchMeta({ path: fixture.localPath, pinned: true }, { contentType: null });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a text/plain Content-Type answers 400 VALIDATION_ERROR', async () => {
    const res = await patchMeta({ path: fixture.localPath, pinned: true }, { contentType: 'text/plain' });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('malformed JSON answers 400 VALIDATION_ERROR', async () => {
    const payload = '{oops}';
    const res = await rawRequest(port, {
      method: 'PATCH',
      path: '/api/projects/meta',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
    });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything is written', async () => {
    const before = await readMetaFile();

    const res = await patchMeta({ path: fixture.localPath, note: 'evil' }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
    assert.equal(await readMetaFile(), before);
  });

  test('GET on the route stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/projects/meta' });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 404, 'NOT_FOUND');
  });
});

describe('PATCH /api/projects/meta across a restart', () => {
  test('pin, tags, note and localStatus are still there after the server starts again', async () => {
    const own = await makeFixture();
    let ownServer;
    let ownPort;

    try {
      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));

      const send = async (body) => {
        const payload = JSON.stringify(body);
        const res = await rawRequest(ownPort, {
          method: 'PATCH',
          path: '/api/projects/meta',
          headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
          body: payload,
        });
        assert.equal(res.status, 200, res.body);
        return JSON.parse(res.body);
      };

      await send({ path: own.localPath, pinned: true, tags: ['kuliah'], note: 'Simpan', localStatus: 'Archive' });

      await stopServer(ownServer);
      ownServer = null;

      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));

      const res = await fetch(`http://127.0.0.1:${ownPort}/api/projects`);
      assert.equal(res.status, 200);
      const row = (await res.json()).projects.find((p) => p.path === own.localPath);

      assert.equal(row.pinned, true);
      assert.deepEqual(row.tags, ['kuliah']);
      assert.equal(row.note, 'Simpan');
      assert.equal(row.local.status, 'Archive');
    } finally {
      if (ownServer) await stopServer(ownServer);
      await rm(own.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});
