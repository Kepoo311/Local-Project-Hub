import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  SKELETON_ROW_COUNT,
  errorCause,
  skeletonRows,
  tableState,
  warningRows,
} from '../src/lib/tableState.js';

// The expected values come from DESIGN.md > Keadaan (the whole table) and
// TECH_SPEC §5 (a missing root becomes a warning, a broken repo keeps its row).
// Paths are synthetic: no test may name a real folder of the user.

const git = (name, { changedCount = 0, error = null } = {}) => ({
  path: `C:\\Projects\\${name}`,
  name,
  type: 'git',
  source: 'scan',
  stack: null,
  lastActivity: null,
  pinned: false,
  tags: [],
  note: '',
  git: { branch: 'main', detached: false, hasCommits: true, hasRemote: true, hasUpstream: true, changedCount, ahead: 0, behind: 0, lastCommit: null },
  local: null,
  error,
});

const PROJECTS = [git('api-gateway', { changedCount: 3 }), git('web-store')];

describe('first load and rescan', () => {
  test('the first load is the skeleton, with eight rows', () => {
    assert.equal(SKELETON_ROW_COUNT, 8);
    assert.equal(skeletonRows().length, 8);
    const state = tableState({ status: 'loading', items: [], hasRoots: true });

    assert.equal(state.mode, 'loading');
    assert.equal(state.scanning, true);
    assert.deepEqual(state.visible, []);
  });

  test('a rescan keeps the rows on screen and says it is scanning', () => {
    const state = tableState({ status: 'refreshing', items: PROJECTS, hasRoots: true });

    assert.equal(state.mode, 'table');
    assert.equal(state.scanning, true);
    assert.deepEqual(state.visible.map((project) => project.name), ['api-gateway', 'web-store']);
  });

  test('a rescan that fails keeps the last good rows and stops saying it is scanning', () => {
    const state = tableState({ status: 'error', items: PROJECTS, hasRoots: true, error: { code: 'GIT_FAILED', message: 'boom' } });

    assert.equal(state.mode, 'table');
    assert.equal(state.scanning, false);
    assert.equal(state.visible.length, 2);
  });

  test('a scan that fails before any row exists shows the error instead of an empty list', () => {
    const state = tableState({ status: 'error', items: [], hasRoots: true, error: { code: 'INTERNAL_ERROR', message: 'boom' } });

    assert.equal(state.mode, 'error');
    assert.equal(state.failure.code, 'INTERNAL_ERROR');
  });
});

describe('empty states', () => {
  test('no watched folder is the empty first screen, even before the scan answers', () => {
    assert.equal(tableState({ status: 'loading', items: [], hasRoots: false }).mode, 'no-folder');
  });

  test('an unknown root count is still loading, not the empty screen', () => {
    assert.equal(tableState({ status: 'loading', items: [], hasRoots: null }).mode, 'loading');
  });

  test('a filter with no match is no-matches, whatever the tab', () => {
    assert.equal(tableState({ status: 'ready', items: PROJECTS, hasRoots: true, tab: 'pinned' }).mode, 'no-matches');
    assert.equal(tableState({ status: 'ready', items: PROJECTS, hasRoots: true, query: 'zzz' }).mode, 'no-matches');
  });

  test('Dirty Only with nothing dirty is clean, not no-matches', () => {
    assert.equal(tableState({ status: 'ready', items: [git('web-store')], hasRoots: true, tab: 'dirty' }).mode, 'clean');
  });

  test('Dirty Only with a dirty repo that the query hides is no-matches', () => {
    const items = [git('api-gateway', { changedCount: 3 })];
    assert.equal(tableState({ status: 'ready', items, hasRoots: true, tab: 'dirty', query: 'zzz' }).mode, 'no-matches');
  });

  test('a scan with no projects at all is the plain empty line', () => {
    assert.equal(tableState({ status: 'ready', items: [], hasRoots: true }).mode, 'empty');
  });
});

describe('warnings', () => {
  test('one row per unreadable root, with its path kept for the message', () => {
    const rows = warningRows([{ path: 'C:\\Gone', message: 'Folder not found. Check it in Settings.' }]);

    assert.equal(rows.length, 1);
    assert.equal(rows[0].path, 'C:\\Gone');
    assert.match(rows[0].message, /not found/i);
  });

  test('the same root reported twice becomes one row, later copy wins', () => {
    // The scan and the config both notice a missing root; two identical rows
    // would push the table down for no reason.
    const rows = warningRows([
      { path: 'C:\\Gone', message: 'Git root not found. Check it in Settings.' },
      { path: 'c:\\gone', message: 'Folder not found. Check it in Settings.' },
    ]);

    assert.equal(rows.length, 1);
    assert.equal(rows[0].message, 'Folder not found. Check it in Settings.');
  });

  test('the same root with different separators is also one row', () => {
    // The config stores forward slashes while the scan reports backslashes on
    // Windows; comparing the raw strings would print the path twice.
    const rows = warningRows([
      { path: 'C:/Gone/', message: 'Git root not found. Check it in Settings.' },
      { path: 'C:\\Gone', message: 'Folder not found. Check it in Settings.' },
    ]);

    assert.equal(rows.length, 1);
  });

  test('two different roots are two rows', () => {
    const rows = warningRows([
      { path: 'C:\\Gone', message: 'Folder not found. Check it in Settings.' },
      { path: 'C:\\Other', message: 'Path is not a folder.' },
    ]);

    assert.equal(rows.length, 2);
  });

  test('a junk entry is skipped instead of rendering an empty row', () => {
    assert.equal(warningRows([null, {}, { path: 'C:\\Gone' }]).length, 1);
    assert.deepEqual(warningRows(null), []);
  });
});

describe('a project that could not be read', () => {
  test('keeps the server cause for the detail panel', () => {
    const cause = errorCause(git('broken', { error: { code: 'GIT_FAILED', message: 'fatal: not a git repository' } }));

    assert.equal(cause.code, 'GIT_FAILED');
    assert.equal(cause.message, 'fatal: not a git repository');
  });

  test('falls back to a sentence when the server sent no message', () => {
    const cause = errorCause(git('broken', { error: { code: 'GIT_FAILED', message: '' } }));

    assert.equal(cause.code, 'GIT_FAILED');
    assert.match(cause.message, /could not be read/i);
  });

  test('is null for a project that was read fine', () => {
    assert.equal(errorCause(git('web-store')), null);
    assert.equal(errorCause(null), null);
  });
});
