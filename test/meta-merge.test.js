import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { DEFAULT_LOCAL_STATUS, createMetaService } from '../server/metaService.js';
import { pathKey } from '../server/paths.js';
import { createProjectService, scanProjects } from '../server/scanner.js';
import { createStore } from '../server/store.js';

// The seam is `scanProjects` plus a real metadata object: the ticket reads
// projects-meta.json into each Project object (TECH_SPEC §4.4), so what matters
// is the object the scan returns, not the helpers behind it.
async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-meta-scan-'));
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

async function makeGitFolder(dir) {
  await write(dir, { '.git/HEAD': 'ref: refs/heads/main\n' });
}

// No git process runs: a fixed reader keeps the suite fast and lets the test
// say what `lastActivity` is, which is what the ordering rule reads.
function gitReader(dates = {}) {
  return async (repoPath) => ({
    branch: 'main',
    detached: false,
    hasCommits: true,
    hasRemote: true,
    hasUpstream: true,
    changedCount: 0,
    ahead: 0,
    behind: 0,
    lastCommit: {
      hash: 'a4f9c12',
      author: 'Test',
      message: 'fixture',
      date: dates[path.basename(repoPath)] ?? '2026-01-31T08:00:00.000Z',
    },
  });
}

const scan = (options) => scanProjects({ readProject: gitReader(), ...options });

const byName = (projects, name) => projects.find((project) => project.name === name);

// An `items` entry keyed the way the service stores it, so the test does not
// depend on the case the fixture folder happened to get.
function itemFor(dir, item) {
  return { [pathKey(dir)]: item };
}

test('a project with no metadata still carries the §4.2 defaults', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'repo'));

  const { projects } = await scan({ gitRoots: [root], maxDepth: 1 });

  // The frontend never guards for a missing field (TECH_SPEC §4.4).
  assert.equal(projects[0].pinned, false);
  assert.deepEqual(projects[0].tags, []);
  assert.equal(projects[0].note, '');
});

test('pinned, tags and note are read from metadata onto the project', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'repo');
  const folder = path.join(root, 'lokal');
  await makeGitFolder(repo);
  await write(folder, { 'index.html': 'x' });

  const { projects } = await scan({
    gitRoots: [root],
    localRoots: [root],
    maxDepth: 1,
    meta: {
      manualLocalProjects: [],
      hiddenPaths: [],
      items: {
        ...itemFor(repo, { pinned: true, tags: ['kerja', 'react'], note: 'Deploy minggu depan' }),
        ...itemFor(folder, { tags: ['kuliah'] }),
      },
    },
  });

  const gitProject = byName(projects, 'repo');
  assert.equal(gitProject.pinned, true);
  assert.deepEqual(gitProject.tags, ['kerja', 'react']);
  assert.equal(gitProject.note, 'Deploy minggu depan');

  // Metadata is per folder, not per project: the neighbour keeps its defaults.
  const localProject = byName(projects, 'lokal');
  assert.deepEqual(localProject.tags, ['kuliah']);
  assert.equal(localProject.pinned, false);
  assert.equal(localProject.note, '');
});

test('a Local status from metadata fills local.status, and the default fills the rest', async (t) => {
  const root = await tempRoot(t);
  const done = path.join(root, 'selesai');
  const plain = path.join(root, 'biasa');
  await write(done, { 'package.json': '{}' });
  await write(plain, { 'package.json': '{}' });

  const { projects } = await scan({
    localRoots: [root],
    meta: { manualLocalProjects: [], hiddenPaths: [], items: itemFor(done, { localStatus: 'Done' }) },
  });

  assert.equal(byName(projects, 'selesai').local.status, 'Done');
  assert.equal(byName(projects, 'biasa').local.status, DEFAULT_LOCAL_STATUS);
});

test('metadata survives a folder that is gone, so an unmounted drive loses nothing', async (t) => {
  const root = await tempRoot(t);
  const gone = path.join(root, 'pindah-drive');

  const { projects, warnings } = await scan({
    localRoots: [root],
    meta: {
      manualLocalProjects: [gone],
      hiddenPaths: [],
      items: itemFor(gone, { pinned: true, tags: ['arsip'], note: 'Di drive eksternal' }),
    },
  });

  // The folder is not on disk, so there is no project to list and no warning to
  // raise: the metadata itself is not ours to delete (TECH_SPEC §4.2).
  assert.deepEqual(projects, []);
  assert.deepEqual(warnings, []);
});

