import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { createStore, resolveDataDir } from '../server/store.js';

// Hermes points TMPDIR at its own scratch dir; os.tmpdir() already honours it,
// so the fallback keeps working on a plain Windows shell.
const tmpRoot = os.tmpdir();
const created = [];

const repoRoot = path.join('C:', 'Apps', 'local-project-hub');

const exampleConfig = {
  port: 4173,
  gitRoots: [],
  localRoots: [],
  maxDepth: 2,
  ignoredFolders: ['node_modules'],
  editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true }],
};

async function makeDataDir() {
  const dir = await mkdtemp(path.join(tmpRoot, 'hub-store-'));
  created.push(dir);
  return dir;
}

function makeStore(dataDir) {
  return createStore({ dataDir, defaultConfig: exampleConfig });
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('resolveDataDir uses the repo root for the daily app', () => {
  assert.equal(resolveDataDir({ repoRoot, env: {} }), path.resolve(repoRoot));
});

test('resolveDataDir uses sandbox/.data in sandbox mode', () => {
  assert.equal(
    resolveDataDir({ repoRoot, sandbox: true, env: {} }),
    path.join(path.resolve(repoRoot), 'sandbox', '.data'),
  );
});

test('resolveDataDir honours HUB_DATA_DIR', () => {
  assert.equal(
    resolveDataDir({ repoRoot, env: { HUB_DATA_DIR: 'C:\\Temp\\hub-data' } }),
    path.resolve('C:\\Temp\\hub-data'),
  );
});

test('resolveDataDir lets HUB_DATA_DIR win over sandbox mode', () => {
  // An explicit override is the only way a user or a test can pin the data
  // directory, so it has to beat the development flag.
  assert.equal(
    resolveDataDir({ repoRoot, sandbox: true, env: { HUB_DATA_DIR: 'C:\\Temp\\hub-data' } }),
    path.resolve('C:\\Temp\\hub-data'),
  );
});

test('resolveDataDir ignores a blank HUB_DATA_DIR', () => {
  assert.equal(resolveDataDir({ repoRoot, env: { HUB_DATA_DIR: '   ' } }), path.resolve(repoRoot));
});

test('readConfig creates config.json with empty root lists when it is missing', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);

  const config = await store.readConfig();

  assert.deepEqual(config.gitRoots, []);
  assert.deepEqual(config.localRoots, []);
  assert.equal(config.port, 4173);

  const onDisk = JSON.parse(await readFile(path.join(dataDir, 'config.json'), 'utf8'));
  assert.deepEqual(onDisk.gitRoots, []);
  assert.deepEqual(onDisk.localRoots, []);
  assert.deepEqual(onDisk.editors, exampleConfig.editors);
});

test('readConfig returns the existing file untouched instead of re-creating it', async () => {
  const dataDir = await makeDataDir();
  const stored = { ...exampleConfig, port: 5555, gitRoots: ['C:\\Work'] };
  await writeFile(path.join(dataDir, 'config.json'), JSON.stringify(stored));

  const config = await makeStore(dataDir).readConfig();

  assert.equal(config.port, 5555);
  assert.deepEqual(config.gitRoots, ['C:\\Work']);
});

test('writeConfig refuses to replace a file it could not parse', async () => {
  // TECH_SPEC §4.3: invalid JSON is never overwritten — it may be the user's
  // only copy of their settings.
  const dataDir = await makeDataDir();
  const corrupt = '{"port": 4173, "gitRoots": [ oops';
  const target = path.join(dataDir, 'config.json');
  await writeFile(target, corrupt);

  await assert.rejects(
    () => makeStore(dataDir).writeConfig({ ...exampleConfig, port: 4400 }),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.match(error.message, /config\.json/);
      return true;
    },
  );

  assert.equal(await readFile(target, 'utf8'), corrupt);
});

test('readConfig on corrupt JSON replies CONFIG_INVALID and leaves the bytes alone', async () => {
  const dataDir = await makeDataDir();
  const corrupt = '{"port": 4173, "gitRoots": [ oops';
  const target = path.join(dataDir, 'config.json');
  await writeFile(target, corrupt);

  await assert.rejects(
    () => makeStore(dataDir).readConfig(),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.match(error.message, /config\.json/);
      return true;
    },
  );

  assert.equal(await readFile(target, 'utf8'), corrupt);
});

