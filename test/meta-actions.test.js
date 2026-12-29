import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MetaActionError, createMetaActionsService } from '../server/metaActions.js';

// PATCH /api/projects/meta's decisions live in server/metaActions.js (AGENTS.md:
// the route only validates and calls a service). These tests pin the cache
// contract from TECH_SPEC §5: an action on one project only replaces that row,
// and only a hide drops one — nothing invalidates the whole cache any more.

const HIDDEN = 'C:\\Projects\\hidden-one';
const GONE = 'C:\\Projects\\vanished';

function makeFakeProjectService({ known = null, hiddenPaths = [], item = null, readOne = null } = {}) {
  const calls = [];
  const patchedRows = [];
  // A real patchMeta rewrites hiddenPaths, so the fake tracks the same state
  // rather than always answering from the initial list.
  const hidden = new Set(hiddenPaths.map((entry) => entry.toLowerCase()));

  const projectService = {
    metaService: {
      readMeta: async () => ({ manualLocalProjects: [], hiddenPaths: [...hidden], items: {} }),
      patchMeta: async ({ path: targetPath, changes }) => {
        calls.push(['patchMeta', targetPath, changes]);
        if (changes.hidden === true) hidden.add(targetPath.toLowerCase());
        if (changes.hidden === false) hidden.delete(targetPath.toLowerCase());
        return { meta: {}, item, hidden: hidden.has(targetPath.toLowerCase()) };
      },
    },
    getProject: async (targetPath) => {
      calls.push(['getProject', targetPath]);
      return known;
    },
    readOne: async (targetPath) => {
      calls.push(['readOne', targetPath]);
      return readOne;
    },
    updateProject: (project, targetPath = project?.path) => {
      calls.push(['updateProject', project?.path ?? null, targetPath ?? null]);
      patchedRows.push(project);
    },
    invalidate: () => {
      calls.push(['invalidate']);
    },
  };

  return { projectService, calls, patchedRows };
}

test('a normal patch rebuilds the cached row from the item and never invalidates the cache', async () => {
  const known = {
    path: 'C:\\Projects\\local-a',
    name: 'local-a',
    type: 'local',
    source: 'scan',
    pinned: false,
    tags: ['lama'],
    note: '',
    git: null,
    local: { status: 'In Progress', fileCount: 2, fileCountCapped: false },
  };
  const item = { pinned: true, tags: ['kuliah', 'php'], note: 'catatan', localStatus: 'Review', mode: null };
  const { projectService, calls, patchedRows } = makeFakeProjectService({ known, item });
  const actions = createMetaActionsService({ projectService });

  const result = await actions.patchProjectMeta({
    path: known.path,
    changes: { pinned: true, tags: ['kuliah', 'php'], note: 'catatan', localStatus: 'Review' },
  });

  assert.equal(result.project.path, known.path);
  assert.equal(result.project.pinned, true);
  assert.deepEqual(result.project.tags, ['kuliah', 'php']);
  assert.equal(result.project.note, 'catatan');
  assert.equal(result.project.local.status, 'Review');
  // The file facts survive the swap.
  assert.equal(result.project.local.fileCount, 2);
  // The tags array is a copy, not the metadata item's own array.
  assert.notEqual(result.project.tags, item.tags);
  assert.deepEqual(calls, [
    ['getProject', known.path],
    ['patchMeta', known.path, { pinned: true, tags: ['kuliah', 'php'], note: 'catatan', localStatus: 'Review' }],
    ['updateProject', known.path, known.path],
  ]);
  assert.equal(patchedRows.length, 1);
});

test('a known project with no metadata item answers the cached row unchanged', async () => {
  const known = { path: 'C:\\Projects\\local-a', name: 'local-a', type: 'local', pinned: false, tags: [], note: '' };
  const { projectService, calls } = makeFakeProjectService({ known, item: null });
  const actions = createMetaActionsService({ projectService });

  const result = await actions.patchProjectMeta({ path: known.path, changes: { hidden: false } });

  assert.equal(result.project, known);
  assert.equal(calls.some(([name]) => name === 'updateProject' || name === 'invalidate'), false);
});

