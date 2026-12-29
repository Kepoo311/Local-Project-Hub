import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { simpleGit } from 'simple-git';

import { assertSafeSandboxTarget, buildSandbox, resolveSandboxTarget } from './make-sandbox.js';

// Real git, real filesystem: the fixtures exist to be inspected by later
// phases, so a mocked git would prove nothing (TECH_SPEC §10.2).
function gitResult(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
}

function gitOk(cwd, args) {
  const result = gitResult(cwd, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout.trim();
}

// Porcelain's leading space is the index column, so it must survive.
function gitRaw(cwd, args) {
  const result = gitResult(cwd, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout;
}

async function tempRoot() {
  return mkdtemp(path.join(os.tmpdir(), 'hub-sandbox-'));
}

test('resolveSandboxTarget points at <root>/sandbox', () => {
  const root = path.resolve(os.tmpdir(), 'hub-root');
  assert.equal(resolveSandboxTarget(root), path.join(root, 'sandbox'));
});

test('the delete guard only accepts exactly <root>/sandbox', async () => {
  const root = path.resolve(os.tmpdir(), 'hub-guard-root');

  assert.throws(
    () => assertSafeSandboxTarget(root, path.join(root, 'sandbox-old')),
    /must be exactly/,
  );
  assert.throws(() => assertSafeSandboxTarget(root, root), /must be exactly/);
  assert.throws(
    () => assertSafeSandboxTarget(root, path.join(root, 'nested', 'sandbox')),
    /must be exactly/,
  );
  assert.throws(() => assertSafeSandboxTarget(root, path.dirname(root)), /must be exactly/);
  assert.equal(assertSafeSandboxTarget(root, path.join(root, 'sandbox')), path.join(root, 'sandbox'));
});

test('a real build recreates sandbox and leaves its neighbours alone', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(path.join(root, 'keep.txt'), 'untouched\n');
  await mkdir(path.join(root, 'sandbox-data'));
  await writeFile(path.join(root, 'sandbox-data', 'keep.txt'), 'untouched\n');
  // A stale sandbox is replaced, not merged into.
  await mkdir(path.join(root, 'sandbox'));
  await writeFile(path.join(root, 'sandbox', 'stale.txt'), 'gone\n');

  await buildSandbox({ root });

  assert.equal(await readFile(path.join(root, 'keep.txt'), 'utf8'), 'untouched\n');
  assert.equal(await readFile(path.join(root, 'sandbox-data', 'keep.txt'), 'utf8'), 'untouched\n');
  await assert.rejects(() => readFile(path.join(root, 'sandbox', 'stale.txt'), 'utf8'), /ENOENT/);
});

test('the sandbox config is valid per TECH_SPEC §4.1 and has empty roots', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  await buildSandbox({ root });

  const raw = await readFile(path.join(root, 'sandbox', '.data', 'config.json'), 'utf8');
  const config = JSON.parse(raw);

  assert.equal(config.port, 4174);
  assert.deepEqual(config.gitRoots, []);
  assert.deepEqual(config.localRoots, []);
  assert.ok(Number.isInteger(config.maxDepth) && config.maxDepth >= 1 && config.maxDepth <= 5);
  assert.ok(Array.isArray(config.ignoredFolders) && config.ignoredFolders.length > 0);
  for (const editor of config.editors) {
    assert.match(editor.id, /^[a-z0-9-]{1,40}$/);
    assert.ok(editor.name.length > 0);
    assert.ok(editor.command.length > 0);
    assert.ok(editor.args.includes('{path}'));
    assert.equal(typeof editor.enabled, 'boolean');
  }

  const meta = JSON.parse(
    await readFile(path.join(root, 'sandbox', '.data', 'projects-meta.json'), 'utf8'),
  );
  assert.deepEqual(meta, { manualLocalProjects: [], hiddenPaths: [], items: {} });
});

test('--with-roots fills both root lists with sandbox folders', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  await buildSandbox({ root, withRoots: true });

  const config = JSON.parse(
    await readFile(path.join(root, 'sandbox', '.data', 'config.json'), 'utf8'),
  );
  const sandbox = path.join(root, 'sandbox');
  assert.deepEqual(config.gitRoots, [path.join(sandbox, 'git')]);
  assert.deepEqual(config.localRoots, [path.join(sandbox, 'lokal')]);
});

