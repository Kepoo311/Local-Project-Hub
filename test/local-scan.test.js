import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { pathKey } from '../server/paths.js';
import { scanProjects } from '../server/scanner.js';

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-local-scan-'));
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

// A `.git` entry is all the scanner looks at to decide a folder is a repo
// (AGENTS.md pitfall: never ask git, a sandbox folder sits inside this repo).
async function makeGitFolder(dir) {
  await write(dir, { '.git/HEAD': 'ref: refs/heads/main\n' });
}

// No git process runs in these tests: the local side is what is under test, and
// a fake reader keeps the suite fast and independent of the machine.
const fakeGitRead = async (repoPath) => ({
  branch: 'main',
  detached: false,
  hasCommits: true,
  hasRemote: false,
  hasUpstream: false,
  changedCount: 0,
  ahead: 0,
  behind: 0,
  lastCommit: null,
  __path: repoPath,
});

const scanLocal = (options) => scanProjects({ readProject: fakeGitRead, ...options });

const byName = (projects, name) => projects.find((project) => project.name === name);
const names = (projects) => projects.map((project) => project.name).sort();
const itemKey = (dir) => pathKey(dir);

test('only direct children of a localRoot are projects, not grandchildren', async (t) => {
  const root = await tempRoot(t);
  await write(path.join(root, 'satu'), { 'package.json': '{}' });
  await write(path.join(root, 'dua', 'dalam'), { 'package.json': '{}' });

  const { projects } = await scanLocal({ localRoots: [root] });

  // `dua` is a direct child and therefore a project; `dalam` is not, even
  // though it looks like one.
  assert.deepEqual(names(projects), ['dua', 'satu']);
  assert.ok(!projects.some((project) => project.name === 'dalam'));
});

test('the local root itself is never a project', async (t) => {
  const root = await tempRoot(t);
  await write(root, { 'package.json': '{}' });
  await write(path.join(root, 'anak'), { 'package.json': '{}' });

  const { projects } = await scanLocal({ localRoots: [root] });

  assert.deepEqual(names(projects), ['anak']);
});

test('ignored folders and dot folders are skipped like in the git scan', async (t) => {
  const root = await tempRoot(t);
  await write(path.join(root, 'node_modules', 'pkg'), { 'package.json': '{}' });
  await write(path.join(root, '.hidden'), { 'package.json': '{}' });
  await write(path.join(root, 'biasa'), { 'package.json': '{}' });

  const { projects } = await scanLocal({ localRoots: [root], ignoredFolders: ['NODE_MODULES'] });

  assert.deepEqual(names(projects), ['biasa']);
});

test('a direct child that is a git repo is not listed as local', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'repo'));
  await write(path.join(root, 'lokal'), { 'index.html': '<!doctype html>' });

  const { projects } = await scanLocal({ localRoots: [root] });

  assert.deepEqual(names(projects), ['lokal']);
});

test('a folder that is the parent of a scanned repo is not listed as local', async (t) => {
  const gitRoot = await tempRoot(t);
  // `grup/repo` is a repo two levels down, so `grup` is a direct child of the
  // local root and would qualify on every other count (TECH_SPEC §5).
  await makeGitFolder(path.join(gitRoot, 'grup', 'repo'));
  await write(path.join(gitRoot, 'grup', 'sendiri'), { 'package.json': '{}' });

  const { projects } = await scanLocal({
    gitRoots: [gitRoot],
    localRoots: [gitRoot],
    maxDepth: 2,
  });

  assert.deepEqual(names(projects), ['repo']);
});

test('a repo parent is only dropped for repos the git scan actually found', async (t) => {
  const root = await tempRoot(t);
  // maxDepth 1 keeps `grup/repo` out of the git results, so `grup` stays a
  // plain local folder rather than being excluded for a repo nobody scanned.
  await makeGitFolder(path.join(root, 'grup', 'repo'));
  await write(path.join(root, 'grup'), { 'package.json': '{}' });

  const { projects } = await scanLocal({
    gitRoots: [root],
    localRoots: [root],
    maxDepth: 1,
  });

  assert.deepEqual(names(projects), ['grup']);
});

test('an awkward folder name survives the scan unchanged', async (t) => {
  const root = await tempRoot(t);
  const name = "a & b's (x) 100%";
  await write(path.join(root, name), { 'package.json': '{}', 'index.js': 'x' });

  const { projects } = await scanLocal({ localRoots: [root] });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, name);
  assert.equal(projects[0].path, path.join(root, name));
});

test('a local project carries the §4.4 local block and a null git block', async (t) => {
  const root = await tempRoot(t);
  await write(path.join(root, 'lokal'), { 'composer.json': '{}', 'package.json': '{}' });

  const { projects } = await scanLocal({ localRoots: [root] });
  const [project] = projects;

  assert.equal(project.type, 'local');
  assert.equal(project.source, 'scan');
  assert.equal(project.stack, 'PHP');
  assert.equal(project.git, null);
  assert.equal(project.local.status, 'In Progress');
  assert.equal(project.local.fileCount, 2);
  assert.equal(project.local.fileCountCapped, false);
  assert.equal(project.pinned, false);
  assert.deepEqual(project.tags, []);
  assert.equal(project.note, '');
  assert.equal(project.error, null);
  assert.equal(typeof project.lastActivity, 'string');
  assert.ok(!Number.isNaN(Date.parse(project.lastActivity)));
});

