import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// Raw requests are needed wherever the Host header or the exact bytes of the
// body matter; fetch() rewrites both.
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

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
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
let server;
let port;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-cfgapi-'));
  dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(baseConfig(), null, 2)}\n`);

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

describe('GET /api/fs/dirs over HTTP', () => {
  test('without path it answers the drives and home, as folders only', async () => {
    const res = await rawRequest(port, { path: '/api/fs/dirs' });

    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.deepEqual(Object.keys(body).sort(), ['dirs', 'parent', 'path']);
    assert.equal(body.path, null);
    assert.ok(body.dirs.length >= 1);
    for (const dir of body.dirs) {
      assert.deepEqual(Object.keys(dir).sort(), ['name', 'path']);
    }
  });

  test('with path it answers sorted subfolders', async () => {
    const tree = path.join(root, 'tree');
    for (const name of ['two', 'one', 'Three']) await mkdir(path.join(tree, name), { recursive: true });
    await writeFile(path.join(tree, 'readme.md'), 'x');

    const res = await rawRequest(port, { path: `/api/fs/dirs?path=${encodeURIComponent(tree)}` });

    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.deepEqual(
      body.dirs.map((dir) => dir.name),
      ['one', 'Three', 'two'],
    );
    assert.equal(body.path, path.resolve(tree));
    assert.equal(body.parent, path.dirname(path.resolve(tree)));
  });

  test('a missing folder answers 404 PATH_NOT_FOUND', async () => {
    const res = await rawRequest(port, {
      path: `/api/fs/dirs?path=${encodeURIComponent(path.join(root, 'nope'))}`,
    });

    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error.code, 'PATH_NOT_FOUND');
  });

  test('a relative path answers 400 VALIDATION_ERROR', async () => {
    const res = await rawRequest(port, { path: '/api/fs/dirs?path=relative' });

    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error.code, 'VALIDATION_ERROR');
  });

  test('a foreign Origin is still rejected', async () => {
    const res = await rawRequest(port, {
      path: '/api/fs/dirs',
      headers: { Origin: 'http://evil.test' },
    });

    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, 'FORBIDDEN_ORIGIN');
  });
});

describe('GET /api/config', () => {
  test('answers the stored config', async () => {
    const res = await rawRequest(port, { path: '/api/config' });

    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.config.port, 4173);
    assert.deepEqual(body.config.gitRoots, []);
    assert.equal(body.config.editors[0].id, 'vscode');
  });
});

describe('PUT /api/config', () => {
  function putConfig(body, { contentType = 'application/json' } = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    return rawRequest(port, {
      method: 'PUT',
      path: '/api/config',
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
  }

  test('saves a valid config and answers it back', async () => {
    const res = await putConfig(baseConfig({ maxDepth: 3 }));

    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).config.maxDepth, 3);
  });

  test('rejects a request that is not application/json with VALIDATION_ERROR', async () => {
    const res = await putConfig(baseConfig(), { contentType: 'text/plain' });

    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error.code, 'VALIDATION_ERROR');
  });

  test('rejects an invalid port with 400 VALIDATION_ERROR', async () => {
    const res = await putConfig(baseConfig({ port: 80 }));

    assert.equal(res.status, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.match(body.error.message, /port/);
  });

  test('rejects maxDepth outside 1-5', async () => {
    const res = await putConfig(baseConfig({ maxDepth: 9 }));

    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error.code, 'VALIDATION_ERROR');
  });

  test('rejects an editor args without {path}', async () => {
    const res = await putConfig(
      baseConfig({ editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '--new-window' }] }),
    );

    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error.code, 'VALIDATION_ERROR');
  });

  test('rejects an editor id that breaks the pattern', async () => {
    const res = await putConfig(
      baseConfig({ editors: [{ id: 'VS Code', name: 'VS Code', command: 'code', args: '{path}' }] }),
    );

    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error.code, 'VALIDATION_ERROR');
  });

  test('a refused save leaves config.json untouched', async () => {
    await putConfig(baseConfig({ port: 1 }));

    const onDisk = JSON.parse(await readFile(path.join(dataDir, 'config.json'), 'utf8'));
    assert.equal(onDisk.port, 4173);
  });
});

describe('a saved config is picked up without a restart', () => {
  let repoPath;
  let projectsRoot;

  before(async () => {
    projectsRoot = path.join(root, 'projects');
    repoPath = path.join(projectsRoot, 'repo-live');
    await mkdir(repoPath, { recursive: true });
    git(repoPath, ['init', '-q', '-b', 'main']);
    git(repoPath, ['config', '--local', 'user.name', 'Config Test']);
    git(repoPath, ['config', '--local', 'user.email', 'config@example.invalid']);
    await writeFile(path.join(repoPath, 'README.md'), '# live\n');
    git(repoPath, ['add', '-A']);
    git(repoPath, ['commit', '-q', '-m', 'live fixture']);
  });

  test('the scan cache is dropped so the next GET /api/projects sees the new root', async () => {
    // Prime the cache while no roots are configured.
    const before = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
    assert.equal(before.projects.length, 0);

    const saved = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseConfig({ gitRoots: [projectsRoot] })),
    });
    assert.equal(saved.status, 200);

    const afterSave = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
    assert.equal(afterSave.projects.length, 1);
    assert.equal(afterSave.projects[0].path, repoPath);
  });

  test('a folder saved twice is not listed twice', async () => {
    await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        baseConfig({ gitRoots: [projectsRoot, projectsRoot.toUpperCase()], localRoots: [] }),
      ),
    });

    const config = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
    assert.deepEqual(config.config.gitRoots, [projectsRoot]);
  });

  test('one folder chosen for both Git and non-Git stays in both root lists', async () => {
    // The picker's default is both boxes ticked, so the same folder reaching
    // both lists is the normal path, not a duplicate to collapse (§5.1).
    await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        baseConfig({ gitRoots: [projectsRoot], localRoots: [projectsRoot] }),
      ),
    });

    const config = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
    assert.deepEqual(config.config.gitRoots, [projectsRoot]);
    assert.deepEqual(config.config.localRoots, [projectsRoot]);
  });

  test('a folder watched for both kinds shows its repos and its non-Git folders', async () => {
    // The exact flow the picker now produces: one folder, both boxes ticked.
    // It must yield the Git repo AND the plain folder beneath it (§5.1).
    const plainFolder = path.join(projectsRoot, 'notes');
    await mkdir(plainFolder, { recursive: true });
    await writeFile(path.join(plainFolder, 'index.html'), '<!doctype html><title>notes</title>');

    await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseConfig({ gitRoots: [projectsRoot], localRoots: [projectsRoot] })),
    });

    const scanned = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
    const paths = scanned.projects.map((project) => project.path);

    assert.ok(paths.includes(repoPath), 'the Git repo is missing');
    assert.ok(paths.includes(plainFolder), 'the non-Git folder beneath the same root is missing');
    assert.equal(scanned.projects.find((p) => p.path === plainFolder).type, 'local');
    assert.equal(scanned.projects.find((p) => p.path === repoPath).type, 'git');
  });

  test('the saved config survives a server restart', async () => {
    // Pin the roots this test asserts on; earlier tests in the suite leave
    // their own roots saved and the restart reads whatever is on disk.
    await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseConfig({ gitRoots: [projectsRoot] })),
    });

    const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
    const restarted = await startServer({ port: 0, store });

    try {
      const res = await fetch(`http://127.0.0.1:${restarted.address().port}/api/config`);
      const body = await res.json();
      assert.deepEqual(body.config.gitRoots, [projectsRoot]);

      const projects = await (
        await fetch(`http://127.0.0.1:${restarted.address().port}/api/projects`)
      ).json();
      assert.equal(projects.projects.length, 1);
    } finally {
      await new Promise((resolve) => {
        restarted.closeAllConnections?.();
        restarted.close(resolve);
      });
    }
  });
});