test('a mode:"local" folder with .git is a Local project and keeps its metadata', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'dipaksa');
  await makeGitFolder(repo);
  await write(repo, { 'index.html': 'x' });

  const { projects } = await scan({
    gitRoots: [root],
    maxDepth: 1,
    meta: {
      manualLocalProjects: [],
      hiddenPaths: [],
      items: itemFor(repo, { mode: 'local', tags: ['laravel'], pinned: true }),
    },
  });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].type, 'local');
  assert.equal(projects[0].git, null);
  assert.deepEqual(projects[0].tags, ['laravel']);
  assert.equal(projects[0].pinned, true);
});

// DESIGN.md > Layout: pinned first, then newest activity. Git and Local
// projects share one list, so the rule has to hold across both types.
const orderOf = (projects) => projects.map((project) => project.name);

test('pinned projects come first, then the rest by newest activity', async (t) => {
  const root = await tempRoot(t);
  const names = ['tua', 'baru', 'tengah', 'disemat'];
  for (const name of names) await makeGitFolder(path.join(root, name));

  const readProject = gitReader({
    tua: '2024-01-01T00:00:00.000Z',
    baru: '2026-06-01T00:00:00.000Z',
    tengah: '2025-03-01T00:00:00.000Z',
    // The oldest of them all, but pinned: the pin outranks the date.
    disemat: '2023-01-01T00:00:00.000Z',
  });

  const { projects } = await scanProjects({
    gitRoots: [root],
    maxDepth: 1,
    readProject,
    meta: { manualLocalProjects: [], hiddenPaths: [], items: itemFor(path.join(root, 'disemat'), { pinned: true }) },
  });

  assert.deepEqual(orderOf(projects), ['disemat', 'baru', 'tengah', 'tua']);
});

test('two pinned projects are ordered by activity between themselves', async (t) => {
  const root = await tempRoot(t);
  for (const name of ['p-lama', 'p-baru', 'biasa']) await makeGitFolder(path.join(root, name));

  const readProject = gitReader({
    'p-lama': '2024-01-01T00:00:00.000Z',
    'p-baru': '2026-01-01T00:00:00.000Z',
    biasa: '2027-01-01T00:00:00.000Z',
  });

  const { projects } = await scanProjects({
    gitRoots: [root],
    maxDepth: 1,
    readProject,
    meta: {
      manualLocalProjects: [],
      hiddenPaths: [],
      items: {
        ...itemFor(path.join(root, 'p-lama'), { pinned: true }),
        ...itemFor(path.join(root, 'p-baru'), { pinned: true }),
      },
    },
  });

  // The newest unpinned project does not overtake a pin, and the pins keep the
  // same activity rule among themselves.
  assert.deepEqual(orderOf(projects), ['p-baru', 'p-lama', 'biasa']);
});

test('a project with no activity sorts after one with a date, before the tiebreak', async (t) => {
  const root = await tempRoot(t);
  // A repo whose git read fails has no date at all; it must not jump the list.
  const missing = path.join(root, 'gagal');
  await makeGitFolder(path.join(root, 'punya-tanggal'));
  await makeGitFolder(missing);

  const readProject = async (repoPath) => {
    if (path.basename(repoPath) === 'gagal') throw new Error('fatal: not a git repository');
    return gitReader()(repoPath);
  };

  const { projects } = await scanProjects({ gitRoots: [root], maxDepth: 1, readProject });

  assert.deepEqual(orderOf(projects), ['punya-tanggal', 'gagal']);
});

