import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// Real HTTP against a real server on port 0 with its own HUB_DATA_DIR. The
// contract under test is what Settings sees: PUT /api/config stores folder
// NAMES only (TECH_SPEC §4.1, ticket 04 Notes), a refused save leaves the file
// on disk byte-identical, and Show Again is PATCH /api/projects/meta with
// `hidden: false` (TECH_SPEC §8.3). Raw requests keep Host/Origin and the exact
// body bytes under control; fetch() would rewrite them.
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

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
}

async function makeRepo(repoPath) {
  await mkdir(repoPath, { recursive: true });
  git(repoPath, ['init', '-q', '-b', 'main']);
  git(repoPath, ['config', '--local', 'user.name', 'Ignored Test']);
  git(repoPath, ['config', '--local', 'user.email', 'ignored@example.invalid']);
  await writeFile(path.join(repoPath, 'README.md'), '# fixture\n');
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '-q', '-m', 'fixture']);
}

function baseConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
    ...overrides,
  };
}

let root;
let dataDir;
let configFile;
let server;
let port;
let gitRoot;
let repoAlpha;
let repoInDist;

function putConfig(body) {
  const payload = JSON.stringify(body);

  return rawRequest(port, {
    method: 'PUT',
    path: '/api/config',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
    body: payload,
  });
}

function patchMeta(body) {
  const payload = JSON.stringify(body);

  return rawRequest(port, {
    method: 'PATCH',
    path: '/api/projects/meta',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
    body: payload,
  });
}

function errorOf(res) {
  return JSON.parse(res.body).error;
}

async function getConfig() {
  return JSON.parse((await rawRequest(port, { path: '/api/config' })).body).config;
}

async function getHidden() {
  return JSON.parse((await rawRequest(port, { path: '/api/projects/hidden' })).body);
}

async function getProjects() {
  return JSON.parse((await rawRequest(port, { path: '/api/projects' })).body).projects;
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-ignapi-'));
  dataDir = path.join(root, 'data');
  configFile = path.join(dataDir, 'config.json');
  await mkdir(dataDir, { recursive: true });
  await writeFile(configFile, `${JSON.stringify(baseConfig(), null, 2)}\n`);

  gitRoot = path.join(root, 'git');
  repoAlpha = path.join(gitRoot, 'keep', 'repo-alpha');
  repoInDist = path.join(gitRoot, 'dist', 'repo-beta');
  await makeRepo(repoAlpha);
  await makeRepo(repoInDist);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('PUT /api/config with ignoredFolders over HTTP', () => {
  test('stores the folder names and GET /api/config answers them back', async () => {
    const res = await putConfig(baseConfig({ ignoredFolders: ['node_modules', 'dist'] }));

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body).config.ignoredFolders, ['node_modules', 'dist']);
    assert.deepEqual((await getConfig()).ignoredFolders, ['node_modules', 'dist']);
  });

  test('a folder name spelled twice in another case is stored once, as the first spelling', async () => {
    const res = await putConfig(baseConfig({ ignoredFolders: ['Dist', 'dist'] }));

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body).config.ignoredFolders, ['Dist']);
    assert.deepEqual((await getConfig()).ignoredFolders, ['Dist']);
  });

  test('an entry that is a path is refused with 400 VALIDATION_ERROR naming ignoredFolders', async () => {
    for (const bad of ['a/b', 'a\\b', 'C:foo', 'C:\\Projects\\dist', './dist']) {
      const res = await putConfig(baseConfig({ ignoredFolders: ['node_modules', bad] }));

      assert.equal(res.status, 400, bad);
      const error = errorOf(res);
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, /ignoredFolders\[1\]/);
      assert.match(error.message, /not a path/i);
    }
  });

  test('an empty entry is still refused with 400 VALIDATION_ERROR naming ignoredFolders', async () => {
    const res = await putConfig(baseConfig({ ignoredFolders: ['node_modules', '  '] }));

    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'VALIDATION_ERROR');
    assert.match(errorOf(res).message, /ignoredFolders/);
  });

  test('one bad entry refuses the whole save and leaves config.json byte-identical', async () => {
    // A good save first, so the file on disk is known and valid.
    assert.equal((await putConfig(baseConfig({ ignoredFolders: ['node_modules'] }))).status, 200);
    const pristine = await readFile(configFile);

    const res = await putConfig(baseConfig({ ignoredFolders: ['node_modules', 'C:\\x'] }));

    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'VALIDATION_ERROR');
    assert.deepEqual(await readFile(configFile), pristine);
    assert.deepEqual((await getConfig()).ignoredFolders, ['node_modules']);
  });

  test('a foreign Origin is rejected with 403 before any validation happens', async () => {
    const payload = JSON.stringify(baseConfig());

    const res = await rawRequest(port, {
      method: 'PUT',
      path: '/api/config',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
        Origin: 'http://evil.test',
      },
      body: payload,
    });

    assert.equal(res.status, 403);
    assert.equal(errorOf(res).code, 'FORBIDDEN_ORIGIN');
  });

  test('a saved ignore list is what the next scan uses', async () => {
    // Two repos sit under the root: one inside `dist`, one inside `keep`.
    const saved = await putConfig(
      baseConfig({ gitRoots: [gitRoot], ignoredFolders: ['node_modules', 'dist'] }),
    );
    assert.equal(saved.status, 200);

    const skipped = (await getProjects()).map((project) => project.path);
    assert.ok(skipped.includes(repoAlpha), 'repo-alpha should be listed');
    assert.equal(skipped.includes(repoInDist), false, 'repo-beta under an ignored folder should be skipped');

    // Dropping the entry and saving makes the next scan pick the repo up again.
    assert.equal((await putConfig(baseConfig({ gitRoots: [gitRoot], ignoredFolders: ['node_modules'] }))).status, 200);

    const restored = (await getProjects()).map((project) => project.path);
    assert.ok(restored.includes(repoInDist), 'repo-beta should be listed once `dist` is no longer ignored');
  });
});

