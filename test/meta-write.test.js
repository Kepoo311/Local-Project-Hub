import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  createMetaService,
  MAX_NOTE_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
} from '../server/metaService.js';
import { pathKey } from '../server/paths.js';
import { createStore } from '../server/store.js';

// A real store over a temp data dir: the write path is only as good as the file
// it leaves behind, so every assertion reads projects-meta.json back
// (TECH_SPEC §4.2/§4.3).
async function tempStore(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-meta-write-'));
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

function isValidationError(error) {
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(error.httpStatus, 400);
  return true;
}

function assertValidationError(error, pattern) {
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(error.httpStatus, 400);
  assert.match(error.message, pattern);
  return true;
}

const CONTOR = 'C:\\Laragon\\www\\Contoh';

test('a partial patch keeps every field it was not asked to change', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: ['C:\\Tugas\\Akhir'],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: {
      [CONTOR]: { pinned: true, mode: 'local', localStatus: 'Review', tags: ['kuliah'], note: 'Sudah dikumpul' },
    },
  });
  const meta = createMetaService({ store });

  const first = await meta.patchMeta({ path: CONTOR, changes: { note: 'Catatan baru' } });
  assert.equal(first.item.note, 'Catatan baru');
  // Nothing else on the item moved, including the `mode` the API cannot set.
  assert.equal(first.item.pinned, true);
  assert.deepEqual(first.item.tags, ['kuliah']);
  assert.equal(first.item.localStatus, 'Review');
  assert.equal(first.item.mode, 'local');
  assert.equal(first.hidden, false);

  const second = await meta.patchMeta({ path: CONTOR, changes: { localStatus: 'Done' } });
  assert.equal(second.item.localStatus, 'Done');
  assert.equal(second.item.note, 'Catatan baru');
  assert.equal(second.item.pinned, true);
  assert.deepEqual(second.item.tags, ['kuliah']);

  const third = await meta.patchMeta({ path: CONTOR, changes: { pinned: false } });
  assert.equal(third.item.pinned, false);
  assert.equal(third.item.localStatus, 'Done');
  assert.equal(third.item.note, 'Catatan baru');

  const onDisk = await readDisk(dataDir);
  // The two lists the patch never mentioned are the file's own, byte for byte.
  assert.deepEqual(onDisk.manualLocalProjects, ['C:\\Tugas\\Akhir']);
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\laragon\\www\\Old']);
  assert.deepEqual(onDisk.items[CONTOR], {
    pinned: false,
    tags: ['kuliah'],
    note: 'Catatan baru',
    mode: 'local',
    localStatus: 'Done',
  });
});

test('a patch for a new path creates its item with the §4.2 defaults and keeps the others', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: ['C:\\Tugas\\Akhir'],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: { [CONTOR]: { mode: 'local', tags: ['php'] } },
  });
  const meta = createMetaService({ store });

  const result = await meta.patchMeta({ path: 'C:\\Proyek\\Baru', changes: { pinned: true } });

  assert.deepEqual(result.item, {
    pinned: true,
    tags: [],
    note: '',
    mode: null,
    localStatus: 'In Progress',
  });

  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.items['C:\\Proyek\\Baru'], result.item);
  // The untouched item keeps its `mode` and the exact bytes it had (TECH_SPEC
  // §4.2: all fields are optional in the file), and neither list was rewritten.
  assert.deepEqual(onDisk.items[CONTOR], { mode: 'local', tags: ['php'] });
  assert.deepEqual(onDisk.manualLocalProjects, ['C:\\Tugas\\Akhir']);
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\laragon\\www\\Old']);
});

test('tags are stored trimmed, lowercase and unique, up to the limits', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });
  const longest = 'a'.repeat(MAX_TAG_LENGTH);
  const ten = Array.from({ length: MAX_TAGS }, (_, index) => `tag-${index}`);

  const result = await meta.patchMeta({
    path: CONTOR,
    changes: { tags: ['  Kuliah  ', 'PHP', 'kuliah', 'php', ' React', longest] },
  });

  assert.deepEqual(result.item.tags, ['kuliah', 'php', 'react', longest]);

  // Exactly ten distinct tags and a 24-character tag are both inside §4.2.
  const atLimit = await meta.patchMeta({ path: CONTOR, changes: { tags: ten } });
  assert.deepEqual(atLimit.item.tags, ten);
  assert.deepEqual((await readDisk(dataDir)).items[CONTOR].tags, ten);
});

