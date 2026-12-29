import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addIgnoredFolder,
  applyIgnoredFolders,
  ignoredChanged,
  ignoredFoldersList,
  removeIgnoredFolder,
  validateIgnoredEntry,
} from '../src/lib/ignoredFolders.js';

// Expected values come from TECH_SPEC §4.1 (`ignoredFolders` is a list of
// folder NAMES, matched case-insensitively) and DESIGN.md > Settings > Ignored
// Folders. None of them are derived from the code under test.

function baseConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: ['C:\\Projects'],
    localRoots: ['C:\\Local'],
    maxDepth: 2,
    ignoredFolders: ['node_modules', '.venv'],
    editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true }],
    ...overrides,
  };
}

describe('ignoredFoldersList', () => {
  test('returns the folder names from the config', () => {
    assert.deepEqual(ignoredFoldersList(baseConfig()), ['node_modules', '.venv']);
  });

  test('answers an empty list when the config has no usable list', () => {
    assert.deepEqual(ignoredFoldersList({}), []);
    assert.deepEqual(ignoredFoldersList({ ignoredFolders: 'node_modules' }), []);
    assert.deepEqual(ignoredFoldersList(null), []);
  });

  test('skips entries that are not names', () => {
    assert.deepEqual(ignoredFoldersList({ ignoredFolders: ['dist', '', '  ', 42, null] }), ['dist']);
  });

  test('returns a copy, so editing it cannot change the config it came from', () => {
    const config = baseConfig();
    const list = ignoredFoldersList(config);
    list.push('build');

    assert.deepEqual(config.ignoredFolders, ['node_modules', '.venv']);
  });
});

describe('validateIgnoredEntry', () => {
  test('accepts plain folder names', () => {
    for (const name of ['node_modules', '.venv', 'dist', 'build', 'vendor']) {
      assert.equal(validateIgnoredEntry(name), null, name);
    }
  });

  test('rejects an empty name with a message', () => {
    for (const name of ['', '   ', '\t']) {
      const error = validateIgnoredEntry(name);
      assert.equal(typeof error, 'string', JSON.stringify(name));
      assert.ok(error.length > 0);
    }
  });

  test('rejects anything that looks like a path', () => {
    for (const name of ['a/b', 'a\\b', 'C:foo', 'C:\\Projects\\dist', 'C:/Projects/dist', './dist']) {
      assert.equal(validateIgnoredEntry(name), 'Enter a folder name, not a path.', name);
    }
  });

  test('rejects a non-string value', () => {
    assert.equal(typeof validateIgnoredEntry(undefined), 'string');
    assert.equal(typeof validateIgnoredEntry(42), 'string');
  });
});

describe('addIgnoredFolder', () => {
  test('appends the trimmed name and returns a new list', () => {
    const list = ['node_modules'];
    const result = addIgnoredFolder(list, '  dist  ');

    assert.deepEqual(result, { list: ['node_modules', 'dist'], error: null });
    assert.deepEqual(list, ['node_modules']);
  });

  test('a name already in the list in another case is not stored twice', () => {
    const result = addIgnoredFolder(['Dist', 'build'], 'dist');

    assert.deepEqual(result, { list: ['Dist', 'build'], error: null });
  });

  test('the first spelling wins', () => {
    const result = addIgnoredFolder(['node_modules'], 'Dist');
    const again = addIgnoredFolder(result.list, 'DIST');

    assert.deepEqual(again.list, ['node_modules', 'Dist']);
  });

  test('an empty name is refused and leaves the list alone', () => {
    const result = addIgnoredFolder(['dist'], '   ');

    assert.equal(result.error, 'Enter a folder name.');
    assert.deepEqual(result.list, ['dist']);
  });

  test('a path is refused and leaves the list alone', () => {
    for (const name of ['a/b', 'a\\b', 'C:foo']) {
      const result = addIgnoredFolder(['dist'], name);

      assert.equal(result.error, 'Enter a folder name, not a path.', name);
      assert.deepEqual(result.list, ['dist']);
    }
  });
});

