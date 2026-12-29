import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// Real HTTP against a real server on port 0 with its own HUB_DATA_DIR, because
// the contract under test is what a client sees: a refused save answers 400
// VALIDATION_ERROR naming the field, and nothing on disk changes (TECH_SPEC
// §4.1 and §8.2/§8.3). Raw requests are used so the Host header and exact body
// bytes can be controlled; fetch() would rewrite them.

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

function baseConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true }],
    ...overrides,
  };
}

let root;
let dataDir;
let configFile;
let server;
let port;

function putConfig(body) {
  const payload = JSON.stringify(body);

  return rawRequest(port, {
    method: 'PUT',
    path: '/api/config',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
    body: payload,
  });
}

function errorOf(res) {
  return JSON.parse(res.body).error;
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-edapi-'));
  dataDir = path.join(root, 'data');
  configFile = path.join(dataDir, 'config.json');
  await mkdir(dataDir, { recursive: true });
  await writeFile(configFile, `${JSON.stringify(baseConfig(), null, 2)}\n`);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  await rm(root, { recursive: true, force: true });
});

describe('PUT /api/config validates editors over HTTP', () => {
  test('a new editor without an id is saved and gets an id derived from its name', async () => {
    const res = await putConfig(
      baseConfig({
        editors: [
          { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
          { name: 'Sublime Text', command: 'subl', args: '{path}', enabled: true },
        ],
      }),
    );

    assert.equal(res.status, 200);
    const saved = JSON.parse(res.body).config.editors;
    assert.equal(saved.length, 2);
    assert.equal(saved[1].id, 'sublimetext');
    assert.equal(saved[1].enabled, true);

    // The derived id is what GET /api/config answers next, so a reload keeps it.
    const reread = JSON.parse((await rawRequest(port, { path: '/api/config' })).body).config;
    assert.equal(reread.editors[1].id, 'sublimetext');
  });

  test('two new editors with the same name get distinct ids', async () => {
    const res = await putConfig(
      baseConfig({
        editors: [
          { name: 'Zed', command: 'zed', args: '{path}', enabled: true },
          { name: 'Zed', command: 'zed2', args: '{path}', enabled: true },
        ],
      }),
    );

    assert.equal(res.status, 200);
    assert.deepEqual(
      JSON.parse(res.body).config.editors.map((editor) => editor.id),
      ['zed', 'zed-2'],
    );
  });

  test('a duplicate id is refused with 400 VALIDATION_ERROR naming the field', async () => {
    const res = await putConfig(
      baseConfig({
        editors: [
          { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
          { id: 'vscode', name: 'Other', command: 'other', args: '{path}', enabled: true },
        ],
      }),
    );

    assert.equal(res.status, 400);
    const error = errorOf(res);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /editors\[1\]\.id/);
  });

  test('an id that breaks ^[a-z0-9-]{1,40}$ is refused with 400 naming the field', async () => {
    for (const id of ['VS Code', 'vs_code', '', 'a'.repeat(41)]) {
      const res = await putConfig(
        baseConfig({ editors: [{ id, name: 'VS Code', command: 'code', args: '{path}', enabled: true }] }),
      );

      assert.equal(res.status, 400, `id ${JSON.stringify(id)}`);
      const error = errorOf(res);
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, /editors\[0\]\.id/);
    }
  });

  test('an empty name or command is refused with 400 naming the field', async () => {
    const cases = [
      [{ name: '', command: 'code', args: '{path}' }, /editors\[0\]\.name/],
      [{ name: '   ', command: 'code', args: '{path}' }, /editors\[0\]\.name/],
      [{ name: 'VS Code', command: '', args: '{path}' }, /editors\[0\]\.command/],
    ];

    for (const [editor, field] of cases) {
      const res = await putConfig(baseConfig({ editors: [{ id: 'vscode', ...editor, enabled: true }] }));

      assert.equal(res.status, 400, JSON.stringify(editor));
      const error = errorOf(res);
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, field);
    }
  });

  test('args without {path} are refused with 400 naming the field', async () => {
    const res = await putConfig(
      baseConfig({ editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '--new-window', enabled: true }] }),
    );

    assert.equal(res.status, 400);
    const error = errorOf(res);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /editors\[0\]\.args/);
  });

  test('one bad entry refuses the whole save and leaves config.json byte-identical', async () => {
    // A good first entry and a broken second one: the good one must not reach
    // disk either (TECH_SPEC §4.3: write only after every rule passed).
    await putConfig(baseConfig({ editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true }] }));
    const pristine = await readFile(configFile);

    const res = await putConfig(
      baseConfig({
        editors: [
          { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
          { name: 'Broken', command: 'broken', args: '--no-path', enabled: true },
        ],
      }),
    );

    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'VALIDATION_ERROR');
    assert.deepEqual(await readFile(configFile), pristine);
  });

  test('a foreign Origin is still rejected before any validation happens', async () => {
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
});
