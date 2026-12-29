import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { bootstrap, startServer } from '../server/index.js';

// Ticket 07 / TECH_SPEC §10.2: a repo git cannot read keeps its row with
// `error: { code, message }` (TECH_SPEC §4.4) and a missing root becomes a
// warning, while the rest of the scan still arrives. Driven over HTTP so the
// route, the cache and the envelope are exercised together.
//
// The broken repo is a `.git` file pointing at a folder that does not exist:
// git refuses it with `fatal: gitfile does not point to a valid repository`,
// which is the same shape as a corrupt or half-cloned repo. It is built inside
// a temp directory, never in a real project folder.
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
}

let root;
let dataDir;
let server;
let origin;
let healthyPath;
let brokenPath;
let missingPath;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-broken-'));
  dataDir = path.join(root, 'data');
  healthyPath = path.join(root, 'projects', 'healthy');
  brokenPath = path.join(root, 'projects', 'broken');
  missingPath = path.join(root, 'projects', 'gone');

  await mkdir(dataDir, { recursive: true });
  await mkdir(healthyPath, { recursive: true });
  await mkdir(brokenPath, { recursive: true });

  git(healthyPath, ['init', '-q', '-b', 'main']);
  git(healthyPath, ['config', '--local', 'user.name', 'Error Test']);
  git(healthyPath, ['config', '--local', 'user.email', 'error@example.invalid']);
  await writeFile(path.join(healthyPath, 'README.md'), '# healthy\n');
  git(healthyPath, ['add', '-A']);
  git(healthyPath, ['commit', '-q', '-m', 'healthy fixture']);

  await writeFile(path.join(brokenPath, '.git'), 'gitdir: nowhere-at-all\n');

  const config = {
    port: 4173,
    gitRoots: [path.join(root, 'projects'), missingPath],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

  const { store } = await bootstrap({ env: { ...process.env, HUB_DATA_DIR: dataDir } });
  server = await startServer({ port: 0, store });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

test('one unreadable repo keeps its row with an error and does not fail the scan', async () => {
  const res = await fetch(`${origin}/api/projects`);
  const body = await res.json();

  assert.equal(res.status, 200);

  const healthy = body.projects.find((project) => project.path === healthyPath);
  const broken = body.projects.find((project) => project.path === brokenPath);

  assert.ok(healthy, 'the readable repo is still listed');
  assert.equal(healthy.error, null);
  assert.equal(healthy.git.branch, 'main');

  assert.ok(broken, 'the unreadable repo keeps its row instead of vanishing');
  assert.equal(broken.type, 'git');
  assert.equal(typeof broken.error?.code, 'string');
  assert.equal(typeof broken.error?.message, 'string');
  assert.ok(broken.error.message.length > 0, 'the detail panel needs a cause to show');
});

test('the missing root is a warning next to the projects that did arrive', async () => {
  const body = await (await fetch(`${origin}/api/projects`)).json();

  assert.equal(body.warnings.length, 1);
  assert.equal(body.warnings[0].path, missingPath);
  assert.match(body.warnings[0].message, /not found|cannot|read/i);
});
