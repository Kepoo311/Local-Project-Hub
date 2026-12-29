import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createManualProjectService } from '../server/manualProjects.js';
import { createProjectService } from '../server/scanner.js';
import { createMetaService } from '../server/metaService.js';
import { createStore } from '../server/store.js';

// manualLocalProjects is written by two operations that share one read-modify-
// write chain with patchMeta (TECH_SPEC §4.2/§4.3): every assertion here reads
// projects-meta.json back, because the file is what the next scan sees.
async function tempStore(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-manual-meta-'));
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

const MANUAL = 'C:\\Lainnya\\Tugas-Akhir-SO';
const OTHER = 'C:\\Lainnya\\Arsip';

test('adding a manual folder appends it and leaves hiddenPaths and items untouched', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: { 'C:\\laragon\\www\\Contoh': { pinned: true, mode: 'local', tags: ['kuliah'] } },
  });
  const meta = createMetaService({ store });

  const result = await meta.addManualProject({ path: MANUAL });

  assert.deepEqual(result.meta.manualLocalProjects, [MANUAL]);
  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.manualLocalProjects, [MANUAL]);
  // The two other lists are the file's own, byte for byte.
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\laragon\\www\\Old']);
  assert.deepEqual(onDisk.items, { 'C:\\laragon\\www\\Contoh': { pinned: true, mode: 'local', tags: ['kuliah'] } });
});

test('a trailing separator is dropped before the path is stored', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  await meta.addManualProject({ path: `${MANUAL}\\` });

  assert.deepEqual((await readDisk(dataDir)).manualLocalProjects, [MANUAL]);
});

test('adding the same folder again in another case keeps the stored spelling and writes nothing', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [MANUAL], hiddenPaths: [], items: {} });
  const original = await readFile(metaFile, 'utf8');
  const meta = createMetaService({ store });

  const result = await meta.addManualProject({ path: MANUAL.toLowerCase() });

  assert.deepEqual(result.meta.manualLocalProjects, [MANUAL]);
  assert.equal(result.added, false);
  assert.equal(await readFile(metaFile, 'utf8'), original);
});

test('removing a manual folder drops it by pathKey and keeps every other entry', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: [MANUAL, OTHER],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: { 'C:\\laragon\\www\\Contoh': { note: 'tetap' } },
  });
  const meta = createMetaService({ store });

  const result = await meta.removeManualProject({ path: MANUAL.toUpperCase() });

  assert.equal(result.removed, true);
  assert.deepEqual(result.meta.manualLocalProjects, [OTHER]);
  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.manualLocalProjects, [OTHER]);
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\laragon\\www\\Old']);
  assert.deepEqual(onDisk.items, { 'C:\\laragon\\www\\Contoh': { note: 'tetap' } });
});

test('removing a path that is not a manual folder answers removed: false and leaves the file alone', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [MANUAL], hiddenPaths: [OTHER], items: {} });
  const original = await readFile(metaFile, 'utf8');
  const meta = createMetaService({ store });

  const result = await meta.removeManualProject({ path: OTHER });

  assert.equal(result.removed, false);
  assert.deepEqual(result.meta.manualLocalProjects, [MANUAL]);
  assert.equal(await readFile(metaFile, 'utf8'), original);
});

test('add and remove refuse a path that is not an absolute folder path', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const value of [undefined, '', '   ', 42, null, 'relatif\\folder']) {
    for (const call of [() => meta.addManualProject({ path: value }), () => meta.removeManualProject({ path: value })]) {
      await assert.rejects(call, (error) => {
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.httpStatus, 400);
        assert.match(error.message, /path/);
        return true;
      });
    }
  }

  // Nothing was written by any of the refused calls.
  await assert.rejects(() => readFile(metaFile, 'utf8'), /ENOENT/);
  assert.deepEqual((await meta.readMeta()).manualLocalProjects, []);
  assert.ok(dataDir);
});

