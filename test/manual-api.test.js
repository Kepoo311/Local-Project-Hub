import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// POST and DELETE /api/projects/local over real HTTP (TECH_SPEC §8.3, ticket
// 04): the route, the guard, the body parser, the metadata file and the scan
// cache all run together. Every fixture lives in a temp directory pinned by
// HUB_DATA_DIR, and every removal snapshots the folder on disk.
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
  const root = await mkdtemp(path.join(tmpdir(), 'hub-manual-api-'));
  const dataDir = path.join(root, 'data');
  const gitRoot = path.join(root, 'git');
  const localRoot = path.join(root, 'local');
  const repoPath = path.join(gitRoot, 'repo-alpha');
  const localPath = path.join(localRoot, 'tugas-satu');
  const hiddenPath = path.join(localRoot, 'tugas-dua');
  const manualRoot = path.join(root, 'manual');
  const plainPath = path.join(manualRoot, 'plain-folder');
  const manualGitPath = path.join(manualRoot, 'git-folder');

  await mkdir(dataDir, { recursive: true });
  await mkdir(repoPath, { recursive: true });
  await mkdir(localPath, { recursive: true });
  await mkdir(hiddenPath, { recursive: true });
  await mkdir(plainPath, { recursive: true });
  await mkdir(manualGitPath, { recursive: true });

  git(repoPath, ['init', '-q', '-b', 'main']);
  git(repoPath, ['config', '--local', 'user.name', 'Manual Test']);
  git(repoPath, ['config', '--local', 'user.email', 'manual@example.invalid']);
  await writeFile(path.join(repoPath, 'README.md'), '# alpha\n');
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '-q', '-m', 'alpha fixture']);

  git(manualGitPath, ['init', '-q', '-b', 'main']);
  git(manualGitPath, ['config', '--local', 'user.name', 'Manual Test']);
  git(manualGitPath, ['config', '--local', 'user.email', 'manual@example.invalid']);
  await writeFile(path.join(manualGitPath, 'main.py'), 'print("halo")\n');
  git(manualGitPath, ['add', '-A']);
  git(manualGitPath, ['commit', '-q', '-m', 'manual git fixture']);

  await writeFile(path.join(localPath, 'index.html'), '<!doctype html><title>tugas</title>');
  await writeFile(path.join(hiddenPath, 'notes.txt'), 'catatan\n');
  await mkdir(path.join(plainPath, 'assets'), { recursive: true });
  await writeFile(path.join(plainPath, 'index.html'), '<!doctype html><title>plain</title>');
  await writeFile(path.join(plainPath, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');

  const config = {
    port: 4173,
    gitRoots: [gitRoot],
    localRoots: [localRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  // `tugas-dua` is hidden from the start, so the "already hidden" case needs
  // no setup step of its own and every other test sees a stable fixture.
  const meta = { manualLocalProjects: [], hiddenPaths: [hiddenPath], items: {} };
  await writeFile(path.join(dataDir, 'projects-meta.json'), `${JSON.stringify(meta, null, 2)}\n`);

  return {
    root,
    dataDir,
    repoPath,
    localPath,
    hiddenPath,
    manualRoot,
    plainPath,
    manualGitPath,
    missingPath: path.join(root, 'nowhere', 'missing-folder'),
    metaFile: path.join(dataDir, 'projects-meta.json'),
  };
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

before(async () => {
  fixture = await makeFixture();
  ({ server, port } = await startFixtureServer(fixture.dataDir));
});

after(async () => {
  await stopServer(server);
  await rm(fixture.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function sendLocal(method, body, { targetPort = port, contentType = 'application/json', headers = {} } = {}) {
  const payload = JSON.stringify(body);
  const res = await rawRequest(targetPort, {
    method,
    path: '/api/projects/local',
    headers: {
      ...(contentType ? { 'Content-Type': contentType } : {}),
      'Content-Length': String(Buffer.byteLength(payload)),
      ...headers,
    },
    body: payload,
  });
  return { status: res.status, headers: res.headers, body: JSON.parse(res.body) };
}

const postLocal = (body, options) => sendLocal('POST', body, options);
const deleteLocal = (body, options) => sendLocal('DELETE', body, options);

function assertErrorEnvelope(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.body.error?.code, code);
  assert.equal(typeof response.body.error?.message, 'string');
  assert.ok(response.body.error.message.length > 0);
}

async function listProjects({ targetPort = port } = {}) {
  const res = await fetch(`http://127.0.0.1:${targetPort}/api/projects`);
  assert.equal(res.status, 200);
  return res.json();
}

async function readMetaFile() {
  return readFile(fixture.metaFile, 'utf8');
}

describe('POST and DELETE /api/projects/local', () => {
  test('the fixture scans one Git repo and one Local folder, with tugas-dua hidden', async () => {
    const body = await listProjects();

    assert.deepEqual(
      body.projects.map((project) => project.path).sort(),
      [fixture.repoPath, fixture.localPath].sort(),
    );
    assert.equal(body.projects.some((project) => project.source === 'manual'), false);
  });

  test('adding a plain folder outside every root answers the new project with source manual and type local', async () => {
    const before = await listProjects();

    const res = await postLocal({ path: fixture.plainPath });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.plainPath);
    assert.equal(res.body.project.name, 'plain-folder');
    assert.equal(res.body.project.type, 'local');
    assert.equal(res.body.project.source, 'manual');
    assert.equal(res.body.project.local.status, 'In Progress');
    assert.equal(res.body.project.local.fileCount, 2);

    // TECH_SPEC §5 performance: only the new row was read, so the cache was not
    // dropped and the other projects keep their scannedAt and facts.
    const afterAdd = await listProjects();
    assert.equal(afterAdd.scannedAt, before.scannedAt);
    for (const previous of before.projects) {
      const kept = afterAdd.projects.find((project) => project.path === previous.path);
      assert.deepEqual(kept, previous);
    }

    const row = afterAdd.projects.find((project) => project.path === fixture.plainPath);
    assert.ok(row, 'the manual project should be listed');
    assert.equal(row.source, 'manual');
    assert.equal(row.type, 'local');

    const onDisk = JSON.parse(await readMetaFile());
    assert.deepEqual(onDisk.manualLocalProjects, [fixture.plainPath]);
    assert.deepEqual(onDisk.hiddenPaths, [fixture.hiddenPath]);
    assert.deepEqual(onDisk.items, {});
  });

  test('a manual folder with .git answers as a Git project with source manual', async () => {
    const before = await listProjects();

    const res = await postLocal({ path: fixture.manualGitPath });

    assert.equal(res.status, 200);
    assert.equal(res.body.project.path, fixture.manualGitPath);
    assert.equal(res.body.project.type, 'git');
    assert.equal(res.body.project.source, 'manual');
    assert.equal(res.body.project.git.branch, 'main');
    assert.equal(res.body.project.git.hasCommits, true);
    assert.equal(res.body.project.local, null);

    const afterAdd = await listProjects();
    // The other rows and the scan timestamp are untouched (TECH_SPEC §5).
    assert.equal(afterAdd.scannedAt, before.scannedAt);
    const row = afterAdd.projects.find((project) => project.path === fixture.manualGitPath);
    assert.equal(row.type, 'git');
    assert.equal(row.source, 'manual');
  });

  test('adding the same folder twice answers 409 ALREADY_EXISTS and leaves the file unchanged', async () => {
    const before = await readMetaFile();

    const res = await postLocal({ path: `${fixture.plainPath.toUpperCase()}\\` });

    assertErrorEnvelope(res, 409, 'ALREADY_EXISTS');
    assert.equal(await readMetaFile(), before);
  });

  test('adding a path that is already a scanned project answers 409 ALREADY_EXISTS', async () => {
    const before = await readMetaFile();

    for (const scanned of [fixture.repoPath, fixture.localPath]) {
      const res = await postLocal({ path: scanned });
      assertErrorEnvelope(res, 409, 'ALREADY_EXISTS');
    }

    assert.equal(await readMetaFile(), before);
  });

  test('adding a hidden path answers 409 ALREADY_EXISTS and does not un-hide it', async () => {
    const before = await readMetaFile();

    const res = await postLocal({ path: fixture.hiddenPath });

    assertErrorEnvelope(res, 409, 'ALREADY_EXISTS');
    assert.equal(await readMetaFile(), before);
    const afterAttempt = await listProjects();
    assert.equal(afterAttempt.projects.some((project) => project.path === fixture.hiddenPath), false);
  });

  test('a folder that does not exist answers 404 PATH_NOT_FOUND', async () => {
    const res = await postLocal({ path: fixture.missingPath });

    assertErrorEnvelope(res, 404, 'PATH_NOT_FOUND');
  });

  test('a path that is a file rather than a folder answers 404 PATH_NOT_FOUND', async () => {
    const res = await postLocal({ path: path.join(fixture.plainPath, 'index.html') });

    assertErrorEnvelope(res, 404, 'PATH_NOT_FOUND');
  });

  test('a relative path answers 400 VALIDATION_ERROR', async () => {
    for (const value of ['manual\\plain-folder', '.', 'plain-folder']) {
      const res = await postLocal({ path: value });
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('missing, blank or non-string path answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{}, { path: '' }, { path: '   ' }, { path: 42 }, { path: null }, []]) {
      const res = await postLocal(body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('a request without Content-Type: application/json answers 400 VALIDATION_ERROR', async () => {
    const res = await postLocal({ path: fixture.plainPath }, { contentType: null });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything is written', async () => {
    const before = await readMetaFile();
    const foreignPath = path.join(fixture.manualRoot, 'foreign-folder');
    await mkdir(foreignPath, { recursive: true });

    const res = await postLocal({ path: foreignPath }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
    assert.equal(await readMetaFile(), before);
  });

  test('DELETE on a manual project answers { ok: true }, drops the row and leaves the folder untouched', async () => {
    const diskBefore = await snapshotFolder(fixture.plainPath);

    const res = await deleteLocal({ path: fixture.plainPath });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const afterDelete = await listProjects();
    assert.equal(afterDelete.projects.some((project) => project.path === fixture.plainPath), false);
    // The folder is not deleted and nothing in it changed.
    assert.deepEqual(await snapshotFolder(fixture.plainPath), diskBefore);
    const onDisk = JSON.parse(await readMetaFile());
    assert.equal(onDisk.manualLocalProjects.includes(fixture.plainPath), false);
    // No scan-style hide was written for it (TECH_SPEC §8.3).
    assert.deepEqual(onDisk.hiddenPaths, [fixture.hiddenPath]);
  });

  test('DELETE on a manual Git project also answers { ok: true } and keeps the repo on disk', async () => {
    const diskBefore = await snapshotFolder(fixture.manualGitPath);

    const res = await deleteLocal({ path: fixture.manualGitPath.toUpperCase() });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const afterDelete = await listProjects();
    assert.equal(afterDelete.projects.some((project) => project.path === fixture.manualGitPath), false);
    assert.deepEqual(await snapshotFolder(fixture.manualGitPath), diskBefore);
  });

  test('DELETE on a manual entry whose folder is gone from disk still removes it', async () => {
    // A drive can be unplugged; the entry is still the user's to remove
    // (TECH_SPEC §4.2: metadata is not dropped when a folder disappears).
    const gonePath = path.join(fixture.root, 'drive-unplugged', 'arsip');
    const meta = JSON.parse(await readMetaFile());
    await writeFile(
      fixture.metaFile,
      `${JSON.stringify({ ...meta, manualLocalProjects: [...meta.manualLocalProjects, gonePath] }, null, 2)}\n`,
    );

    const res = await deleteLocal({ path: gonePath });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.equal(JSON.parse(await readMetaFile()).manualLocalProjects.includes(gonePath), false);
  });

  test('DELETE on a scanned project, a hidden path or an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const before = await readMetaFile();

    for (const target of [fixture.repoPath, fixture.localPath, fixture.hiddenPath, fixture.missingPath]) {
      const res = await deleteLocal({ path: target });
      assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
    }

    assert.equal(await readMetaFile(), before);
    const afterAttempt = await listProjects();
    assert.equal(afterAttempt.projects.some((project) => project.path === fixture.repoPath), true);
    assert.equal(afterAttempt.projects.some((project) => project.path === fixture.localPath), true);
  });

  test('DELETE with a relative or blank path answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{ path: 'manual\\plain-folder' }, {}, { path: '' }, { path: 42 }]) {
      const res = await deleteLocal(body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('DELETE without Content-Type answers 400 VALIDATION_ERROR', async () => {
    const res = await deleteLocal({ path: fixture.plainPath }, { contentType: null });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('DELETE with a foreign Origin answers 403 FORBIDDEN_ORIGIN', async () => {
    const res = await deleteLocal({ path: fixture.plainPath }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('GET on /api/projects/local stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/projects/local' });

    assertErrorEnvelope({ status: res.status, body: JSON.parse(res.body) }, 404, 'NOT_FOUND');
  });
});

describe('manual projects across a restart', () => {
  test('a manual project is still listed after the server starts again', async () => {
    const own = await makeFixture();
    let ownServer;
    let ownPort;

    try {
      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));

      const res = await postLocal({ path: own.plainPath }, { targetPort: ownPort });
      assert.equal(res.status, 200, JSON.stringify(res.body));

      await stopServer(ownServer);
      ownServer = null;

      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));

      const { projects } = await listProjects({ targetPort: ownPort });
      const row = projects.find((project) => project.path === own.plainPath);
      assert.ok(row, 'the manual project should survive a restart');
      assert.equal(row.source, 'manual');
      assert.equal(row.type, 'local');
    } finally {
      if (ownServer) await stopServer(ownServer);
      await rm(own.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});

describe('a manual entry that is also a scan result', () => {
  test('DELETE drops the manual entry and the scanned row stays listed', async () => {
    const own = await makeFixture();
    let ownServer;
    let ownPort;

    try {
      // Hand-edited metadata: a folder inside a watched root that is also listed
      // as manual. The scanner keeps the scan result (source: "scan"), so the
      // row on screen is the scanned one and must survive the DELETE.
      const meta = JSON.parse(await readFile(own.metaFile, 'utf8'));
      meta.manualLocalProjects = [own.localPath];
      await writeFile(own.metaFile, `${JSON.stringify(meta, null, 2)}\n`);

      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));
      const before = await listProjects({ targetPort: ownPort });
      assert.equal(before.projects.find((project) => project.path === own.localPath)?.source, 'scan');

      const res = await deleteLocal({ path: own.localPath }, { targetPort: ownPort });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { ok: true });

      const afterDelete = await listProjects({ targetPort: ownPort });
      assert.equal(afterDelete.projects.some((project) => project.path === own.localPath), true);
      assert.deepEqual(JSON.parse(await readFile(own.metaFile, 'utf8')).manualLocalProjects, []);
    } finally {
      if (ownServer) await stopServer(ownServer);
      await rm(own.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});

describe('/api/projects/local without a store', () => {
  test('POST and DELETE answer 500 CONFIG_INVALID like the other config-backed routes', async () => {
    const bare = await startServer({ port: 0 });

    try {
      const barePort = bare.address().port;
      const post = await postLocal({ path: fixture.plainPath }, { targetPort: barePort });
      assertErrorEnvelope(post, 500, 'CONFIG_INVALID');

      const del = await deleteLocal({ path: fixture.plainPath }, { targetPort: barePort });
      assertErrorEnvelope(del, 500, 'CONFIG_INVALID');
    } finally {
      await stopServer(bare);
    }
  });
});

describe('a manual Git project comes and goes through /api/projects/local', () => {
  test('POST answers type git and source manual, DELETE removes it and the repo stays on disk', async () => {
    const own = await makeFixture();
    let ownServer;
    let ownPort;

    try {
      ({ server: ownServer, port: ownPort } = await startFixtureServer(own.dataDir));
      const diskBefore = await snapshotFolder(own.manualGitPath);

      const added = await postLocal({ path: own.manualGitPath }, { targetPort: ownPort });
      assert.equal(added.status, 200, JSON.stringify(added.body));
      assert.equal(added.body.project.type, 'git');
      assert.equal(added.body.project.source, 'manual');

      const listed = await listProjects({ targetPort: ownPort });
      const row = listed.projects.find((project) => project.path === own.manualGitPath);
      assert.equal(row.type, 'git');
      assert.equal(row.source, 'manual');

      // DELETE is the only way a manual Git project leaves manualLocalProjects
      // (TECH_SPEC §8.3), which is why the row menu offers Remove from List and
      // not Hide for it.
      const removed = await deleteLocal({ path: own.manualGitPath }, { targetPort: ownPort });
      assert.equal(removed.status, 200);
      assert.deepEqual(removed.body, { ok: true });

      const afterDelete = await listProjects({ targetPort: ownPort });
      assert.equal(afterDelete.projects.some((project) => project.path === own.manualGitPath), false);
      assert.deepEqual(await snapshotFolder(own.manualGitPath), diskBefore);
      const onDisk = JSON.parse(await readFile(own.metaFile, 'utf8'));
      assert.deepEqual(onDisk.manualLocalProjects, []);
      // No hiddenPaths entry was invented for it.
      assert.deepEqual(onDisk.hiddenPaths, [own.hiddenPath]);
    } finally {
      if (ownServer) await stopServer(ownServer);
      await rm(own.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});
