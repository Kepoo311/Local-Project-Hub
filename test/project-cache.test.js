import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createProjectService } from '../server/scanner.js';

// A fake scan keeps the cache contract observable: how many scans ran, and
// which scan each caller got back (TECH_SPEC §5 performance).
function createFakeScan() {
  const calls = [];
  const scan = async (options) => {
    calls.push(options);
    // A slow scan lets a second caller arrive while the first is still running.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return {
      projects: [{ path: `C:\\fake\\repo-${calls.length}`, name: `repo-${calls.length}` }],
      warnings: [],
    };
  };
  return { scan, calls };
}

function createFakeStore(config) {
  return { readConfig: async () => config };
}

const CONFIG = { gitRoots: ['C:\\fake'], maxDepth: 2, ignoredFolders: ['node_modules'] };

test('the first request scans and later requests reuse the cached result', async () => {
  const { scan, calls } = createFakeScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  const first = await service.getProjects();
  const second = await service.getProjects();

  assert.equal(calls.length, 1);
  assert.equal(second, first);
  assert.equal(second.projects[0].name, 'repo-1');
  assert.ok(!Number.isNaN(Date.parse(first.scannedAt)));
});

test('the scan receives the roots, depth and ignore list from config', async () => {
  const { scan, calls } = createFakeScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  await service.getProjects();

  assert.deepEqual(calls[0], {
    gitRoots: CONFIG.gitRoots,
    localRoots: [],
    manualLocalProjects: [],
    maxDepth: CONFIG.maxDepth,
    ignoredFolders: CONFIG.ignoredFolders,
    meta: { manualLocalProjects: [], hiddenPaths: [], items: {} },
  });
});

test('local roots and metadata reach the scan, so a manual folder appears without a restart', async () => {
  const { scan, calls } = createFakeScan();
  const store = {
    readConfig: async () => ({ ...CONFIG, localRoots: ['C:\\lokal'] }),
    readMeta: async () => ({
      manualLocalProjects: ['C:\\Tugas'],
      hiddenPaths: [],
      items: {},
    }),
  };
  const service = createProjectService({ store, scan });

  await service.getProjects();

  assert.deepEqual(calls[0].localRoots, ['C:\\lokal']);
  assert.deepEqual(calls[0].manualLocalProjects, ['C:\\Tugas']);
});

test('refresh=true scans again and replaces the cache', async () => {
  const { scan, calls } = createFakeScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  await service.getProjects();
  const refreshed = await service.getProjects({ refresh: true });

  assert.equal(calls.length, 2);
  assert.equal(refreshed.projects[0].name, 'repo-2');
});

test('concurrent requests share the scan that is already running', async () => {
  const { scan, calls } = createFakeScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  // The refresh arrives mid-scan, so it joins that scan instead of starting a
  // second walk over the same folders.
  const [a, b, c] = await Promise.all([
    service.getProjects(),
    service.getProjects(),
    service.getProjects({ refresh: true }),
  ]);

  assert.equal(calls.length, 1);
  assert.equal(a, b);
  assert.equal(b, c);
});

test('a failed scan is not cached, so the next request tries again', async () => {
  let attempts = 0;
  const scan = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('scan exploded');
    return { projects: [], warnings: [] };
  };
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  await assert.rejects(() => service.getProjects(), /scan exploded/);
  const result = await service.getProjects();

  assert.equal(attempts, 2);
  assert.deepEqual(result.projects, []);
});

test('invalidate drops the cache so the next request scans again', async () => {
  const { scan, calls } = createFakeScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  await service.getProjects();
  service.invalidate();
  await service.getProjects();

  assert.equal(calls.length, 2);
});