test('a tag longer than 24 characters is refused instead of being cut', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { tags: ['lama'] } } });
  const meta = createMetaService({ store });

  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { tags: ['a'.repeat(MAX_TAG_LENGTH + 1)] } }),
    (error) => assertValidationError(error, /24/),
  );

  // The refused patch did not touch the file: the old tag is still the only one.
  assert.deepEqual((await readDisk(dataDir)).items[CONTOR].tags, ['lama']);
});

test('more than ten distinct tags are refused', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });
  const eleven = Array.from({ length: MAX_TAGS + 1 }, (_, index) => `tag-${index}`);

  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { tags: eleven } }),
    (error) => assertValidationError(error, /10/),
  );
  await assert.rejects(() => readDisk(dataDir), /ENOENT/);
});

test('tags must be an array of non-empty strings', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const tags of ['satu', 42, null, ['satu', 42], ['satu', null], ['   '], ['']]) {
    await assert.rejects(
      () => meta.patchMeta({ path: CONTOR, changes: { tags } }),
      (error) => assertValidationError(error, /tags/),
    );
  }
});

test('a note longer than 2,000 characters is refused and exactly 2,000 is accepted', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { note: 'x'.repeat(MAX_NOTE_LENGTH + 1) } }),
    (error) => assertValidationError(error, /2000/),
  );
  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { note: 42 } }),
    (error) => assertValidationError(error, /note/),
  );

  const result = await meta.patchMeta({ path: CONTOR, changes: { note: 'x'.repeat(MAX_NOTE_LENGTH) } });
  assert.equal(result.item.note.length, MAX_NOTE_LENGTH);
});

test('localStatus must be one of the four statuses', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const localStatus of ['Selesai', 'in progress', 'Done ', 42, null]) {
    await assert.rejects(
      () => meta.patchMeta({ path: CONTOR, changes: { localStatus } }),
      (error) => assertValidationError(error, /localStatus/),
    );
  }

  for (const localStatus of ['In Progress', 'Review', 'Done', 'Archive']) {
    const result = await meta.patchMeta({ path: CONTOR, changes: { localStatus } });
    assert.equal(result.item.localStatus, localStatus);
  }
});

test('pinned and hidden must be booleans', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const value of ['yes', 1, 0, null, []]) {
    await assert.rejects(
      () => meta.patchMeta({ path: CONTOR, changes: { pinned: value } }),
      (error) => assertValidationError(error, /pinned/),
    );
    await assert.rejects(
      () => meta.patchMeta({ path: CONTOR, changes: { hidden: value } }),
      (error) => assertValidationError(error, /hidden/),
    );
  }
});

test('changes must be an object and path must be an absolute folder path', async (t) => {
  const { store } = await tempStore(t);
  const meta = createMetaService({ store });

  for (const changes of [null, 'pinned', [], 42, undefined]) {
    await assert.rejects(
      () => meta.patchMeta({ path: CONTOR, changes }),
      (error) => assertValidationError(error, /changes/),
    );
  }

  for (const value of [undefined, '', '   ', 42, 'relatif\\folder']) {
    await assert.rejects(
      () => meta.patchMeta({ path: value, changes: { pinned: true } }),
      (error) => assertValidationError(error, /path/),
    );
  }
});

test('a rejected patch leaves the file byte-for-byte as it was', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  const original = `${JSON.stringify({ manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { note: 'lama' } } }, null, 2)}\n`;
  await seedMeta(dataDir, JSON.parse(original));
  const meta = createMetaService({ store });

  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { pinned: true, localStatus: 'Selesai' } }),
    isValidationError,
  );

  assert.equal(await readFile(metaFile, 'utf8'), original);
});

