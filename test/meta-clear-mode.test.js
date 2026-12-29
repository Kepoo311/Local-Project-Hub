import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createMetaService } from '../server/metaService.js';
import { pathKey } from '../server/paths.js';
import { createStore } from '../server/store.js';

// Removing `mode: "local"` is the only metadata change Convert to Git Repo
// makes (TECH_SPEC §4.2, ticket 04 notes). It lives next to patchMeta so it
// shares the one read-modify-write chain, and every test reads
// projects-meta.json back because the file is the contract.
async function tempStore(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-meta-mode-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  return {
    dataDir,
    metaFile: path.join(dataDir, 'projects-meta.json'),
    store: createStore({ dataDir, defaultConfig: { gitRoots: [], localRoots: [] } }),
  };
}

async function seedMeta(dataDir, value) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'projects-meta.json'), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function readDisk(dataDir) {
  return JSON.parse(await readFile(path.join(dataDir, 'projects-meta.json'), 'utf8'));
}

const CONTOR = 'C:\\Laragon\\www\\Contoh';
const OTHER = 'C:\\Laragon\\www\\Lain';

test('clearModeLocal removes mode and keeps pin, tags, note and localStatus', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: ['C:\\Tugas\\Akhir'],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: {
      [CONTOR]: {
        pinned: true,
        mode: 'local',
        localStatus: 'Done',
        tags: ['kuliah', 'php'],
        note: 'Sudah dikumpul',
      },
      [OTHER]: { mode: 'local', pinned: false },
    },
  });
  const meta = createMetaService({ store });

  const result = await meta.clearModeLocal({ path: CONTOR });

  assert.equal(result.cleared, true);
  const item = result.meta.items[pathKey(CONTOR)];
  assert.equal(item.mode, null);
  assert.equal(item.pinned, true);
  assert.deepEqual(item.tags, ['kuliah', 'php']);
  assert.equal(item.note, 'Sudah dikumpul');
  assert.equal(item.localStatus, 'Done');

  const onDisk = await readDisk(dataDir);
  assert.equal(Object.hasOwn(onDisk.items[CONTOR], 'mode'), false);
  assert.equal(onDisk.items[CONTOR].pinned, true);
  assert.equal(onDisk.items[CONTOR].localStatus, 'Done');
  assert.deepEqual(onDisk.items[CONTOR].tags, ['kuliah', 'php']);
  assert.equal(onDisk.items[CONTOR].note, 'Sudah dikumpul');
  // The other item, the manual list and the hidden list are copied untouched.
  assert.deepEqual(onDisk.items[OTHER], { mode: 'local', pinned: false });
  assert.deepEqual(onDisk.manualLocalProjects, ['C:\\Tugas\\Akhir']);
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\laragon\\www\\Old']);
});

test('the item stays on disk even when mode was its only field', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { mode: 'local' } } });
  const meta = createMetaService({ store });

  const result = await meta.clearModeLocal({ path: CONTOR });

  assert.equal(result.cleared, true);
  const onDisk = await readDisk(dataDir);
  assert.equal(Object.hasOwn(onDisk.items, CONTOR), true, 'the item survives the project changing type');
  assert.equal(Object.hasOwn(onDisk.items[CONTOR], 'mode'), false);
  // The read side answers the §4.2 defaults for the remaining fields.
  assert.deepEqual(result.meta.items[pathKey(CONTOR)], {
    pinned: false,
    tags: [],
    note: '',
    mode: null,
    localStatus: 'In Progress',
  });
});

test('no item, an unknown path or a non-local mode writes nothing and answers cleared false', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const original = { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { pinned: true } } };
  await seedMeta(dataDir, original);
  const meta = createMetaService({ store });

  const others = [CONTOR, 'C:\\Proyek\\TanpaItem'];
  for (const target of others) {
    const result = await meta.clearModeLocal({ path: target });
    assert.equal(result.cleared, false);
  }

  assert.deepEqual(await readDisk(dataDir), original);
});

test('a path in another letter case clears the same item and keeps the stored spelling', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { mode: 'local', pinned: true } } });
  const meta = createMetaService({ store });

  const result = await meta.clearModeLocal({ path: `${CONTOR.toUpperCase()}\\` });

  assert.equal(result.cleared, true);
  const onDisk = await readDisk(dataDir);
  assert.deepEqual(Object.keys(onDisk.items), [CONTOR]);
  assert.equal(Object.hasOwn(onDisk.items[CONTOR], 'mode'), false);
  assert.equal(onDisk.items[CONTOR].pinned, true);
});

test('clearModeLocal is refused with VALIDATION_ERROR for a relative or blank path', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const value of [undefined, '', '   ', 42, 'relatif\\folder']) {
    await assert.rejects(
      () => meta.clearModeLocal({ path: value }),
      (error) => {
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.httpStatus, 400);
        assert.match(error.message, /path/);
        return true;
      },
    );
  }
});

test('clearModeLocal shares the write chain with patchMeta so both changes land', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { mode: 'local' } } });
  const meta = createMetaService({ store });

  await Promise.all([
    meta.clearModeLocal({ path: CONTOR }),
    meta.patchMeta({ path: CONTOR, changes: { pinned: true, note: 'tetap' } }),
    meta.patchMeta({ path: OTHER, changes: { tags: ['lain'] } }),
  ]);

  const onDisk = await readDisk(dataDir);
  // A patch rewrites the item in its normalized form, so `mode` may come back
  // as the default null; what matters is it is no longer "local".
  assert.notEqual(onDisk.items[CONTOR].mode, 'local');
  assert.equal(onDisk.items[CONTOR].pinned, true);
  assert.equal(onDisk.items[CONTOR].note, 'tetap');
  assert.deepEqual(onDisk.items[OTHER].tags, ['lain']);
});
