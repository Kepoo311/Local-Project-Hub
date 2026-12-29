import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  MAX_ROW_EDITORS,
  editorIconKey,
  editorMonogram,
  enabledEditors,
  moreActionsLabel,
  openEditorLabel,
  splitRowEditors,
} from '../src/lib/rowActions.js';

// DESIGN.md > Baris project: only enabled editors get a button, at most three,
// the rest go into the `…` menu; vscode/terminal/explorer keep their icons and
// any other editor is shown with the first two letters of its name.
const EDITORS = [
  { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
  { id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true },
  { id: 'explorer', name: 'Explorer', command: 'explorer', args: '{path}', enabled: true },
  { id: 'sublime', name: 'Sublime Text', command: 'subl.exe', args: '{path}', enabled: true },
  { id: 'off', name: 'Turned Off', command: 'off.exe', args: '{path}', enabled: false },
];

describe('enabledEditors', () => {
  test('drops explicitly disabled editors and keeps enabled ones in order', () => {
    assert.deepEqual(
      enabledEditors(EDITORS).map((editor) => editor.id),
      ['vscode', 'terminal', 'explorer', 'sublime'],
    );
  });

  test('treats a missing enabled flag as enabled', () => {
    assert.deepEqual(
      enabledEditors([{ id: 'vscode', name: 'VS Code' }]).map((editor) => editor.id),
      ['vscode'],
    );
  });

  test('returns nothing for a non-array, which is what an unloaded config gives', () => {
    assert.deepEqual(enabledEditors(undefined), []);
    assert.deepEqual(enabledEditors(null), []);
    assert.deepEqual(enabledEditors({}), []);
    assert.deepEqual(enabledEditors([]), []);
  });

  test('ignores entries without a string id', () => {
    assert.deepEqual(enabledEditors([null, {}, { id: 5 }, { id: 'ok', name: 'Ok' }]).map((e) => e.id), ['ok']);
  });
});

describe('splitRowEditors', () => {
  test('keeps at most three buttons and pushes the rest into the menu', () => {
    const { visible, overflow } = splitRowEditors(EDITORS);

    assert.equal(MAX_ROW_EDITORS, 3);
    assert.deepEqual(visible.map((editor) => editor.id), ['vscode', 'terminal', 'explorer']);
    assert.deepEqual(overflow.map((editor) => editor.id), ['sublime']);
  });

  test('a disabled editor never takes a button slot', () => {
    const editors = [
      { id: 'vscode', name: 'VS Code', enabled: false },
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
      { id: 'c', name: 'C' },
      { id: 'd', name: 'D' },
    ];
    const { visible, overflow } = splitRowEditors(editors);

    assert.deepEqual(visible.map((editor) => editor.id), ['a', 'b', 'c']);
    assert.deepEqual(overflow.map((editor) => editor.id), ['d']);
  });

  test('with no editors both lists are empty, so the row shows no buttons', () => {
    assert.deepEqual(splitRowEditors([]), { visible: [], overflow: [] });
    assert.deepEqual(splitRowEditors(undefined), { visible: [], overflow: [] });
  });

  test('two enabled editors give two buttons and an empty menu', () => {
    const { visible, overflow } = splitRowEditors([EDITORS[0], EDITORS[1]]);

    assert.equal(visible.length, 2);
    assert.deepEqual(overflow, []);
  });
});

describe('editorIconKey and editorMonogram', () => {
  test('vscode, terminal and explorer map to the DESIGN.md icons', () => {
    assert.equal(editorIconKey('vscode'), 'code');
    assert.equal(editorIconKey('terminal'), 'terminal');
    assert.equal(editorIconKey('explorer'), 'explorer');
  });

  test('any other id has no icon, including odd keys that hit Object.prototype', () => {
    assert.equal(editorIconKey('sublime'), null);
    assert.equal(editorIconKey('toString'), null);
    assert.equal(editorIconKey('constructor'), null);
    assert.equal(editorIconKey(undefined), null);
  });

  test('a custom editor gets the first two letters of its name, uppercased', () => {
    assert.equal(editorMonogram('Sublime Text'), 'SU');
    assert.equal(editorMonogram('zed'), 'ZE');
    assert.equal(editorMonogram('  vim'), 'VI');
    assert.equal(editorMonogram('x'), 'X');
  });

  test('an empty name falls back to a visible mark', () => {
    assert.equal(editorMonogram(''), '?');
    assert.equal(editorMonogram('   '), '?');
    assert.equal(editorMonogram(null), '?');
  });
});

describe('labels', () => {
  test('open label uses the documented Open <name> in <editor> form', () => {
    assert.equal(openEditorLabel('SIAKADU', 'VS Code'), 'Open SIAKADU in VS Code');
    assert.equal(openEditorLabel("a & b's (x) 100%", 'Terminal'), "Open a & b's (x) 100% in Terminal");
  });

  test('the menu trigger label names the project', () => {
    assert.equal(moreActionsLabel('SIAKADU'), 'More actions for SIAKADU');
  });
});