test('a concurrent add and patchMeta both land in the file', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  await Promise.all([
    meta.addManualProject({ path: MANUAL }),
    meta.patchMeta({ path: OTHER, changes: { pinned: true, tags: ['arsip'] } }),
    meta.addManualProject({ path: OTHER }),
  ]);

  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.manualLocalProjects, [MANUAL, OTHER]);
  assert.equal(onDisk.items[OTHER].pinned, true);
  assert.deepEqual(onDisk.items[OTHER].tags, ['arsip']);
  await assert.rejects(() => readFile(`${path.join(dataDir, 'projects-meta.json')}.tmp`, 'utf8'), /ENOENT/);
});

test('a corrupt projects-meta.json is never overwritten and add and remove reject CONFIG_INVALID', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  const corrupt = '{"manualLocalProjects": [ oops';
  await mkdir(dataDir, { recursive: true });
  await writeFile(metaFile, corrupt, 'utf8');
  const meta = createMetaService({ store });

  for (const call of [() => meta.addManualProject({ path: MANUAL }), () => meta.removeManualProject({ path: MANUAL })]) {
    await assert.rejects(call, (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.equal(error.httpStatus, 500);
      return true;
    });
  }

  assert.equal(await readFile(metaFile, 'utf8'), corrupt);
});

// The routes only validate the shape of the body; the path rules and the
// duplicate check live in manualProjects.js, so they are exercised here with an
// injected stat instead of a real folder.
test('a path already in manualLocalProjects answers ALREADY_EXISTS without writing', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [MANUAL], hiddenPaths: [], items: {} });
  const original = await readFile(metaFile, 'utf8');
  const projectService = createProjectService({ store });
  const service = createManualProjectService({
    projectService,
    stat: async () => ({ isDirectory: () => true }),
  });

  await assert.rejects(
    () => service.add({ path: MANUAL.toUpperCase() }),
    (error) => {
      assert.equal(error.code, 'ALREADY_EXISTS');
      assert.equal(error.httpStatus, 409);
      return true;
    },
  );
  assert.equal(await readFile(metaFile, 'utf8'), original);
});

test('a path already in hiddenPaths answers ALREADY_EXISTS without writing', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [MANUAL], items: {} });
  const original = await readFile(metaFile, 'utf8');
  const projectService = createProjectService({ store });
  const service = createManualProjectService({
    projectService,
    stat: async () => ({ isDirectory: () => true }),
  });

  await assert.rejects(
    () => service.add({ path: MANUAL }),
    (error) => {
      assert.equal(error.code, 'ALREADY_EXISTS');
      assert.equal(error.httpStatus, 409);
      assert.match(error.message, /hidden/i);
      return true;
    },
  );
  assert.equal(await readFile(metaFile, 'utf8'), original);
});

test('a folder that cannot be read answers PATH_NOT_READABLE', async (t) => {
  const { store } = await tempStore(t);
  const projectService = createProjectService({ store });
  const service = createManualProjectService({
    projectService,
    stat: async () => {
      const error = new Error('denied');
      error.code = 'EACCES';
      throw error;
    },
  });

  await assert.rejects(
    () => service.add({ path: MANUAL }),
    (error) => {
      assert.equal(error.code, 'PATH_NOT_READABLE');
      assert.equal(error.httpStatus, 403);
      return true;
    },
  );
});

test('removing a path that is not in manualLocalProjects answers PROJECT_NOT_FOUND', async (t) => {
  const { store } = await tempStore(t);
  const projectService = createProjectService({ store });
  const service = createManualProjectService({ projectService });

  await assert.rejects(
    () => service.remove({ path: MANUAL }),
    (error) => {
      assert.equal(error.code, 'PROJECT_NOT_FOUND');
      assert.equal(error.httpStatus, 404);
      return true;
    },
  );
});

test('a store that cannot write metadata refuses with CONFIG_INVALID', async (t) => {
  const { dataDir } = await tempStore(t);
  const meta = createMetaService({ store: { readMeta: async () => ({ manualLocalProjects: [], hiddenPaths: [], items: {} }) } });

  for (const call of [() => meta.addManualProject({ path: MANUAL }), () => meta.removeManualProject({ path: MANUAL })]) {
    await assert.rejects(call, (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.equal(error.httpStatus, 500);
      return true;
    });
  }

  assert.ok(dataDir);
});
