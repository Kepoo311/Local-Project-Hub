import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addRow,
  applyRows,
  removeRow,
  rootsChanged,
  setRowKinds,
  workspaceRows,
} from '../src/lib/workspaceRoots.js';

// Expected values come from TECH_SPEC §5.1 (one row per monitored folder, the
// two kinds mapping to gitRoots and localRoots, removing only edits config) and
// DESIGN.md > Settings > Workspace Paths. None of them are derived from the code
// under test.

function baseConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true }],
    ...overrides,
  };
}

describe('the Workspace Paths rows', () => {
  test('one folder watched for both kinds is one row with both ticked', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Projects'], localRoots: ['C:\\Projects'] }));

    assert.deepEqual(rows, [{ path: 'C:\\Projects', git: true, local: true }]);
  });

  test('the same folder spelled in another case is still one row', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Projects'], localRoots: ['c:\\projects\\'] }));

    assert.equal(rows.length, 1);
    assert.equal(rows[0].path, 'C:\\Projects', 'the first spelling is what the user sees');
    assert.deepEqual([rows[0].git, rows[0].local], [true, true]);
  });

  test('separate folders keep their own row and kind', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Repos'], localRoots: ['C:\\Docs'] }));

    assert.deepEqual(rows, [
      { path: 'C:\\Repos', git: true, local: false },
      { path: 'C:\\Docs', git: false, local: true },
    ]);
  });

  test('a config without roots has no rows', () => {
    assert.deepEqual(workspaceRows(baseConfig()), []);
    assert.deepEqual(workspaceRows(null), []);
  });
});

describe('changing what a folder is watched for', () => {
  test('Git repos off and Non-Git folders on moves the path between the lists', () => {
    const config = baseConfig({ gitRoots: ['C:\\Projects'] });
    const rows = setRowKinds(workspaceRows(config), 'C:\\Projects', { git: false, local: true });
    const next = applyRows(config, rows);

    assert.deepEqual(next.gitRoots, []);
    assert.deepEqual(next.localRoots, ['C:\\Projects']);
  });

  test('unticking both kinds keeps the row so the error has somewhere to show', () => {
    const rows = setRowKinds(workspaceRows(baseConfig({ gitRoots: ['C:\\Projects'] })), 'C:\\Projects', {
      git: false,
      local: false,
    });

    assert.deepEqual(rows, [{ path: 'C:\\Projects', git: false, local: false }]);
  });

  test('a row with no kind contributes nothing to the config', () => {
    const config = baseConfig({ gitRoots: ['C:\\Keep', 'C:\\Drop'] });
    const rows = setRowKinds(workspaceRows(config), 'C:\\Drop', { git: false, local: false });

    assert.deepEqual(applyRows(config, rows).gitRoots, ['C:\\Keep']);
  });

  test('the move is found case-insensitively', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Projects\\'] }));
    const moved = setRowKinds(rows, 'c:\\projects', { git: false, local: true });
    const next = applyRows(baseConfig(), moved);

    assert.deepEqual(next.gitRoots, []);
    assert.deepEqual(next.localRoots, ['C:\\Projects\\'], 'the spelling on screen is what gets stored');
  });

  test('does not mutate the rows it was given', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Projects'] }));
    setRowKinds(rows, 'C:\\Projects', { git: false, local: true });

    assert.deepEqual(rows, [{ path: 'C:\\Projects', git: true, local: false }]);
  });
});

describe('adding a folder', () => {
  test('a new folder becomes one row', () => {
    const rows = addRow(workspaceRows(baseConfig()), 'C:\\New', { git: true, local: false });

    assert.deepEqual(rows, [{ path: 'C:\\New', git: true, local: false }]);
  });

  test('adding the same folder twice does not duplicate it', () => {
    const once = addRow(workspaceRows(baseConfig()), 'C:\\New', { git: true, local: false });
    const twice = addRow(once, 'c:\\new\\', { git: false, local: true });

    assert.deepEqual(twice, [{ path: 'C:\\New', git: true, local: true }], 'the first spelling is kept');
    assert.deepEqual(applyRows(baseConfig(), twice).gitRoots, ['C:\\New']);
    assert.deepEqual(applyRows(baseConfig(), twice).localRoots, ['C:\\New']);
  });

  test('a folder already in the list only gains the new kind', () => {
    const rows = addRow(workspaceRows(baseConfig({ gitRoots: ['C:\\Projects'] })), 'C:\\Projects', {
      git: true,
      local: true,
    });

    assert.deepEqual(rows, [{ path: 'C:\\Projects', git: true, local: true }]);
  });
});

describe('removing a folder', () => {
  test('drops the row and nothing else', () => {
    const config = baseConfig({
      gitRoots: ['C:\\Keep', 'C:\\Drop'],
      localRoots: ['C:\\Drop', 'C:\\Other'],
    });
    const next = applyRows(config, removeRow(workspaceRows(config), 'C:\\Drop'));

    assert.deepEqual(next.gitRoots, ['C:\\Keep']);
    assert.deepEqual(next.localRoots, ['C:\\Other']);
    assert.deepEqual(
      { ...next, gitRoots: config.gitRoots, localRoots: config.localRoots },
      config,
      'port, maxDepth, ignoredFolders and editors must come back untouched',
    );
  });

  test('removing a folder that is not listed changes nothing', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\A'] }));

    assert.deepEqual(removeRow(rows, 'C:\\Missing'), rows);
  });

  test('does not mutate the rows it was given', () => {
    const rows = workspaceRows(baseConfig({ gitRoots: ['C:\\Drop'] }));
    removeRow(rows, 'C:\\Drop');

    assert.equal(rows.length, 1);
  });
});

describe('knowing whether there is anything unsaved', () => {
  const saved = baseConfig({ gitRoots: ['C:\\A', 'C:\\B'], localRoots: ['C:\\C'] });

  test('an untouched draft is not a change', () => {
    assert.equal(rootsChanged(applyRows(saved, workspaceRows(saved)), saved), false);
    assert.equal(rootsChanged(null, saved), false);
  });

  test('order alone is not a change, because the lists are sets of folders', () => {
    assert.equal(rootsChanged({ ...saved, gitRoots: ['C:\\B', 'C:\\A'] }, saved), false);
  });

  test('moving a folder between the kinds is a change', () => {
    const rows = setRowKinds(workspaceRows(saved), 'C:\\A', { git: false, local: true });

    assert.equal(rootsChanged(applyRows(saved, rows), saved), true);
  });

  test('adding and removing a folder are changes', () => {
    const added = addRow(workspaceRows(saved), 'C:\\New', { git: true, local: false });
    const removed = removeRow(workspaceRows(saved), 'C:\\A');

    assert.equal(rootsChanged(applyRows(saved, added), saved), true);
    assert.equal(rootsChanged(applyRows(saved, removed), saved), true);
  });
});