describe('Hidden Projects and Show Again over HTTP', () => {
  test('the hidden list starts empty', async () => {
    const res = await rawRequest(port, { path: '/api/projects/hidden' });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { paths: [] });
  });

  test('a hidden project is listed, and PATCH hidden:false empties the list and brings it back', async () => {
    // Hide through the same endpoint the row menu uses, so the fixture does not
    // depend on anything the Show Again path itself does.
    const hide = await patchMeta({ path: repoAlpha, hidden: true });
    assert.equal(hide.status, 200);
    assert.deepEqual(JSON.parse(hide.body), { project: null });

    const hidden = await getHidden();
    assert.equal(hidden.paths.length, 1);
    assert.equal(hidden.paths[0].toLowerCase(), repoAlpha.toLowerCase());
    assert.equal((await getProjects()).some((project) => project.path === repoAlpha), false);

    // This is the call Show Again makes. The restored row comes back in the
    // answer itself, so the table can swap it in without a rescan.
    const show = await patchMeta({ path: hidden.paths[0], hidden: false });
    assert.equal(show.status, 200);
    assert.equal(JSON.parse(show.body).project.path, repoAlpha);

    assert.deepEqual(await getHidden(), { paths: [] });
    assert.ok((await getProjects()).some((project) => project.path === repoAlpha));
  });

  test('Show Again on a path that is not hidden answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await patchMeta({ path: path.join(root, 'not-a-project'), hidden: false });

    assert.equal(res.status, 404);
    assert.equal(errorOf(res).code, 'PROJECT_NOT_FOUND');
    assert.deepEqual(await getHidden(), { paths: [] });
  });

  test('a foreign Origin is rejected with 403 on both routes', async () => {
    const list = await rawRequest(port, {
      path: '/api/projects/hidden',
      headers: { Origin: 'http://evil.test' },
    });
    assert.equal(list.status, 403);
    assert.equal(errorOf(list).code, 'FORBIDDEN_ORIGIN');

    const payload = JSON.stringify({ path: repoAlpha, hidden: false });
    const show = await rawRequest(port, {
      method: 'PATCH',
      path: '/api/projects/meta',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
        Origin: 'http://evil.test',
      },
      body: payload,
    });
    assert.equal(show.status, 403);
    assert.equal(errorOf(show).code, 'FORBIDDEN_ORIGIN');
  });
});
