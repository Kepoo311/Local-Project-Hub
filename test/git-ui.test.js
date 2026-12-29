import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  GIT_ACTION_LABELS,
  RUNNING_VERBS,
  gitActionRunning,
  gitActionToast,
  pullToastMessage,
  fetchToastMessage,
} from '../src/lib/gitActions.js';
import { rowMenuActions, rowMenuItemLabel, rowMenuItems } from '../src/lib/rowMenu.js';

// DESIGN.md > Baris project and > Panel detail: Git: the menu and the detail
// panel both run Fetch and Pull, so the labels, the running text and the toast
// wording live in one tested module (src/lib/gitActions.js) that both halves
// read. Pure data, no React (AGENTS.md).

const gitProject = { path: 'C:/fixtures/siakadu', name: 'SIAKADU', type: 'git', source: 'scan' };

describe('the `…` menu of a Git row (ticket 01)', () => {
  test('a scanned Git project lists Fetch, Pull, Copy Path, Hide in that order', () => {
    assert.deepEqual(rowMenuActions(gitProject), ['fetch', 'pull', 'copy-path', 'hide']);
  });

  test('a manual Git project still gets Fetch and Pull, and Remove from List last', () => {
    assert.deepEqual(rowMenuActions({ ...gitProject, source: 'manual' }), ['fetch', 'pull', 'copy-path', 'remove-from-list']);
  });

  test('a Local project keeps Copy Path, Convert to Git Repo and Remove from List only', () => {
    assert.deepEqual(
      rowMenuActions({ ...gitProject, type: 'local', git: null }),
      ['copy-path', 'convert-to-git', 'remove-from-list'],
    );
  });

  test('the items carry Fetch and Pull labels and are disabled while that action runs', () => {
    const idle = rowMenuItems(gitProject, []);
    assert.deepEqual(
      idle.map((item) => item.label),
      ['Fetch', 'Pull', 'Copy Path', 'Hide'],
    );
    assert.equal(idle.every((item) => item.disabled === false), true);

    const fetching = rowMenuItems(gitProject, [{ path: gitProject.path, action: 'fetch' }]);
    assert.deepEqual(fetching.map((item) => item.label), ['Fetching…', 'Pull', 'Copy Path', 'Hide']);
    assert.equal(fetching[0].disabled, true);
    assert.equal(fetching[1].disabled, true, 'both git actions are disabled while one runs');

    const pulling = rowMenuItems(gitProject, [{ path: gitProject.path, action: 'pull' }]);
    assert.deepEqual(pulling.map((item) => item.label), ['Fetch', 'Pulling…', 'Copy Path', 'Hide']);
    assert.equal(pulling[1].disabled, true);
    assert.equal(pulling[0].disabled, true, 'both git actions are disabled while one runs');
  });

  test('Copy Path and Hide stay usable while a git action runs', () => {
    const items = rowMenuItems(gitProject, [{ path: gitProject.path, action: 'fetch' }]);
    assert.equal(items.find((item) => item.key === 'copy-path').disabled, false);
    assert.equal(items.find((item) => item.key === 'hide').disabled, false);
  });
});

describe('rowMenuItemLabel for the new actions', () => {
  test('uses the exact DESIGN.md strings', () => {
    assert.equal(rowMenuItemLabel('fetch'), 'Fetch');
    assert.equal(rowMenuItemLabel('pull'), 'Pull');
  });
});

describe('running labels and disabled state', () => {
  test('the three labels match DESIGN.md > Keadaan', () => {
    assert.equal(GIT_ACTION_LABELS.fetch, 'Fetch');
    assert.equal(GIT_ACTION_LABELS.pull, 'Pull');
    assert.equal(GIT_ACTION_LABELS.fetching, 'Fetching…');
    assert.equal(GIT_ACTION_LABELS.pulling, 'Pulling…');
  });

  test('a running action disables both git actions, and the running one gets its -ing label', () => {
    assert.deepEqual(gitActionRunning(null), { fetch: false, pull: false });
    assert.deepEqual(gitActionRunning({ path: gitProject.path, action: 'fetch' }), { fetch: true, pull: true, running: 'fetch' });
    assert.deepEqual(gitActionRunning({ path: gitProject.path, action: 'pull' }), { fetch: true, pull: true, running: 'pull' });
  });

  test('a run on another repo does not disable this row', () => {
    assert.deepEqual(gitActionRunning({ path: 'C:/fixtures/other', action: 'fetch' }, gitProject.path), {
      fetch: false,
      pull: false,
    });
  });

  test('the running state compares paths case-insensitively and with any separator', () => {
    assert.deepEqual(gitActionRunning({ path: 'c:/FIXTURES/SIAKADU/', action: 'pull' }, gitProject.path), {
      fetch: true,
      pull: true,
      running: 'pull',
    });
  });

  test('a list of running actions matches per repo, so two repos can run at once', () => {
    const running = [
      { path: 'C:/fixtures/other', action: 'fetch' },
      { path: gitProject.path, action: 'pull' },
    ];

    assert.deepEqual(gitActionRunning(running, gitProject.path), { fetch: true, pull: true, running: 'pull' });
    assert.deepEqual(gitActionRunning(running, 'C:/fixtures/other'), { fetch: true, pull: true, running: 'fetch' });
    assert.deepEqual(gitActionRunning(running, 'C:/fixtures/third'), { fetch: false, pull: false });
    assert.deepEqual(gitActionRunning([], gitProject.path), { fetch: false, pull: false });
  });

  test('RUNNING_VERBS names the verb for each action', () => {
    assert.deepEqual(RUNNING_VERBS, { fetch: 'Fetching…', pull: 'Pulling…' });
  });
});

describe('toast wording (ticket 01 notes)', () => {
  test('fetch names the project and says fetched', () => {
    assert.equal(fetchToastMessage(gitProject), '"SIAKADU" fetched.');
  });

  test('pull names the project and the file count, singular and plural', () => {
    assert.equal(pullToastMessage(gitProject, 0), '"SIAKADU" pulled. No files changed.');
    assert.equal(pullToastMessage(gitProject, 1), '"SIAKADU" pulled. 1 file changed.');
    assert.equal(pullToastMessage(gitProject, 2), '"SIAKADU" pulled. 2 files changed.');
  });

  test('a missing name falls back to the folder name instead of printing undefined', () => {
    assert.equal(fetchToastMessage({ path: 'C:/fixtures/no-name' }), '"no-name" fetched.');
    assert.equal(pullToastMessage({ path: 'C:/fixtures/no-name' }, 3), '"no-name" pulled. 3 files changed.');
    assert.equal(fetchToastMessage({}), '"Project" fetched.');
  });

  test('a negative or non-numeric count is treated as zero', () => {
    assert.equal(pullToastMessage(gitProject, -1), '"SIAKADU" pulled. No files changed.');
    assert.equal(pullToastMessage(gitProject, null), '"SIAKADU" pulled. No files changed.');
  });
});

describe('gitActionToast', () => {
  test('fetch success is a success toast naming the project', () => {
    assert.deepEqual(gitActionToast('fetch', gitProject, {}), { kind: 'success', message: '"SIAKADU" fetched.' });
  });

  test('pull success is a success toast naming the project and the changed files', () => {
    assert.deepEqual(gitActionToast('pull', gitProject, { filesChanged: 1 }), {
      kind: 'success',
      message: '"SIAKADU" pulled. 1 file changed.',
    });
    assert.deepEqual(gitActionToast('pull', gitProject, { filesChanged: 0 }), {
      kind: 'success',
      message: '"SIAKADU" pulled. No files changed.',
    });
  });
});