test('a path in another letter case updates the same item and keeps the stored spelling', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { mode: 'local' } } });
  const meta = createMetaService({ store });

  await meta.patchMeta({ path: CONTOR.toUpperCase(), changes: { pinned: true } });
  const second = await meta.patchMeta({ path: 'c:\\laragon\\WWW\\contoh', changes: { tags: ['Kuliah'] } });

  assert.deepEqual(second.item.tags, ['kuliah']);
  assert.equal(second.item.pinned, true);
  assert.equal(second.item.mode, 'local');

  const onDisk = await readDisk(dataDir);
  assert.deepEqual(Object.keys(onDisk.items), [CONTOR]);
  assert.equal(onDisk.items[CONTOR].pinned, true);
  assert.deepEqual(onDisk.items[CONTOR].tags, ['kuliah']);
  // The read side keys items by pathKey, so the scan still finds it.
  const read = await meta.readMeta();
  assert.equal(read.items[pathKey(CONTOR)].pinned, true);
});

test('a new item is stored under the spelling the patch was sent with', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  await meta.patchMeta({ path: 'C:\\Proyek\\Baru\\', changes: { pinned: true } });
  await meta.patchMeta({ path: 'c:\\proyek\\baru', changes: { note: 'satu folder' } });

  const onDisk = await readDisk(dataDir);
  // One item, one key: the trailing separator is dropped and the case of the
  // first patch is the spelling the file keeps (TECH_SPEC §4.3).
  assert.deepEqual(Object.keys(onDisk.items), ['C:\\Proyek\\Baru']);
  assert.equal(onDisk.items['C:\\Proyek\\Baru'].note, 'satu folder');
});

test('hidden:true adds the path once and hidden:false removes it', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: ['C:\\Laragon\\www\\Old'],
    items: {},
  });
  const meta = createMetaService({ store });

  const hidden = await meta.patchMeta({ path: CONTOR, changes: { hidden: true } });
  assert.equal(hidden.hidden, true);
  // A second hide in another case does not add a twin.
  await meta.patchMeta({ path: CONTOR.toLowerCase(), changes: { hidden: true } });

  let onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\Laragon\\www\\Old', CONTOR]);

  const shown = await meta.patchMeta({ path: CONTOR.toUpperCase(), changes: { hidden: false } });
  assert.equal(shown.hidden, false);
  onDisk = await readDisk(dataDir);
  // The untouched entry keeps its own spelling; the removed one is gone.
  assert.deepEqual(onDisk.hiddenPaths, ['C:\\Laragon\\www\\Old']);
});

test('hiding keeps the spelling of a path that is already in hiddenPaths', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [CONTOR], items: {} });
  const meta = createMetaService({ store });

  const result = await meta.patchMeta({ path: CONTOR.toUpperCase(), changes: { hidden: true } });

  assert.equal(result.hidden, true);
  assert.deepEqual(result.meta.hiddenPaths, [CONTOR]);
  assert.deepEqual((await readDisk(dataDir)).hiddenPaths, [CONTOR]);
});

test('hidden can be changed in the same patch as the item fields', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  const result = await meta.patchMeta({ path: CONTOR, changes: { hidden: true, pinned: true } });

  assert.equal(result.hidden, true);
  assert.equal(result.item.pinned, true);
  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.hiddenPaths, [CONTOR]);
  assert.equal(onDisk.items[CONTOR].pinned, true);
});

test('a hidden-only patch does not invent an item', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  await meta.patchMeta({ path: CONTOR, changes: { hidden: true } });

  assert.deepEqual((await readDisk(dataDir)).items, {});
});

test('mode is not a writable field: it is kept from the file and ignored in a patch', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await seedMeta(dataDir, { manualLocalProjects: [], hiddenPaths: [], items: { [CONTOR]: { mode: 'local' } } });
  const meta = createMetaService({ store });

  const result = await meta.patchMeta({ path: CONTOR, changes: { mode: 'git', pinned: true } });

  assert.equal(result.item.mode, 'local');
  assert.equal(result.item.pinned, true);
  assert.equal((await readDisk(dataDir)).items[CONTOR].mode, 'local');
});

