import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// A real folder with one real repo and one missing root: the response has to
// carry both, and the server is driven over HTTP so the route, the guard and
// the cache are exercised together (TECH_SPEC §8.3).
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
}

let root;
let dataDir;
let server;
let origin;
let repoPath;
let missingPath;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-api-'));
  dataDir = path.join(root, 'data');
  repoPath = path.join(root, 'projects', 'repo-api');
  missingPath = path.join(root, 'projects', 'gone');

  await mkdir(path.join(dataDir), { recursive: true });
  await mkdir(repoPath, { recursive: true });
  git(repoPath, ['init', '-q', '-b', 'main']);
  git(repoPath, ['config', '--local', 'user.name', 'API Test']);
  git(repoPath, ['config', '--local', 'user.email', 'api@example.invalid']);
  await writeFile(path.join(repoPath, 'README.md'), '# api\n');
  git(repoPath, ['add', '-A']);
  git(repoPath, ['commit', '-q', '-m', 'api fixture']);

  const config = {
    port: 4173,
    gitRoots: [path.join(root, 'projects'), missingPath],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  // The real startup path, so the route reads the same store the app reads:
  // HUB_DATA_DIR pins config.json to the fixture directory (TECH_SPEC §4.3).
  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

test('GET /api/projects replies with projects, warnings and scannedAt', async () => {
  const res = await fetch(`${origin}/api/projects`);

  assert.equal(res.status, 200);
  const body = await res.json();

  assert.deepEqual(Object.keys(body).sort(), ['projects', 'scannedAt', 'warnings']);
  assert.equal(body.projects.length, 1);
  assert.equal(body.projects[0].path, repoPath);
  assert.equal(body.projects[0].git.branch, 'main');
  assert.equal(body.projects[0].git.hasCommits, true);
  assert.equal(body.warnings.length, 1);
  assert.equal(body.warnings[0].path, missingPath);
});

test('a second request is answered from the cache with the same scannedAt', async () => {
  const first = await (await fetch(`${origin}/api/projects`)).json();
  const second = await (await fetch(`${origin}/api/projects`)).json();

  assert.equal(second.scannedAt, first.scannedAt);
});

test('?refresh=true scans again and gets a new scannedAt', async () => {
  const first = await (await fetch(`${origin}/api/projects`)).json();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const refreshed = await (await fetch(`${origin}/api/projects?refresh=true`)).json();

  assert.notEqual(refreshed.scannedAt, first.scannedAt);
  assert.equal(refreshed.projects[0].path, repoPath);
});

test('an unknown query value is treated as no refresh, not as an error', async () => {
  const res = await fetch(`${origin}/api/projects?refresh=maybe`);

  assert.equal(res.status, 200);
});

test('a foreign Origin is still rejected before the scan runs', async () => {
  const res = await fetch(`${origin}/api/projects`, {
    headers: { Origin: 'http://evil.test' },
  });

  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, 'FORBIDDEN_ORIGIN');
});