describe('a corrupt config.json during a running server', () => {
  test('GET /api/config answers CONFIG_INVALID naming the file, not a generic 500', async () => {
    // TECH_SPEC §4.3: invalid JSON must reply CONFIG_INVALID and name the file,
    // so the user knows which file to fix.
    const target = path.join(dataDir, 'config.json');
    const pristine = await readFile(target, 'utf8');
    await writeFile(target, '{"port": 4173, "gitRoots": [ oops');

    try {
      const res = await rawRequest(port, { path: '/api/config' });

      assert.equal(res.status, 500);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'CONFIG_INVALID');
      assert.match(body.error.message, /config\.json/);
    } finally {
      await writeFile(target, pristine);
    }
  });

  test('PUT /api/config refuses to overwrite a corrupt file', async () => {
    const target = path.join(dataDir, 'config.json');
    const corrupt = '{"port": 4173, "gitRoots": [ oops';
    await writeFile(target, corrupt);

    const res = await rawRequest(port, {
      method: 'PUT',
      path: '/api/config',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseConfig()),
    });

    assert.equal(res.status, 500);
    assert.equal(JSON.parse(res.body).error.code, 'CONFIG_INVALID');
    assert.equal(await readFile(target, 'utf8'), corrupt);
  });
});

describe('unknown /api routes', () => {
  test('still answer JSON 404 even with a PUT to a near-miss path', async () => {
    const res = await rawRequest(port, {
      method: 'PUT',
      path: '/api/config/extra',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });

    assert.equal(res.status, 404);
    assert.equal(JSON.parse(res.body).error.code, 'NOT_FOUND');
  });
});