test('the tree carries every git state the scanner and git layer must handle', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  await buildSandbox({ root });

  const gitDir = path.join(root, 'sandbox', 'git');
  const repo = (name) => path.join(gitDir, name);

  // repo-bersih: clean, branch main, upstream in sync.
  const bersih = repo('repo-bersih');
  assert.equal(gitOk(bersih, ['status', '--porcelain']), '');
  assert.equal(gitOk(bersih, ['branch', '--show-current']), 'main');
  assert.equal(gitOk(bersih, ['rev-list', '--count', '@{u}..HEAD']), '0');
  assert.equal(gitOk(bersih, ['rev-list', '--count', 'HEAD..@{u}']), '0');
  assert.match(gitOk(bersih, ['remote', '-v']), /origin/);

  // repo-berubah: commits plus modified, staged and untracked work.
  const berubah = repo('repo-berubah');
  const status = gitRaw(berubah, ['status', '--porcelain']);
  assert.ok(Number(gitOk(berubah, ['rev-list', '--count', 'HEAD'])) >= 1);
  assert.match(status, /^ M /m);
  assert.match(status, /^A {2}/m);
  assert.match(status, /^\?\? /m);

  // repo-kosong: no commits at all, so git.log() throws (AGENTS.md pitfall).
  const kosong = repo('repo-kosong');
  assert.notEqual(gitResult(kosong, ['rev-parse', '--verify', 'HEAD']).status, 0);
  await assert.rejects(() => simpleGit(kosong).log());

  // repo-detached: HEAD is not on a branch.
  const detached = repo('repo-detached');
  assert.notEqual(gitResult(detached, ['symbolic-ref', '-q', 'HEAD']).status, 0);
  assert.match(gitOk(detached, ['rev-list', '--count', 'HEAD']), /^\d+$/);

  // repo-tanpa-remote: commits, nothing configured.
  const tanpaRemote = repo('repo-tanpa-remote');
  assert.equal(gitOk(tanpaRemote, ['remote']), '');
  assert.ok(Number(gitOk(tanpaRemote, ['rev-list', '--count', 'HEAD'])) >= 1);

  // repo-ahead / repo-behind: real local remotes, real divergence counts.
  const ahead = repo('repo-ahead');
  assert.equal(gitOk(ahead, ['rev-list', '--count', '@{u}..HEAD']), '3');
  assert.equal(gitOk(ahead, ['rev-list', '--count', 'HEAD..@{u}']), '0');

  const behind = repo('repo-behind');
  assert.equal(gitOk(behind, ['rev-list', '--count', 'HEAD..@{u}']), '1');
  assert.equal(gitOk(behind, ['rev-list', '--count', '@{u}..HEAD']), '0');
  assert.equal(gitOk(behind, ['status', '--porcelain']), '');

  // Depth 2: one level below the root, to prove maxDepth works.
  const dalam = path.join(gitDir, 'grup', 'repo-dalam');
  assert.ok(Number(gitOk(dalam, ['rev-list', '--count', 'HEAD'])) >= 1);

  // Remotes are bare local folders, so ahead/behind works offline.
  const remotes = await readdir(path.join(root, 'sandbox', '_remotes'));
  assert.ok(remotes.includes('remote-bersih.git'));
  assert.ok(remotes.includes('remote-ahead.git'));
  assert.ok(remotes.includes('remote-behind.git'));
  assert.ok(gitOk(path.join(root, 'sandbox', '_remotes', 'remote-ahead.git'), ['rev-parse', '--is-bare-repository']) === 'true');

  // Commit identity is per repo; the global config is never touched.
  for (const name of ['repo-bersih', 'repo-berubah', 'repo-detached', 'repo-ahead', 'repo-behind']) {
    assert.equal(gitOk(repo(name), ['config', '--local', 'user.email']), 'sandbox@example.invalid');
  }
});

test('the build never writes global git config', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  const before = gitResult(root, ['config', '--global', '--list']);
  await buildSandbox({ root });
  const after = gitResult(root, ['config', '--global', '--list']);

  assert.equal(after.status, before.status);
  assert.equal(after.stdout, before.stdout);
});

test('local folders exist with the names and stack markers the scanner needs', async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));

  await buildSandbox({ root });

  const lokal = path.join(root, 'sandbox', 'lokal');
  const names = (await readdir(lokal)).sort();
  assert.deepEqual(names, [
    "a & b's (x) 100%",
    'laporan-dokumen',
    'laravel-contoh',
    'praktikum-python',
    'web-statis',
  ]);

  assert.ok((await readdir(path.join(lokal, 'laporan-dokumen'))).some((f) => f.endsWith('.docx')));
  assert.ok((await readdir(path.join(lokal, 'praktikum-python'))).some((f) => f.endsWith('.py')));
  assert.ok((await readdir(path.join(lokal, 'web-statis'))).includes('index.html'));
  assert.ok((await readdir(path.join(lokal, 'laravel-contoh'))).includes('composer.json'));
  assert.ok((await readdir(path.join(lokal, "a & b's (x) 100%"))).includes('package.json'));
});