test('concurrent patches all land in the file', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });
  const paths = Array.from({ length: 10 }, (_, index) => `C:\\Proyek\\p-${index}`);

  // Each patch reads the file and writes it back; if two of them interleaved,
  // one project's metadata would be missing from the result.
  await Promise.all([
    ...paths.map((projectPath, index) =>
      meta.patchMeta({ path: projectPath, changes: { pinned: index % 2 === 0, tags: [`t-${index}`], note: `n-${index}` } }),
    ),
    // Two patches on the same path, on different fields: both must survive.
    meta.patchMeta({ path: CONTOR, changes: { pinned: true } }),
    meta.patchMeta({ path: CONTOR, changes: { note: 'dua kali' } }),
  ]);

  const onDisk = await readDisk(dataDir);
  paths.forEach((projectPath, index) => {
    assert.deepEqual(onDisk.items[projectPath].tags, [`t-${index}`]);
    assert.equal(onDisk.items[projectPath].pinned, index % 2 === 0);
    assert.equal(onDisk.items[projectPath].note, `n-${index}`);
  });
  assert.equal(onDisk.items[CONTOR].pinned, true);
  assert.equal(onDisk.items[CONTOR].note, 'dua kali');
  await assert.rejects(() => readFile(`${path.join(dataDir, 'projects-meta.json')}.tmp`, 'utf8'), /ENOENT/);
});

test('a corrupt projects-meta.json is never overwritten and the patch rejects CONFIG_INVALID', async (t) => {
  const { dataDir, metaFile, store } = await tempStore(t);
  const corrupt = '{"manualLocalProjects": [ oops';
  await mkdir(dataDir, { recursive: true });
  await writeFile(metaFile, corrupt, 'utf8');
  const meta = createMetaService({ store });

  await assert.rejects(
    () => meta.patchMeta({ path: CONTOR, changes: { pinned: true } }),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.equal(error.httpStatus, 500);
      assert.match(error.message, /projects-meta\.json/);
      return true;
    },
  );

  assert.equal(await readFile(metaFile, 'utf8'), corrupt);
});

test('metadata of a folder that is gone from disk is kept when another path is patched', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const gone = 'D:\\Drive-Eksternal\\Arsip';
  await seedMeta(dataDir, {
    manualLocalProjects: [gone],
    hiddenPaths: [gone],
    items: { [gone]: { pinned: true, tags: ['arsip'], note: 'Jangan hapus' } },
  });
  const meta = createMetaService({ store });

  await meta.patchMeta({ path: CONTOR, changes: { pinned: true } });

  const onDisk = await readDisk(dataDir);
  assert.deepEqual(onDisk.manualLocalProjects, [gone]);
  assert.deepEqual(onDisk.hiddenPaths, [gone]);
  assert.deepEqual(onDisk.items[gone], { pinned: true, tags: ['arsip'], note: 'Jangan hapus' });
});

test('pinned, tags, localStatus, note and hidden survive a restart', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await createMetaService({ store }).patchMeta({
    path: CONTOR,
    changes: { pinned: true, tags: ['Kuliah', 'PHP'], localStatus: 'Review', note: 'Sudah dikumpul', hidden: true },
  });

  // A second store over the same directory is what the next process start is.
  const restarted = createMetaService({
    store: createStore({ dataDir, defaultConfig: { gitRoots: [], localRoots: [] } }),
  });
  const meta = await restarted.readMeta();

  assert.deepEqual(meta.items[pathKey(CONTOR)], {
    pinned: true,
    tags: ['kuliah', 'php'],
    note: 'Sudah dikumpul',
    mode: null,
    localStatus: 'Review',
  });
  assert.deepEqual(meta.hiddenPaths, [CONTOR]);

  // The restarted service can patch on top of what the first one wrote.
  const result = await restarted.patchMeta({ path: CONTOR, changes: { localStatus: 'Done' } });
  assert.equal(result.item.pinned, true);
  assert.deepEqual(result.item.tags, ['kuliah', 'php']);
  assert.equal(result.item.localStatus, 'Done');
  assert.equal(result.hidden, true);
});