test('a scan already running when the config changes does not become the cache', async () => {
  // The user saves a new folder while a scan is mid-flight; that scan read the
  // OLD config. It may still answer its own caller, but it must not be stored,
  // or every later request would serve the stale roots (TECH_SPEC §5).
  let releaseScan;
  const calls = [];
  const scan = async () => {
    calls.push(1);
    if (calls.length === 1) await new Promise((resolve) => { releaseScan = resolve; });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { projects: [{ path: `C:\\fake\\repo-${calls.length}`, name: `repo-${calls.length}` }], warnings: [] };
  };
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  const first = service.getProjects();
  // Let the first scan start and reach its await point before invalidating.
  await new Promise((resolve) => setTimeout(resolve, 10));
  service.invalidate();
  releaseScan();

  const stale = await first;
  const fresh = await service.getProjects();

  assert.equal(calls.length, 2, 'the invalidated cache must trigger a new scan');
  assert.equal(fresh.projects[0].name, 'repo-2');
  assert.notEqual(fresh.scannedAt, stale.scannedAt);
});

// The project object a real scan produces has pinned/tags/note/name; the fake
// scan above only carries path and name, so these tests build their own.
function createSeededScan() {
  const calls = [];
  const scan = async () => {
    calls.push(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    return {
      projects: [
        { path: 'C:\\fake\\alfa', name: 'alfa', pinned: false, tags: [], note: '', lastActivity: '2026-01-03T00:00:00.000Z' },
        { path: 'C:\\fake\\beta', name: 'beta', pinned: false, tags: [], note: '', lastActivity: '2026-01-02T00:00:00.000Z' },
        { path: 'C:\\fake\\gamma', name: 'gamma', pinned: false, tags: [], note: '', lastActivity: '2026-01-01T00:00:00.000Z' },
      ],
      warnings: [],
    };
  };
  return { scan, calls };
}

test('updateProject replaces one project, keeps scannedAt and leaves the others untouched', async () => {
  const { scan, calls } = createSeededScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  const before = await service.getProjects();
  const beta = before.projects.find((project) => project.name === 'beta');
  const alfaBefore = before.projects.find((project) => project.name === 'alfa');

  // TECH_SPEC §5 performance: an action on one project only touches that row.
  service.updateProject({ ...beta, pinned: true, tags: ['kerja'], note: 'catatan' });

  const after = await service.getProjects();

  assert.equal(calls.length, 1, 'updating metadata must not trigger a scan');
  assert.equal(after.scannedAt, before.scannedAt);
  assert.deepEqual(after.projects.map((project) => project.name), ['beta', 'alfa', 'gamma']);
  assert.deepEqual(after.projects[0], { ...beta, pinned: true, tags: ['kerja'], note: 'catatan' });
  // The neighbour is the very same object, not a rebuilt copy.
  assert.equal(after.projects.find((project) => project.name === 'alfa'), alfaBefore);
  assert.deepEqual(after.warnings, before.warnings);
});

test('updateProject(null) removes the project from the cache', async () => {
  const { scan, calls } = createSeededScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  await service.getProjects();
  service.updateProject(null, 'C:\\FAKE\\Beta');

  const after = await service.getProjects();

  assert.equal(calls.length, 1);
  assert.deepEqual(after.projects.map((project) => project.name), ['alfa', 'gamma']);
});

test('updateProject with no cache yet is a no-op', async () => {
  const { scan, calls } = createSeededScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  // Nothing has been scanned, so there is no row to replace and no reason to
  // start a scan: the next getProjects does that.
  service.updateProject({ path: 'C:\\fake\\alfa', name: 'alfa', pinned: true });
  service.updateProject(null, 'C:\\fake\\beta');

  assert.equal(calls.length, 0);

  const result = await service.getProjects();
  assert.equal(calls.length, 1);
  assert.deepEqual(result.projects.map((project) => project.name), ['alfa', 'beta', 'gamma']);
});

test('getProject finds a cached project by pathKey and null for an unknown one', async () => {
  const { scan, calls } = createSeededScan();
  const service = createProjectService({ store: createFakeStore(CONFIG), scan });

  // No cache yet: getProject asks for one instead of answering null.
  const found = await service.getProject('C:\\FAKE\\Beta');
  assert.equal(calls.length, 1);
  assert.equal(found.name, 'beta');

  const again = await service.getProject('c:/fake/gamma');
  assert.equal(calls.length, 1);
  assert.equal(again.name, 'gamma');

  assert.equal(await service.getProject('C:\\fake\\tidak-ada'), null);
});
