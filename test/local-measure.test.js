import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { LOCAL_FILE_LIMIT, LOCAL_WALK_MAX_DEPTH, measureLocalFolder } from '../server/stack.js';

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-local-measure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(dir, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content ?? 'fixture\n');
  }
}

test('the caps match TECH_SPEC §5: 3 levels and 2,000 files', () => {
  assert.equal(LOCAL_WALK_MAX_DEPTH, 3);
  assert.equal(LOCAL_FILE_LIMIT, 2000);
});

test('a small folder reports every file and its newest mtime', async (t) => {
  const dir = await tempRoot(t);
  await write(dir, { 'a.txt': 'a', 'sub/b.txt': 'b', 'sub/deeper/c.txt': 'c' });

  const old = new Date('2024-01-01T00:00:00Z');
  const recent = new Date('2024-06-01T00:00:00Z');
  await utimes(path.join(dir, 'a.txt'), old, old);
  await utimes(path.join(dir, 'sub', 'b.txt'), old, old);
  await utimes(path.join(dir, 'sub', 'deeper', 'c.txt'), recent, recent);

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.fileCount, 3);
  assert.equal(measured.fileCountCapped, false);
  // The newest file wins, and it is a file three levels down, so the walk
  // really did go that deep.
  assert.equal(measured.lastActivity, recent.toISOString());
});

test('the walk stops after 3 levels, so a 4th level file is not counted', async (t) => {
  const dir = await tempRoot(t);
  // Depth 1, 2 and 3 relative to the folder, plus one at depth 4 that must be
  // out of reach.
  await write(dir, {
    'one.txt': 'x',
    'l2/two.txt': 'x',
    'l2/l3/three.txt': 'x',
    'l2/l3/l4/four.txt': 'x',
  });

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.fileCount, 3);
});

test('2,000 files cap the count and set fileCountCapped', async (t) => {
  const dir = await tempRoot(t);
  const files = {};
  for (let i = 0; i < LOCAL_FILE_LIMIT + 50; i += 1) {
    files[`batch/file-${String(i).padStart(4, '0')}.txt`] = 'x';
  }
  await write(dir, files);

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.fileCount, LOCAL_FILE_LIMIT);
  assert.equal(measured.fileCountCapped, true);
});

test('exactly 2,000 files are not capped: the limit is the count, not the cap', async (t) => {
  const dir = await tempRoot(t);
  const files = {};
  for (let i = 0; i < LOCAL_FILE_LIMIT; i += 1) files[`batch/file-${String(i).padStart(4, '0')}.txt`] = 'x';
  await write(dir, files);

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.fileCount, LOCAL_FILE_LIMIT);
  assert.equal(measured.fileCountCapped, false);
});

test('mtime comes from files, so touching a folder alone does not move the activity', async (t) => {
  const dir = await tempRoot(t);
  await write(dir, { 'sub/a.txt': 'a' });

  const fileTime = new Date('2024-01-01T00:00:00Z');
  const folderTime = new Date('2025-01-01T00:00:00Z');
  await utimes(path.join(dir, 'sub', 'a.txt'), fileTime, fileTime);
  await utimes(path.join(dir, 'sub'), folderTime, folderTime);
  await utimes(dir, folderTime, folderTime);

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.lastActivity, fileTime.toISOString());
});

test('ignored folders and dot entries are skipped in both the count and the mtime', async (t) => {
  const dir = await tempRoot(t);
  await write(dir, {
    'main.txt': 'x',
    'node_modules/pkg/index.js': 'x',
    '.cache/tmp.txt': 'x',
  });

  const recent = new Date('2025-01-01T00:00:00Z');
  const old = new Date('2020-01-01T00:00:00Z');
  await utimes(path.join(dir, 'main.txt'), old, old);
  await utimes(path.join(dir, 'node_modules', 'pkg', 'index.js'), recent, recent);
  await utimes(path.join(dir, '.cache', 'tmp.txt'), recent, recent);

  const measured = await measureLocalFolder({
    dir,
    isIgnored: (name) => name.toLowerCase() === 'node_modules',
  });

  assert.equal(measured.fileCount, 1);
  assert.equal(measured.lastActivity, old.toISOString());
});

test('an empty folder has no activity at all', async (t) => {
  const dir = await tempRoot(t);

  const measured = await measureLocalFolder({ dir });

  assert.equal(measured.fileCount, 0);
  assert.equal(measured.fileCountCapped, false);
  assert.equal(measured.lastActivity, null);
});