describe('removeIgnoredFolder', () => {
  test('removes a name regardless of letter case', () => {
    const list = ['node_modules', 'Dist', 'build'];

    assert.deepEqual(removeIgnoredFolder(list, 'dist'), ['node_modules', 'build']);
    assert.deepEqual(list, ['node_modules', 'Dist', 'build']);
  });

  test('a name that is not in the list changes nothing', () => {
    assert.deepEqual(removeIgnoredFolder(['dist'], 'build'), ['dist']);
  });
});

describe('applyIgnoredFolders', () => {
  test('replaces the list and keeps every other field of the config', () => {
    const config = baseConfig();
    const draft = applyIgnoredFolders(config, ['dist', 'build']);

    assert.deepEqual(draft, baseConfig({ ignoredFolders: ['dist', 'build'] }));
    assert.equal(draft.port, 4173);
    assert.equal(draft.maxDepth, 2);
    assert.deepEqual(draft.editors, config.editors);
    assert.deepEqual(draft.gitRoots, ['C:\\Projects']);
    assert.deepEqual(draft.localRoots, ['C:\\Local']);
  });

  test('never mutates the config or the list it was given', () => {
    const config = baseConfig();
    const list = ['dist'];
    const draft = applyIgnoredFolders(config, list);

    draft.ignoredFolders.push('build');
    assert.deepEqual(config.ignoredFolders, ['node_modules', '.venv']);
    assert.deepEqual(list, ['dist']);
  });

  test('an empty list is a valid draft', () => {
    assert.deepEqual(applyIgnoredFolders(baseConfig(), []).ignoredFolders, []);
  });
});

describe('ignoredChanged', () => {
  test('is false when nothing changed', () => {
    const config = baseConfig();

    assert.equal(ignoredChanged(config, config), false);
    assert.equal(ignoredChanged(applyIgnoredFolders(config, ['node_modules', '.venv']), config), false);
  });

  test('compares names case-insensitively and ignores order', () => {
    const saved = baseConfig();

    assert.equal(ignoredChanged(baseConfig({ ignoredFolders: ['NODE_MODULES', '.venv'] }), saved), false);
    assert.equal(ignoredChanged(baseConfig({ ignoredFolders: ['.venv', 'node_modules'] }), saved), false);
  });

  test('is true when a name is added', () => {
    assert.equal(ignoredChanged(baseConfig({ ignoredFolders: ['node_modules', '.venv', 'dist'] }), baseConfig()), true);
  });

  test('is true when a name is removed', () => {
    assert.equal(ignoredChanged(baseConfig({ ignoredFolders: ['node_modules'] }), baseConfig()), true);
  });

  test('is true when a name is swapped for another one', () => {
    assert.equal(ignoredChanged(baseConfig({ ignoredFolders: ['node_modules', 'dist'] }), baseConfig()), true);
  });

  test('is false without a draft', () => {
    assert.equal(ignoredChanged(null, baseConfig()), false);
  });
});

describe('the draft shared by all three Settings sections', () => {
  // SettingsModal builds one draft from the three sections and compares it
  // with the saved config before discarding: rootsChanged || editorsChanged ||
  // ignoredChanged. A change in Ignored Folders alone must trip it, and the
  // other two sections must stay untouched by it.
  test('an ignored-only edit is detected while the other sections stay equal', async () => {
    const { applyRows, rootsChanged, workspaceRows } = await import('../src/lib/workspaceRoots.js');
    const { applyEditors, editorRows, editorsChanged } = await import('../src/lib/editors.js');

    const config = baseConfig();
    const draft = applyIgnoredFolders(
      applyEditors(applyRows(config, workspaceRows(config)), editorRows(config)),
      ['node_modules', 'dist'],
    );

    assert.equal(rootsChanged(draft, config), false);
    assert.equal(editorsChanged(draft, config), false);
    assert.equal(ignoredChanged(draft, config), true);
  });
});
