import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { GIT_TIMEOUT_MS, configureGitEnvironment, readGitFacts } from '../server/gitService.js';

// Every state below is built with the real git binary and a local bare remote,
// so no test needs internet and no mock can drift from what git actually
// reports (TECH_SPEC §10.2).
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
  return result.stdout.trim();
}

async function tempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hub-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function initRepo(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', '--local', 'user.name', 'Git Test']);
  git(dir, ['config', '--local', 'user.email', 'git@example.invalid']);
  git(dir, ['config', '--local', 'core.autocrlf', 'false']);
}

test('the 15 second status/log timeout is part of the contract', () => {
  assert.equal(GIT_TIMEOUT_MS, 15000);
});

test('a repo with no commits reports hasCommits false and no lastCommit', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'empty');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'README.md'), '# nothing committed\n');

  const facts = await readGitFacts(repo);

  assert.equal(facts.hasCommits, false);
  assert.equal(facts.lastCommit, null);
  assert.equal(facts.branch, 'main');
  assert.equal(facts.detached, false);
  assert.equal(facts.hasRemote, false);
  assert.equal(facts.hasUpstream, false);
  assert.equal(facts.changedCount, 1);
});

test('a clean repo in sync with its upstream is clean with no ahead/behind', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'clean');
  const remote = path.join(root, 'remote.git');
  await mkdir(repo);
  initRepo(repo);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'first']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  const facts = await readGitFacts(repo);

  assert.equal(facts.hasCommits, true);
  assert.equal(facts.branch, 'main');
  assert.equal(facts.hasRemote, true);
  assert.equal(facts.hasUpstream, true);
  assert.equal(facts.changedCount, 0);
  assert.equal(facts.ahead, 0);
  assert.equal(facts.behind, 0);
  assert.equal(facts.lastCommit.message, 'first');
  assert.match(facts.lastCommit.hash, /^[0-9a-f]{40}$/);
  assert.equal(facts.lastCommit.author, 'Git Test');
  assert.ok(!Number.isNaN(Date.parse(facts.lastCommit.date)));
});

test('modified, staged and untracked files all count toward changedCount', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'changed');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'app.js'), 'v1\n');
  await writeFile(path.join(repo, 'notes.txt'), 'notes\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);

  await writeFile(path.join(repo, 'app.js'), 'v2\n');
  await writeFile(path.join(repo, 'staged.txt'), 'staged\n');
  git(repo, ['add', 'staged.txt']);
  await writeFile(path.join(repo, 'untracked.txt'), 'new\n');

  const facts = await readGitFacts(repo);

  assert.equal(facts.changedCount, 3);
});

test('a detached HEAD reports detached true and branch null', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'detached');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);
  git(repo, ['checkout', '-q', '--detach', 'HEAD']);

  const facts = await readGitFacts(repo);

  assert.equal(facts.detached, true);
  assert.equal(facts.branch, null);
  assert.equal(facts.hasCommits, true);
});

test('a repo without a remote has hasRemote false and no upstream', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'solo');
  await mkdir(repo);
  initRepo(repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'one']);

  const facts = await readGitFacts(repo);

  assert.equal(facts.hasRemote, false);
  assert.equal(facts.hasUpstream, false);
  assert.equal(facts.ahead, 0);
  assert.equal(facts.behind, 0);
});

test('ahead and behind are counted against the local upstream', async (t) => {
  const root = await tempRoot(t);
  const repo = path.join(root, 'diverged');
  const remote = path.join(root, 'remote.git');
  const other = path.join(root, 'other-clone');
  await mkdir(repo);
  initRepo(repo);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  // Two local commits that never reach the remote: ahead 2.
  for (const n of [1, 2]) {
    await writeFile(path.join(repo, `local-${n}.txt`), `${n}\n`);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', `local ${n}`]);
  }

  // One commit pushed from a throwaway clone: behind 1, without a reset that
  // would discard work (AGENTS.md).
  git(root, ['clone', '-q', remote, other]);
  git(other, ['config', '--local', 'user.name', 'Git Test']);
  git(other, ['config', '--local', 'user.email', 'git@example.invalid']);
  await writeFile(path.join(other, 'remote-only.txt'), 'x\n');
  git(other, ['add', '-A']);
  git(other, ['commit', '-q', '-m', 'remote work']);
  git(other, ['push', '-q', 'origin', 'main']);
  git(repo, ['fetch', '-q', 'origin']);

  const facts = await readGitFacts(repo);

  assert.equal(facts.ahead, 2);
  assert.equal(facts.behind, 1);
});

test('configureGitEnvironment turns off every interactive prompt', () => {
  // TECH_SPEC §6.1: set on process.env at server start, never through
  // simpleGit().env(), which rejects entries like GIT_PAGER (AGENTS.md).
  const env = { GIT_TERMINAL_PROMPT: '1', GCM_INTERACTIVE: 'auto', OTHER: 'kept' };

  configureGitEnvironment(env);

  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GCM_INTERACTIVE, 'never');
  assert.equal(env.OTHER, 'kept');
});
