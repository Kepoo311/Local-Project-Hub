import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// POST /api/projects/open over real HTTP (TECH_SPEC §8.3): the route, the guard,
// the body parser and the launcher all run. The editors point at .cmd stubs in
// the fixture directory that append their arguments to a marker file, so the
// server is proven to have launched the program with the folder it was given.
const SPECIAL_FOLDER = "a & b's (x) 100%";

function rawRequest(port, { method = 'GET', path: requestPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: requestPath, method, headers },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function waitForFile(file, { timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const content = await readFile(file, 'utf8');
      if (content.trim() !== '') return content;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return existsSync(file) ? readFile(file, 'utf8') : null;
}

let root;
let dataDir;
let server;
let port;
let marker;
let plainPath;
let specialPath;
let configPath;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-openapi-'));
  dataDir = path.join(root, 'data');
  const projectsRoot = path.join(root, 'projects');
  plainPath = path.join(projectsRoot, 'plain-folder');
  specialPath = path.join(projectsRoot, SPECIAL_FOLDER);
  marker = path.join(root, 'opened.log');

  await mkdir(dataDir, { recursive: true });
  await mkdir(plainPath, { recursive: true });
  await mkdir(specialPath, { recursive: true });
  await writeFile(path.join(plainPath, 'index.html'), '<!doctype html><title>plain</title>');
  await writeFile(path.join(specialPath, 'index.html'), '<!doctype html><title>special</title>');

  const stub = path.join(root, 'stub-editor.cmd');
  // `>>` appends the arguments cmd.exe saw; stdio is ignored by the launcher,
  // so the marker file is the only way to observe the launch.
  await writeFile(stub, `@echo off\r\necho %*>>"${marker}"\r\n`);

  const config = {
    port: 4173,
    gitRoots: [],
    localRoots: [projectsRoot],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [
      { id: 'stub', name: 'Stub Editor', command: stub, args: '{path}', enabled: true },
      { id: 'missing', name: 'Missing Editor', command: 'hub-no-such-editor-xyz', args: '{path}', enabled: true },
      // An absolute path that is not on disk must fail loudly too, not answer
      // { ok: true } and spawn nothing (plan.md Phase 2 acceptance).
      {
        id: 'missing-path',
        name: 'Missing Path Editor',
        command: path.join(root, 'no-such-editor.cmd'),
        args: '{path}',
        enabled: true,
      },
      { id: 'off', name: 'Disabled Editor', command: stub, args: '{path}', enabled: false },
      { id: 'unsafe', name: 'Unsafe Editor', command: stub, args: '--tag %USERPROFILE% {path}', enabled: true },
    ],
  };
  configPath = path.join(dataDir, 'config.json');
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  // The detached stub cmd.exe keeps the project folder as its cwd for a few
  // milliseconds after the request returns, so a plain rmdir can race it.
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function postOpen(body, { contentType = 'application/json', headers = {} } = {}) {
  const payload = JSON.stringify(body);
  return rawRequest(port, {
    method: 'POST',
    path: '/api/projects/open',
    headers: {
      ...(contentType ? { 'Content-Type': contentType } : {}),
      'Content-Length': String(Buffer.byteLength(payload)),
      ...headers,
    },
    body: payload,
  });
}

function assertErrorEnvelope(response, status, code) {
  assert.equal(response.status, status);
  assert.match(response.headers['content-type'] ?? '', /application\/json/);
  const body = JSON.parse(response.body);
  assert.equal(body.error?.code, code);
  assert.equal(typeof body.error?.message, 'string');
  assert.ok(body.error.message.length > 0);
}

describe('POST /api/projects/open', () => {
  test('happy path answers { ok: true } and the stub recorded the folder', async () => {
    await rm(marker, { force: true });

    const res = await postOpen({ path: plainPath, editorId: 'stub' });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });

    const recorded = await waitForFile(marker);
    assert.ok(recorded, 'the stub editor never ran');
    assert.equal(recorded.trim().replace(/^"|"$/g, ''), plainPath);
  });

  test('a folder named a & b\'s (x) 100% is accepted and arrives intact', async () => {
    await rm(marker, { force: true });

    const res = await postOpen({ path: specialPath, editorId: 'stub' });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });

    const recorded = await waitForFile(marker);
    assert.ok(recorded, 'the stub editor never ran for the special folder');
    assert.equal(recorded.trim().replace(/^"|"$/g, ''), specialPath);
  });

  test('an unknown path answers 404 PROJECT_NOT_FOUND', async () => {
    const res = await postOpen({ path: path.join(root, 'projects', 'not-a-project'), editorId: 'stub' });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
  });

  test('a path outside the watched roots is not treated as a known project', async () => {
    const res = await postOpen({ path: dataDir, editorId: 'stub' });

    assertErrorEnvelope(res, 404, 'PROJECT_NOT_FOUND');
  });

  test('a known project is accepted regardless of path case and trailing separator', async () => {
    await rm(marker, { force: true });

    const res = await postOpen({ path: `${plainPath.toUpperCase()}\\`, editorId: 'stub' });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
  });

  test('an unknown editorId answers 404 EDITOR_NOT_FOUND', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'nope' });

    assertErrorEnvelope(res, 404, 'EDITOR_NOT_FOUND');
  });

  test('a disabled editor is treated as not found', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'off' });

    assertErrorEnvelope(res, 404, 'EDITOR_NOT_FOUND');
  });

  test('a missing editor program answers 404 EDITOR_NOT_FOUND', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'missing' });

    assertErrorEnvelope(res, 404, 'EDITOR_NOT_FOUND');
    assert.equal(JSON.parse(res.body).error.message, 'Editor program not found. Check its path in Settings.');
  });

  test('an editor with an absolute path that does not exist answers 404 EDITOR_NOT_FOUND', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'missing-path' });

    assertErrorEnvelope(res, 404, 'EDITOR_NOT_FOUND');
    assert.equal(JSON.parse(res.body).error.message, 'Editor program not found. Check its path in Settings.');
  });

  test('unsafe .cmd arguments answer 400 EDITOR_ARGS_UNSAFE', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'unsafe' });

    assertErrorEnvelope(res, 400, 'EDITOR_ARGS_UNSAFE');
    assert.match(JSON.parse(res.body).error.message, /\.exe/);
  });

  test('a missing path or editorId answers 400 VALIDATION_ERROR', async () => {
    for (const body of [{}, { path: plainPath }, { editorId: 'stub' }, { path: 42, editorId: 'stub' }, [], 'x', null]) {
      const res = await postOpen(body);
      assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
    }
  });

  test('a request without Content-Type: application/json answers 400 VALIDATION_ERROR', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'stub' }, { contentType: null });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a text/plain Content-Type answers 400 VALIDATION_ERROR', async () => {
    const res = await postOpen({ path: plainPath, editorId: 'stub' }, { contentType: 'text/plain' });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('malformed JSON answers 400 VALIDATION_ERROR', async () => {
    const payload = '{oops}';
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/projects/open',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
    });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('a foreign Origin answers 403 FORBIDDEN_ORIGIN before anything is launched', async () => {
    await rm(marker, { force: true });

    const res = await postOpen({ path: plainPath, editorId: 'stub' }, { headers: { Origin: 'http://evil.test' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(existsSync(marker), false, 'a forbidden request must not launch an editor');
  });

  test('GET on the route stays a JSON 404, not a fallback to the SPA', async () => {
    const res = await rawRequest(port, { path: '/api/projects/open' });

    assertErrorEnvelope(res, 404, 'NOT_FOUND');
  });
});

describe('POST /api/projects/open with no config store attached', () => {
  test('answers 500 CONFIG_INVALID instead of launching', async () => {
    const bare = await startServer({ port: 0 });

    try {
      const res = await rawRequest(bare.address().port, {
        method: 'POST',
        path: '/api/projects/open',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '2' },
        body: '{}',
      });

      assertErrorEnvelope(res, 500, 'CONFIG_INVALID');
    } finally {
      await new Promise((resolve) => bare.close(resolve));
    }
  });
});

// Keep the fixture config untouched between runs; the route never writes it.
test('opening a project never rewrites config.json', async () => {
  const before = await readFile(configPath, 'utf8');
  await postOpen({ path: plainPath, editorId: 'stub' });
  assert.equal(await readFile(configPath, 'utf8'), before);
});