test('writeConfig swaps a temp file into place and leaves no temp file', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);
  const target = path.join(dataDir, 'config.json');
  const temp = `${target}.tmp`;

  // Watch the directory so the test fails if the write ever goes straight to
  // the target: the temp file has to exist, and the target has to be renamed
  // into place rather than truncated and rewritten (TECH_SPEC §4.3).
  const seen = [];
  // No 'ready' wait: it never fires on Windows, and events already queue up
  // before the first await.
  const watcher = watch(dataDir, (_event, name) => {
    if (name === 'config.json.tmp' || name === 'config.json') seen.push(String(name));
  });

  try {
    await store.writeConfig({ ...exampleConfig, port: 4400 });
    // Let the filesystem deliver the rename events before closing the watcher.
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    watcher.close();
  }

  const onDisk = JSON.parse(await readFile(target, 'utf8'));
  assert.equal(onDisk.port, 4400);
  assert.ok(seen.includes('config.json.tmp'), `expected a temp write, saw ${JSON.stringify(seen)}`);
  assert.ok(seen.includes('config.json'), `expected the rename target, saw ${JSON.stringify(seen)}`);
  await assert.rejects(() => readFile(temp, 'utf8'), /ENOENT/);
});

test('writeConfig removes its temp file when the swap fails', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);
  // A directory where the config file should go makes rename() fail.
  await mkdir(path.join(dataDir, 'config.json'));

  await assert.rejects(() => store.writeConfig({ ...exampleConfig, port: 4400 }));

  await assert.rejects(() => readFile(path.join(dataDir, 'config.json.tmp'), 'utf8'), /ENOENT/);
});

test('concurrent writeConfig calls serialise and the last one wins', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);

  // Each payload is large enough that an interleaved temp write would produce
  // a file that cannot be parsed back.
  const payloads = Array.from({ length: 20 }, (_, index) => ({
    ...exampleConfig,
    port: 1024 + index,
    ignoredFolders: Array.from({ length: 200 }, (_, item) => `folder-${index}-${item}`),
  }));

  await Promise.all(payloads.map((payload) => store.writeConfig(payload)));

  const raw = await readFile(path.join(dataDir, 'config.json'), 'utf8');
  const onDisk = JSON.parse(raw);

  assert.deepEqual(onDisk, payloads.at(-1));
  await assert.rejects(() => readFile(path.join(dataDir, 'config.json.tmp'), 'utf8'), /ENOENT/);
});

const exampleMeta = {
  manualLocalProjects: [],
  hiddenPaths: [],
  items: { 'C:\\Laragon\\www\\Contoh': { pinned: true, tags: ['kuliah'], note: 'Sudah dikumpul', mode: null, localStatus: 'Done' } },
};

test('writeMeta swaps a temp file into place and leaves no temp file', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);
  const target = path.join(dataDir, 'projects-meta.json');
  const temp = `${target}.tmp`;

  const seen = [];
  const watcher = watch(dataDir, (_event, name) => {
    if (name === 'projects-meta.json.tmp' || name === 'projects-meta.json') seen.push(String(name));
  });

  try {
    await store.writeMeta(exampleMeta);
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    watcher.close();
  }

  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), exampleMeta);
  assert.ok(seen.includes('projects-meta.json.tmp'), `expected a temp write, saw ${JSON.stringify(seen)}`);
  assert.ok(seen.includes('projects-meta.json'), `expected the rename target, saw ${JSON.stringify(seen)}`);
  await assert.rejects(() => readFile(temp, 'utf8'), /ENOENT/);
});

test('writeMeta refuses to replace a metadata file it could not parse', async () => {
  const dataDir = await makeDataDir();
  const corrupt = '{"manualLocalProjects": [ oops';
  const target = path.join(dataDir, 'projects-meta.json');
  await writeFile(target, corrupt);

  await assert.rejects(
    () => makeStore(dataDir).writeMeta(exampleMeta),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.match(error.message, /projects-meta\.json/);
      return true;
    },
  );

  assert.equal(await readFile(target, 'utf8'), corrupt);
});

test('concurrent writeMeta calls serialise and the last one wins', async () => {
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);
  const payloads = Array.from({ length: 20 }, (_, index) => ({
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      [`C:\\Proyek\\p-${index}`]: {
        pinned: index % 2 === 0,
        tags: Array.from({ length: 10 }, (_, tag) => `tag-${index}-${tag}`),
        note: `catatan-${index}-${'x'.repeat(200)}`,
        mode: null,
        localStatus: 'In Progress',
      },
    },
  }));

  await Promise.all(payloads.map((payload) => store.writeMeta(payload)));

  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'projects-meta.json'), 'utf8')), payloads.at(-1));
  await assert.rejects(() => readFile(path.join(dataDir, 'projects-meta.json.tmp'), 'utf8'), /ENOENT/);
});

test('writeConfig and writeMeta run together without touching each other', async () => {
  // The queue is per file (TECH_SPEC §4.3), so one save never serialises the
  // other: both files end up with exactly their own payload.
  const dataDir = await makeDataDir();
  const store = makeStore(dataDir);

  await Promise.all([
    store.writeConfig({ ...exampleConfig, port: 4400 }),
    store.writeMeta(exampleMeta),
  ]);

  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'config.json'), 'utf8')).port, 4400);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'projects-meta.json'), 'utf8')), exampleMeta);
});