test('hidden: true removes only that row and answers { project: null }', async () => {
  const known = { path: 'C:\\Projects\\local-a', name: 'local-a', type: 'local' };
  const { projectService, calls } = makeFakeProjectService({ known, item: null, hiddenPaths: [] });
  projectService.metaService.patchMeta = async () => ({ meta: {}, item: null, hidden: true });
  const actions = createMetaActionsService({ projectService });

  const result = await actions.patchProjectMeta({ path: known.path, changes: { hidden: true } });

  assert.deepEqual(result, { project: null });
  assert.deepEqual(calls.at(-1), ['updateProject', null, known.path]);
  assert.equal(calls.some(([name]) => name === 'invalidate'), false);
});

test('hidden: false on a hidden path re-reads that one project and swaps it in, without invalidating', async () => {
  const restored = { path: HIDDEN, name: 'hidden-one', type: 'local', source: 'scan', pinned: false, tags: [], note: '' };
  const { projectService, calls } = makeFakeProjectService({
    known: null,
    hiddenPaths: [HIDDEN],
    item: null,
    readOne: restored,
  });
  const actions = createMetaActionsService({ projectService });

  const result = await actions.patchProjectMeta({ path: HIDDEN, changes: { hidden: false } });

  assert.equal(result.project, restored);
  assert.deepEqual(calls, [
    ['getProject', HIDDEN],
    ['patchMeta', HIDDEN, { hidden: false }],
    ['readOne', HIDDEN],
    ['updateProject', HIDDEN, HIDDEN],
  ]);
});

test('hidden: false on a hidden path whose folder has vanished answers { project: null }', async () => {
  const { projectService, calls } = makeFakeProjectService({
    known: null,
    hiddenPaths: [HIDDEN],
    item: null,
    readOne: null,
  });
  const actions = createMetaActionsService({ projectService });

  const result = await actions.patchProjectMeta({ path: HIDDEN, changes: { hidden: false } });

  assert.deepEqual(result, { project: null });
  assert.equal(calls.some(([name]) => name === 'invalidate'), false);
  assert.equal(calls.some(([name, project]) => name === 'updateProject' && project === null), false);
});

test('an unknown path answers MetaActionError PROJECT_NOT_FOUND with 404', async () => {
  for (const changes of [{ pinned: true }, { hidden: true }, { hidden: false }, {}]) {
    const { projectService, calls } = makeFakeProjectService({ known: null, hiddenPaths: [HIDDEN] });
    const actions = createMetaActionsService({ projectService });

    await assert.rejects(
      () => actions.patchProjectMeta({ path: GONE, changes }),
      (error) => {
        assert.ok(error instanceof MetaActionError);
        assert.equal(error.code, 'PROJECT_NOT_FOUND');
        assert.equal(error.httpStatus, 404);
        return true;
      },
    );
    // Nothing was written for a path the server does not know.
    assert.equal(calls.some(([name]) => name === 'patchMeta'), false);
  }
});

test('a refused value propagates the metadata service error untouched', async () => {
  const error = Object.assign(new Error('localStatus must be one of: In Progress, Review, Done, Archive.'), {
    code: 'VALIDATION_ERROR',
    httpStatus: 400,
  });
  const known = { path: 'C:\\Projects\\local-a', name: 'local-a', type: 'local' };
  const { projectService } = makeFakeProjectService({ known });
  projectService.metaService.patchMeta = async () => {
    throw error;
  };
  const actions = createMetaActionsService({ projectService });

  await assert.rejects(() => actions.patchProjectMeta({ path: known.path, changes: { localStatus: 'Selesai' } }), (thrown) => {
    assert.equal(thrown, error);
    assert.equal(thrown.code, 'VALIDATION_ERROR');
    assert.equal(thrown.httpStatus, 400);
    return true;
  });
});
