import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { bootstrap, resolvePort } from '../server/index.js';

const created = [];

async function makeDataDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hub-boot-'));
  created.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('bootstrap writes config.json into HUB_DATA_DIR when it is missing', async () => {
  const dataDir = await makeDataDir();

  const { config, store } = await bootstrap({ env: { HUB_DATA_DIR: dataDir } });

  assert.equal(store.dataDir, path.resolve(dataDir));
  assert.deepEqual(config.gitRoots, []);
  assert.deepEqual(config.localRoots, []);
  assert.equal(config.port, 4173);

  const onDisk = JSON.parse(await readFile(path.join(dataDir, 'config.json'), 'utf8'));
  assert.deepEqual(onDisk.gitRoots, []);
  assert.deepEqual(onDisk.localRoots, []);
});

test('bootstrap refuses a corrupt config.json and leaves it byte-identical', async () => {
  const dataDir = await makeDataDir();
  const corrupt = '{\n  "port": 4173,\n  "gitRoots": [\n';
  await writeFile(path.join(dataDir, 'config.json'), corrupt);

  await assert.rejects(
    () => bootstrap({ env: { HUB_DATA_DIR: dataDir } }),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.match(error.message, /config\.json/);
      return true;
    },
  );

  assert.equal(await readFile(path.join(dataDir, 'config.json'), 'utf8'), corrupt);
});

test('resolvePort prefers the configured port outside sandbox mode', () => {
  assert.equal(resolvePort({ sandbox: false, config: { port: 5000 } }), 5000);
  assert.equal(resolvePort({ sandbox: false, config: null }), 4173);
  // Sandbox mode keeps its own fixed port so dev never collides with the daily
  // app, whatever the config says.
  assert.equal(resolvePort({ sandbox: true, config: { port: 5000 } }), 4174);
});