test('manual local projects are added, and a manual folder with .git shows as Git', async (t) => {
  const root = await tempRoot(t);
  await write(path.join(root, 'lokal'), { 'index.html': 'x' });
  // Outside the scanned root, so the manual path is the only thing that brings
  // these two folders in.
  const elsewhere = await tempRoot(t);
  const manualPlain = path.join(elsewhere, 'tugas-akhir');
  const manualRepo = path.join(elsewhere, 'tugas-repo');
  await write(manualPlain, { 'laporan.docx': 'x' });
  await makeGitFolder(manualRepo);

  const { projects } = await scanLocal({
    localRoots: [root],
    manualLocalProjects: [manualPlain, manualRepo],
  });

  const plain = byName(projects, 'tugas-akhir');
  assert.equal(plain.type, 'local');
  assert.equal(plain.source, 'manual');
  assert.equal(plain.stack, 'Dokumen');

  const repo = byName(projects, 'tugas-repo');
  assert.equal(repo.type, 'git');
  assert.equal(repo.source, 'manual');
  assert.equal(repo.local, null);
  assert.ok(repo.git);
});

test('a folder found by the scan and listed manually is one row, not two', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'lokal');
  await write(dir, { 'index.html': 'x' });

  const { projects } = await scanLocal({ localRoots: [root], manualLocalProjects: [dir] });

  assert.equal(projects.length, 1);
  // The scan found it first, so the row keeps the scan source.
  assert.equal(projects[0].source, 'scan');
});

test('a git repo found by both roots is one Git row, and no local twin appears', async (t) => {
  const root = await tempRoot(t);
  await makeGitFolder(path.join(root, 'repo'));

  const { projects } = await scanLocal({ gitRoots: [root], localRoots: [root], maxDepth: 2 });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].type, 'git');
});

test('mode: "local" forces a folder with .git to show as Local', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'repo');
  await makeGitFolder(dir);
  await write(dir, { 'index.html': 'x' });

  const { projects } = await scanLocal({
    gitRoots: [root],
    localRoots: [root],
    maxDepth: 2,
    meta: { items: { [itemKey(dir)]: { mode: 'local', localStatus: 'Done' } } },
  });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].type, 'local');
  assert.equal(projects[0].git, null);
  assert.equal(projects[0].stack, 'Static Web');
  assert.equal(projects[0].local.status, 'Done');
});

test('hiddenPaths are never sent, whatever the source', async (t) => {
  const root = await tempRoot(t);
  await write(path.join(root, 'tampil'), { 'index.html': 'x' });
  const hidden = path.join(root, 'sembunyi');
  const repo = path.join(root, 'repo');
  await write(hidden, { 'index.html': 'x' });
  await makeGitFolder(repo);

  const { projects } = await scanLocal({
    gitRoots: [root],
    localRoots: [root],
    maxDepth: 2,
    meta: { hiddenPaths: [hidden, repo] },
  });

  assert.deepEqual(names(projects), ['tampil']);
});

test('a manual folder that no longer exists is skipped without a warning', async (t) => {
  const root = await tempRoot(t);

  const { projects, warnings } = await scanLocal({
    localRoots: [root],
    manualLocalProjects: [path.join(root, 'sudah-hilang')],
  });

  assert.deepEqual(projects, []);
  // Only a root the user chose for scanning earns a warning (TECH_SPEC §5).
  assert.deepEqual(warnings, []);
});

test('a missing localRoot becomes a warning and the git side still scans', async (t) => {
  const gitRoot = await tempRoot(t);
  await makeGitFolder(path.join(gitRoot, 'repo'));
  const missing = path.join(gitRoot, 'tidak-ada');

  const { projects, warnings } = await scanLocal({
    gitRoots: [gitRoot],
    localRoots: [missing],
    maxDepth: 1,
  });

  assert.deepEqual(names(projects), ['repo']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].path, missing);
});

test('an empty local folder still lists, with no stack and no activity', async (t) => {
  const root = await tempRoot(t);
  await mkdir(path.join(root, 'kosong'), { recursive: true });

  const { projects } = await scanLocal({ localRoots: [root] });

  assert.equal(projects.length, 1);
  assert.equal(projects[0].stack, null);
  assert.equal(projects[0].lastActivity, null);
  assert.equal(projects[0].local.fileCount, 0);
});

test('the local activity comes from the files inside, not from the folder itself', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'lokal');
  await write(dir, { 'a.txt': 'a' });

  const fileTime = new Date('2023-05-05T00:00:00Z');
  await utimes(path.join(dir, 'a.txt'), fileTime, fileTime);
  const folderTime = new Date('2025-05-05T00:00:00Z');
  await utimes(dir, folderTime, folderTime);

  const { projects } = await scanLocal({ localRoots: [root] });

  assert.equal(projects[0].lastActivity, fileTime.toISOString());
});
