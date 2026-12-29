import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createMetaService } from '../server/metaService.js';
import { createStore } from '../server/store.js';

// A real store over a temp data dir: metadata is a JSON file, so the seam is
// "what does the service make of the file on disk" (TECH_SPEC §4.2).
async function tempStore(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-meta-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  return {
    dataDir,
    store: createStore({ dataDir, defaultConfig: { gitRoots: [], localRoots: [] } }),
  };
}

async function writeMeta(dataDir, value) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'projects-meta.json'), JSON.stringify(value), 'utf8');
}

test('a missing projects-meta.json reads as the §4.2 defaults', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const meta = createMetaService({ store });

  const value = await meta.readMeta();

  assert.deepEqual(value.manualLocalProjects, []);
  assert.deepEqual(value.hiddenPaths, []);
  assert.deepEqual(value.items, {});
  // The store creates the file from its default on first read, so the next
  // ticket can write to a file that already exists.
  const onDisk = JSON.parse(await readFile(path.join(dataDir, 'projects-meta.json'), 'utf8'));
  assert.deepEqual(onDisk, { manualLocalProjects: [], hiddenPaths: [], items: {} });
});

test('manual folders and hidden paths are read and normalized', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: ['C:\\Tugas\\Akhir\\', ''],
    hiddenPaths: ['C:\\laragon\\www\\Old'],
    items: {},
  });

  const meta = await createMetaService({ store }).readMeta();

  // Trailing separators are dropped so the same folder is not listed twice
  // (TECH_SPEC §4.3); an empty entry is not a folder.
  assert.deepEqual(meta.manualLocalProjects, [path.resolve('C:\\Tugas\\Akhir')]);
  assert.deepEqual(meta.hiddenPaths, [path.resolve('C:\\laragon\\www\\Old')]);
});

test('items are keyed by pathKey so case never splits one project in two', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      'C:\\Laragon\\WWW\\Contoh': { mode: 'local', localStatus: 'Done' },
    },
  });

  const meta = await createMetaService({ store }).readMeta();
  const key = path.resolve('C:\\laragon\\www\\contoh').toLowerCase();

  assert.deepEqual(meta.items[key], {
    pinned: false,
    tags: [],
    note: '',
    mode: 'local',
    localStatus: 'Done',
  });
});

test('an unknown localStatus falls back to In Progress and an unknown mode is dropped', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      'C:\\a': { localStatus: 'Selesai', mode: 'git' },
      'C:\\b': { localStatus: 'Review' },
    },
  });

  const meta = await createMetaService({ store }).readMeta();

  assert.deepEqual(meta.items[path.resolve('C:\\a').toLowerCase()], {
    pinned: false,
    tags: [],
    note: '',
    mode: null,
    localStatus: 'In Progress',
  });
  assert.deepEqual(meta.items[path.resolve('C:\\b').toLowerCase()], {
    pinned: false,
    tags: [],
    note: '',
    mode: null,
    localStatus: 'Review',
  });
});

test('pinned, tags and note reach each item with the §4.2 defaults', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      'C:\\diberi': { pinned: true, tags: ['Kuliah', 'php'], note: 'Sudah dikumpul' },
      'C:\\kosong': {},
    },
  });

  const meta = await createMetaService({ store }).readMeta();
  const given = meta.items[path.resolve('C:\\diberi').toLowerCase()];
  const empty = meta.items[path.resolve('C:\\kosong').toLowerCase()];

  // Tags are stored lowercase (TECH_SPEC §4.2) so a search for "kuliah" finds
  // the project whatever case the user typed.
  assert.deepEqual(given.tags, ['kuliah', 'php']);
  assert.equal(given.pinned, true);
  assert.equal(given.note, 'Sudah dikumpul');
  // Every field is optional; a missing one reads as its default rather than
  // leaving the project object short a key.
  assert.deepEqual(empty, { pinned: false, tags: [], note: '', mode: null, localStatus: 'In Progress' });
});

test('tags are lowercased, deduplicated, capped at ten and at 24 characters', async (t) => {
  const { dataDir, store } = await tempStore(t);
  const longTag = 'sebuah-tag-yang-jauh-lebih-panjang-dari-dua-puluh-empat';
  await writeMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      'C:\\banyak': {
        tags: [
          'Satu',
          'satu',
          '  Dua  ',
          '',
          '   ',
          42,
          null,
          longTag,
          'tiga',
          'empat',
          'lima',
          'enam',
          'tujuh',
          'delapan',
          'sembilan',
          'sepuluh',
          'sebelas',
        ],
      },
    },
  });

  const meta = await createMetaService({ store }).readMeta();
  const { tags } = meta.items[path.resolve('C:\\banyak').toLowerCase()];

  // Ten is the ceiling (TECH_SPEC §4.2), counted after the duplicates and the
  // blanks are gone: "satu" twice and the empty entries must not eat a slot.
  assert.equal(tags.length, 10);
  assert.deepEqual(tags.slice(0, 2), ['satu', 'dua']);
  // A tag written longer than the limit is cut to it rather than dropped: the
  // chip stays readable and the user's word is not silently lost.
  assert.equal(tags[2], longTag.slice(0, 24));
  assert.ok(tags.every((tag) => tag.length <= 24));
  assert.deepEqual(tags.slice(3), ['tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan']);
});

test('a note is capped at 2,000 characters and a non-string note reads as empty', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: [],
    hiddenPaths: [],
    items: {
      'C:\\panjang': { note: 'x'.repeat(2500) },
      'C:\\aneh': { note: 42, pinned: 'yes', tags: 'satu' },
    },
  });

  const meta = await createMetaService({ store }).readMeta();

  assert.equal(meta.items[path.resolve('C:\\panjang').toLowerCase()].note.length, 2000);
  // A hand-edited file can hold any type; the scan must not carry it to the UI.
  assert.deepEqual(meta.items[path.resolve('C:\\aneh').toLowerCase()], {
    pinned: false,
    tags: [],
    note: '',
    mode: null,
    localStatus: 'In Progress',
  });
});

test('malformed entries are ignored instead of failing the scan', async (t) => {
  const { dataDir, store } = await tempStore(t);
  await writeMeta(dataDir, {
    manualLocalProjects: ['C:\\ok', 42, null],
    hiddenPaths: 'not an array',
    items: { 'C:\\x': 'not an object', 'C:\\y': { mode: 'local' } },
  });

  const meta = await createMetaService({ store }).readMeta();

  assert.deepEqual(meta.manualLocalProjects, [path.resolve('C:\\ok')]);
  assert.deepEqual(meta.hiddenPaths, []);
  assert.deepEqual(Object.keys(meta.items), [path.resolve('C:\\y').toLowerCase()]);
  assert.deepEqual(meta.items[path.resolve('C:\\y').toLowerCase()], {
    pinned: false,
    tags: [],
    note: '',
    mode: 'local',
    localStatus: 'In Progress',
  });
});