test('two projects with the same activity keep a stable name order', async (t) => {
  const root = await tempRoot(t);
  for (const name of ['zeta', 'alfa', 'mid']) await makeGitFolder(path.join(root, name));

  const readProject = gitReader({ zeta: '2025-05-05T00:00:00.000Z', alfa: '2025-05-05T00:00:00.000Z', mid: '2025-05-05T00:00:00.000Z' });
  const { projects } = await scanProjects({ gitRoots: [root], maxDepth: 1, readProject });

  // A tie is broken by name so a rescan does not reshuffle the rows: the scan
  // reads repos in whatever order the filesystem returns them.
  assert.deepEqual(orderOf(projects), ['alfa', 'mid', 'zeta']);
});

test('hiddenPaths are excluded before the ordering, pinned or not', async (t) => {
  const root = await tempRoot(t);
  for (const name of ['tampil', 'sembunyi']) await makeGitFolder(path.join(root, name));

  const { projects } = await scanProjects({
    gitRoots: [root],
    maxDepth: 1,
    readProject: gitReader(),
    meta: {
      manualLocalProjects: [],
      hiddenPaths: [path.join(root, 'sembunyi')],
      items: itemFor(path.join(root, 'sembunyi'), { pinned: true }),
    },
  });

  assert.deepEqual(orderOf(projects), ['tampil']);
});

// The end-to-end path the dashboard uses: a real store reads both files and the
// service scans. A folder that is gone must leave its metadata alone, because
// the drive may simply be unplugged (TECH_SPEC §4.2).
test('a scan leaves projects-meta.json untouched when its folder is gone', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-meta-store-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const root = await mkdtemp(path.join(tmpdir(), 'hub-meta-roots-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const missing = path.join(root, 'di-drive-eksternal');
  const metaFile = path.join(dataDir, 'projects-meta.json');
  const written = {
    manualLocalProjects: [missing],
    hiddenPaths: [],
    items: itemFor(missing, { pinned: true, tags: ['arsip'], note: 'Jangan hapus' }),
  };

  await writeFile(metaFile, JSON.stringify(written, null, 2), 'utf8');

  const store = createStore({ dataDir, defaultConfig: { gitRoots: [], localRoots: [root] } });
  const service = createProjectService({ store, scan: (options) => scanProjects({ ...options, readProject: gitReader() }) });

  const result = await service.getProjects();

  assert.deepEqual(result.projects, []);
  // Byte-for-byte: the scan only reads, so the file the user wrote is the file
  // that is still there.
  assert.deepEqual(JSON.parse(await readFile(metaFile, 'utf8')), written);
});

// The data layer end to end as the route will use it: patch the file through
// the service, then update just that row in the scan cache.
test('a metadata patch updates only that project in the scan cache', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hub-meta-cache-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const root = await mkdtemp(path.join(tmpdir(), 'hub-meta-cache-roots-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const name of ['alfa', 'beta']) await makeGitFolder(path.join(root, name));

  const store = createStore({ dataDir, defaultConfig: { gitRoots: [root], localRoots: [] } });
  let scans = 0;
  const service = createProjectService({
    store,
    scan: (options) => {
      scans += 1;
      return scanProjects({ ...options, readProject: gitReader({ alfa: '2026-01-02T00:00:00.000Z', beta: '2026-01-01T00:00:00.000Z' }) });
    },
  });

  const before = await service.getProjects();
  const beta = await service.getProject(path.join(root, 'beta').toUpperCase());
  assert.equal(beta.pinned, false);

  // The same sequence the PATCH route performs: write, then swap the cached row.
  const patched = await createMetaService({ store }).patchMeta({ path: beta.path, changes: { pinned: true } });
  service.updateProject({ ...beta, pinned: patched.item.pinned, tags: patched.item.tags, note: patched.item.note });

  const after = await service.getProjects();
  assert.equal(scans, 1);
  assert.equal(after.scannedAt, before.scannedAt);
  assert.deepEqual(orderOf(after.projects), ['beta', 'alfa']);
  assert.equal(after.projects[0].pinned, true);
  // A hidden project leaves the cache the same way, with no rescan.
  await createMetaService({ store }).patchMeta({ path: beta.path, changes: { hidden: true } });
  service.updateProject(null, beta.path);
  const hidden = await service.getProjects();
  assert.deepEqual(orderOf(hidden.projects), ['alfa']);
  assert.equal(await service.getProject(beta.path), null);
});
