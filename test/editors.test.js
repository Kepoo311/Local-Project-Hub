import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addEditorRow,
  applyEditors,
  editorErrors,
  editorRows,
  editorsChanged,
  removeEditorRow,
  toggleEditorRow,
  truncateMiddle,
  updateEditorRow,
  validateEditorRow,
} from '../src/lib/editors.js';
import { enabledEditors, splitRowEditors } from '../src/lib/rowActions.js';

// Expected values come from TECH_SPEC §4.1 (the editors table: unique id made
// by the server, name/command not empty, args must contain {path}) and
// DESIGN.md > Settings > Custom Editors. None are derived from the code under
// test.

function baseConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules'],
    editors: [
      { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true },
    ],
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const entry of Object.values(value)) deepFreeze(entry);
  }
  return value;
}

describe('the Custom Editors rows', () => {
  test('every configured editor becomes one row in order', () => {
    const rows = editorRows(baseConfig());

    assert.deepEqual(rows, [
      { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true },
    ]);
  });

  test('a missing enabled flag counts as on, because the server defaults it to true', () => {
    const rows = editorRows(baseConfig({ editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}' }] }));

    assert.equal(rows[0].enabled, true);
  });

  test('a disabled editor keeps its off flag', () => {
    const rows = editorRows(
      baseConfig({ editors: [{ id: 'cursor', name: 'Cursor', command: 'cursor', args: '{path}', enabled: false }] }),
    );

    assert.equal(rows[0].enabled, false);
  });

  test('a config without editors has no rows', () => {
    assert.deepEqual(editorRows(baseConfig({ editors: [] })), []);
    assert.deepEqual(editorRows({}), []);
    assert.deepEqual(editorRows(null), []);
  });

  test('building rows does not mutate or alias the loaded config', () => {
    const config = deepFreeze(baseConfig());
    const rows = editorRows(config);
    rows[0].name = 'Changed';

    assert.equal(config.editors[0].name, 'VS Code');
  });
});

describe('adding, updating, toggling and removing editor rows', () => {
  test('a new row is appended without an id and starts enabled', () => {
    const rows = addEditorRow(editorRows(baseConfig()), { name: 'Zed', command: 'zed', args: '{path}' });

    assert.equal(rows.length, 3);
    assert.deepEqual(rows[2], { id: null, name: 'Zed', command: 'zed', args: '{path}', enabled: true });
  });

  test('a new row with nothing typed still exists so its errors have somewhere to show', () => {
    const rows = addEditorRow([], {});

    assert.deepEqual(rows, [{ id: null, name: '', command: '', args: '', enabled: true }]);
  });

  test('adding does not mutate the rows it was given', () => {
    const rows = deepFreeze(editorRows(baseConfig()));
    const next = addEditorRow(rows, { name: 'Zed', command: 'zed', args: '{path}' });

    assert.equal(rows.length, 2);
    assert.equal(next.length, 3);
  });

  test('updating a row changes only the given fields and keeps the id', () => {
    const rows = updateEditorRow(editorRows(baseConfig()), 0, { name: 'VS Code Insiders', command: 'code-insiders' });

    assert.deepEqual(rows[0], {
      id: 'vscode',
      name: 'VS Code Insiders',
      command: 'code-insiders',
      args: '{path}',
      enabled: true,
    });
    assert.deepEqual(rows[1], baseConfig().editors[1]);
  });

  test('updating an index that is not there changes nothing', () => {
    const rows = editorRows(baseConfig());

    assert.deepEqual(updateEditorRow(rows, 9, { name: 'Nope' }), rows);
  });

  test('updating does not mutate the rows it was given', () => {
    const rows = deepFreeze(editorRows(baseConfig()));
    const next = updateEditorRow(rows, 0, { args: '--new-window {path}' });

    assert.equal(rows[0].args, '{path}');
    assert.equal(next[0].args, '--new-window {path}');
  });

  test('toggling flips only the enabled flag of the chosen row', () => {
    const rows = toggleEditorRow(editorRows(baseConfig()), 1, false);

    assert.equal(rows[1].enabled, false);
    assert.equal(rows[0].enabled, true);
    assert.equal(toggleEditorRow(rows, 1, true)[1].enabled, true);
  });

  test('toggling without a value flips the current flag', () => {
    const rows = toggleEditorRow(editorRows(baseConfig()), 0);

    assert.equal(rows[0].enabled, false);
    assert.equal(toggleEditorRow(rows, 0)[0].enabled, true);
  });

  test('toggling does not mutate the rows it was given', () => {
    const rows = deepFreeze(editorRows(baseConfig()));
    toggleEditorRow(rows, 0, false);

    assert.equal(rows[0].enabled, true);
  });

  test('removing drops the chosen row and keeps the rest in order', () => {
    const rows = removeEditorRow(editorRows(baseConfig()), 0);

    assert.deepEqual(
      rows.map((row) => row.id),
      ['terminal'],
    );
  });

  test('removing does not mutate the rows it was given', () => {
    const rows = deepFreeze(editorRows(baseConfig()));
    removeEditorRow(rows, 0);

    assert.equal(rows.length, 2);
  });
});

describe('turning editor rows back into a config', () => {
  test('the complete config comes back with only the editors replaced', () => {
    const config = baseConfig({ gitRoots: ['C:\\Projects'], localRoots: ['C:\\Docs'], maxDepth: 4 });
    const next = applyEditors(config, editorRows(config));

    assert.deepEqual(next, config);
  });

  test('an existing editor keeps its id; a new one is sent without an id so the server derives it', () => {
    const config = baseConfig();
    const rows = addEditorRow(editorRows(config), { name: 'Sublime Text', command: 'subl', args: '{path}' });
    const [existing, , added] = applyEditors(config, rows).editors;

    assert.equal(existing.id, 'vscode');
    assert.equal('id' in added, false, 'the client must not invent an id (TECH_SPEC §4.1)');
    assert.equal(added.name, 'Sublime Text');
  });

  test('two new editors with the same name stay two entries; the server gives them distinct ids', () => {
    let rows = editorRows(baseConfig({ editors: [] }));
    rows = addEditorRow(rows, { name: 'Zed', command: 'zed', args: '{path}' });
    rows = addEditorRow(rows, { name: 'Zed', command: 'zed2', args: '{path}' });
    const editors = applyEditors(baseConfig({ editors: [] }), rows).editors;

    assert.equal(editors.length, 2);
    assert.ok(editors.every((editor) => !('id' in editor)));
  });

  test('enabled is always a boolean and name and command are trimmed like the server does', () => {
    const config = baseConfig({ editors: [] });
    const rows = [
      { id: null, name: '  Zed  ', command: ' zed ', args: '{path}', enabled: true },
      { id: 'cursor', name: 'Cursor', command: 'cursor', args: '{path}', enabled: undefined },
    ];
    const editors = applyEditors(config, rows).editors;

    assert.deepEqual(editors, [
      { name: 'Zed', command: 'zed', args: '{path}', enabled: true },
      { id: 'cursor', name: 'Cursor', command: 'cursor', args: '{path}', enabled: true },
    ]);
    assert.equal(typeof editors[1].enabled, 'boolean');
  });

  test('args are stored as typed, because the server does not trim them either', () => {
    const rows = [{ id: null, name: 'Zed', command: 'zed', args: ' --wait {path}', enabled: true }];
    const [editor] = applyEditors(baseConfig({ editors: [] }), rows).editors;

    assert.equal(editor.args, ' --wait {path}');
  });

  test('an empty row list saves an empty editors array', () => {
    const next = applyEditors(baseConfig(), []);

    assert.deepEqual(next.editors, []);
    assert.equal(next.port, 4173);
    assert.deepEqual(next.ignoredFolders, ['node_modules']);
  });

  test('never mutates the loaded config or the rows it was given', () => {
    const config = deepFreeze(baseConfig());
    const rows = deepFreeze(addEditorRow(editorRows(config), { name: 'Zed', command: 'zed', args: '{path}' }));
    const next = applyEditors(config, rows);

    assert.equal(config.editors.length, 2);
    assert.equal(rows.length, 3);
    assert.notEqual(next, config);
    assert.notEqual(next.editors, config.editors);
    assert.equal(next.editors.length, 3);
  });
});

describe('validating editor rows against the §4.1 table', () => {
  test('a complete row has no errors', () => {
    assert.deepEqual(validateEditorRow({ name: 'VS Code', command: 'code', args: '{path}', enabled: true }), {});
  });

  test('an empty or whitespace-only name is reported under name', () => {
    for (const name of ['', '   ', undefined]) {
      const errors = validateEditorRow({ name, command: 'code', args: '{path}' });

      assert.ok(errors.name, `name ${JSON.stringify(name)} must be refused`);
      assert.equal(errors.command, undefined);
      assert.equal(errors.args, undefined);
    }
  });

  test('an empty or whitespace-only command is reported under command', () => {
    for (const command of ['', '  ', undefined]) {
      const errors = validateEditorRow({ name: 'VS Code', command, args: '{path}' });

      assert.ok(errors.command, `command ${JSON.stringify(command)} must be refused`);
      assert.equal(errors.name, undefined);
    }
  });

  test('args without {path} is reported under args, including when args are missing', () => {
    for (const args of ['', '--new-window', '{folder}', '{path', undefined]) {
      const errors = validateEditorRow({ name: 'VS Code', command: 'code', args });

      assert.ok(errors.args, `args ${JSON.stringify(args)} must be refused`);
      assert.equal(errors.name, undefined);
      assert.equal(errors.command, undefined);
    }
  });

  test('args may carry other flags around {path}', () => {
    assert.deepEqual(validateEditorRow({ name: 'Terminal', command: 'wt', args: '-d {path}' }), {});
  });

  test('a row with several bad fields reports each one', () => {
    const errors = validateEditorRow({ name: '', command: '', args: '' });

    assert.deepEqual(Object.keys(errors).sort(), ['args', 'command', 'name']);
  });

  test('editorErrors lines up one result per row', () => {
    const rows = [
      { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: null, name: 'Zed', command: '', args: '{path}', enabled: true },
      { id: null, name: 'Bad', command: 'bad', args: '--x', enabled: true },
    ];

    assert.deepEqual(editorErrors(rows), [{}, { command: 'Command must not be empty.' }, { args: 'Arguments must include {path}.' }]);
  });

  test('an id sent by the client is checked for the pattern and for duplicates', () => {
    const rows = [
      { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: 'vscode', name: 'Other', command: 'other', args: '{path}', enabled: true },
      { id: 'VS Code', name: 'Third', command: 'third', args: '{path}', enabled: true },
    ];
    const errors = editorErrors(rows);

    assert.equal(errors[0].id, undefined, 'the first use of an id is fine');
    assert.ok(errors[1].id, 'a duplicate id must be refused');
    assert.ok(errors[2].id, 'an id breaking ^[a-z0-9-]{1,40}$ must be refused');
  });

  test('new rows without an id are not id errors, because the server derives the id', () => {
    const rows = [
      { id: null, name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: null, name: 'VS Code', command: 'code', args: '{path}', enabled: true },
    ];

    assert.deepEqual(editorErrors(rows), [{}, {}]);
  });

  test('a valid list has no errors at all', () => {
    assert.deepEqual(editorErrors(editorRows(baseConfig())), [{}, {}]);
  });
});

describe('knowing whether there are unsaved editor changes', () => {
  const saved = baseConfig();

  test('an untouched draft is not a change', () => {
    assert.equal(editorsChanged(applyEditors(saved, editorRows(saved)), saved), false);
    assert.equal(editorsChanged(null, saved), false);
  });

  test('a draft built from the saved config with no edits never asks for confirmation', () => {
    // Regression guard: a valid id must not leak into the error map or into
    // the key used for comparison, or every close would ask to discard.
    const config = baseConfig({ editors: [saved.editors[0]] });
    assert.deepEqual(validateEditorRow(editorRows(config)[0]), {});
    assert.equal(editorsChanged(applyEditors(config, editorRows(config)), config), false);
  });

  test('changing a name, command, args or the toggle is a change', () => {
    const rows = editorRows(saved);

    assert.equal(editorsChanged(applyEditors(saved, updateEditorRow(rows, 0, { name: 'Code' })), saved), true);
    assert.equal(editorsChanged(applyEditors(saved, updateEditorRow(rows, 0, { command: 'code-insiders' })), saved), true);
    assert.equal(editorsChanged(applyEditors(saved, updateEditorRow(rows, 0, { args: '--wait {path}' })), saved), true);
    assert.equal(editorsChanged(applyEditors(saved, toggleEditorRow(rows, 0, false)), saved), true);
  });

  test('adding and removing an editor are changes', () => {
    const rows = editorRows(saved);

    assert.equal(
      editorsChanged(applyEditors(saved, addEditorRow(rows, { name: 'Zed', command: 'zed', args: '{path}' })), saved),
      true,
    );
    assert.equal(editorsChanged(applyEditors(saved, removeEditorRow(rows, 0)), saved), true);
  });

  test('reordering the rows alone is not a change worth confirming', () => {
    const reordered = [saved.editors[1], saved.editors[0]];

    assert.equal(editorsChanged({ ...saved, editors: reordered }, saved), false);
  });

  test('a whitespace-only difference is not a change, because the server trims on save', () => {
    const rows = updateEditorRow(editorRows(saved), 0, { name: 'VS Code ', command: ' code' });

    assert.equal(editorsChanged(applyEditors(saved, rows), saved), false);
  });

  test('a config without editors is not a change against an empty list', () => {
    assert.equal(editorsChanged(applyEditors({}, []), { editors: [] }), false);
  });
});

describe('showing long commands', () => {
  test('a short command is shown whole', () => {
    assert.equal(truncateMiddle('code', 20), 'code');
    assert.equal(truncateMiddle('x'.repeat(20), 20), 'x'.repeat(20));
  });

  test('a long path keeps its start and its end around an ellipsis', () => {
    const command = 'C:\\Program Files\\Microsoft VS Code\\Code.exe';
    const shown = truncateMiddle(command, 30);

    assert.equal(shown.length, 30);
    assert.ok(shown.startsWith('C:\\Program'), 'the start of the path stays readable');
    assert.ok(shown.endsWith('Code.exe'), 'the executable name stays readable');
    assert.ok(shown.includes('…'));
  });

  test('nothing to show yields an empty string', () => {
    assert.equal(truncateMiddle(null, 10), '');
    assert.equal(truncateMiddle(undefined, 10), '');
  });
});

describe('what the row buttons see after a save', () => {
  test('a toggled-off editor is hidden from the row buttons, a new one shows up', () => {
    const config = baseConfig();
    const rows = addEditorRow(toggleEditorRow(editorRows(config), 0, false), {
      name: 'Zed',
      command: 'zed',
      args: '{path}',
    });
    const saved = applyEditors(config, rows);
    // The server fills in the id for the new entry (TECH_SPEC §4.1); the row
    // buttons only ever see the saved config.
    const withIds = { ...saved, editors: saved.editors.map((editor) => ({ ...editor, id: editor.id ?? 'zed' })) };

    assert.deepEqual(
      enabledEditors(withIds.editors).map((editor) => editor.id),
      ['terminal', 'zed'],
    );
    assert.deepEqual(
      splitRowEditors(withIds.editors).visible.map((editor) => editor.id),
      ['terminal', 'zed'],
    );
  });
});
