import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  hideToastMessage,
  manualRemovedToastMessage,
  removeFromListRequest,
  rowMenuActions,
  rowMenuItemLabel,
  undoOptions,
} from '../src/lib/rowMenu.js';

// DESIGN.md > Baris project: the `…` menu holds Fetch, Pull, Copy Path for
// every Git project, Hide for scanned Git projects and Remove from List for
// every Local folder. A manual project — Git or Local — always offers Remove
// from List, because that is the only endpoint that takes it out of
// manualLocalProjects (TECH_SPEC §8.3).
const gitProject = { path: 'C:/fixtures/siakadu', name: 'SIAKADU', type: 'git', source: 'scan' };
const scanLocal = { path: 'C:/fixtures/tugas-satu', name: 'tugas-satu', type: 'local', source: 'scan' };
const manualLocal = { path: 'C:/fixtures/manual', name: 'manual-folder', type: 'local', source: 'manual' };
const manualGit = { path: 'C:/fixtures/manual-git', name: 'manual-git', type: 'git', source: 'manual' };

describe('rowMenuActions', () => {
  test('a Git project gets Fetch, Pull, Copy Path then Hide', () => {
    assert.deepEqual(rowMenuActions(gitProject), ['fetch', 'pull', 'copy-path', 'hide']);
  });

  test('a scanned Local folder gets Copy Path, Convert to Git Repo then Remove from List', () => {
    assert.deepEqual(rowMenuActions(scanLocal), ['copy-path', 'convert-to-git', 'remove-from-list']);
  });

  test('a manual Local folder gets Copy Path, Convert to Git Repo then Remove from List', () => {
    assert.deepEqual(rowMenuActions(manualLocal), ['copy-path', 'convert-to-git', 'remove-from-list']);
  });

  test('a manual Git project gets Fetch, Pull, Copy Path then Remove from List, not Hide, so it can leave manualLocalProjects', () => {
    assert.deepEqual(rowMenuActions(manualGit), ['fetch', 'pull', 'copy-path', 'remove-from-list']);
  });

  test('a Local folder without a source still gets Remove from List, since the scan is the default', () => {
    assert.deepEqual(
      rowMenuActions({ path: 'C:/fixtures/x', name: 'x', type: 'local' }),
      ['copy-path', 'convert-to-git', 'remove-from-list'],
    );
  });

  test('nothing unknown leaks into the menu', () => {
    for (const project of [gitProject, scanLocal, manualLocal, manualGit]) {
      for (const action of rowMenuActions(project)) {
        assert.equal(typeof rowMenuItemLabel(action), 'string');
      }
    }
  });
});

describe('rowMenuItemLabel', () => {
  test('uses the exact DESIGN.md strings', () => {
    assert.equal(rowMenuItemLabel('fetch'), 'Fetch');
    assert.equal(rowMenuItemLabel('pull'), 'Pull');
    assert.equal(rowMenuItemLabel('copy-path'), 'Copy Path');
    assert.equal(rowMenuItemLabel('hide'), 'Hide');
    assert.equal(rowMenuItemLabel('convert-to-git'), 'Convert to Git Repo');
    assert.equal(rowMenuItemLabel('remove-from-list'), 'Remove from List');
  });

  test('an unknown action has no label', () => {
    assert.equal(rowMenuItemLabel('not-an-action'), undefined);
  });
});

describe('removeFromListRequest', () => {
  test('a manual Local project is removed with DELETE', () => {
    assert.equal(removeFromListRequest(manualLocal), 'delete');
  });

  test('a manual Git project is also removed with DELETE', () => {
    assert.equal(removeFromListRequest(manualGit), 'delete');
  });

  test('a scanned project is removed with hidden: true', () => {
    assert.equal(removeFromListRequest(scanLocal), 'hide');
    assert.equal(removeFromListRequest(gitProject), 'hide');
    assert.equal(removeFromListRequest({ path: 'C:/fixtures/x', name: 'x', type: 'local' }), 'hide');
  });

  test('no project means nothing to remove', () => {
    assert.equal(removeFromListRequest(null), null);
  });
});

describe('manualRemovedToastMessage', () => {
  test('names the project and says the folder was not deleted', () => {
    const message = manualRemovedToastMessage(manualLocal);

    assert.match(message, /manual-folder/);
    assert.match(message, /removed from the list/i);
    assert.match(message, /not deleted/i);
  });

  test('a missing name falls back to the folder name instead of printing undefined', () => {
    const message = manualRemovedToastMessage({ path: 'C:/fixtures/no-name' });

    assert.match(message, /no-name/);
    assert.equal(message.includes('undefined'), false);
  });
});

describe('hideToastMessage', () => {
  test('names the project and says the folder was not deleted', () => {
    const message = hideToastMessage(scanLocal);

    assert.match(message, /tugas-satu/);
    assert.match(message, /not deleted/i);
    assert.match(message, /hidden/i);
  });

  test('a missing name falls back to the folder name instead of printing undefined', () => {
    const message = hideToastMessage({ path: 'C:/fixtures/no-name' });

    assert.match(message, /no-name/);
    assert.equal(message.includes('undefined'), false);
  });
});

describe('undoOptions', () => {
  // DESIGN.md > Keadaan: Hide and Remove from List both show a toast with an
  // `Undo` button, and a manual Remove has an Undo too (POST /api/projects/local).
  test('builds the Undo button and the accessible name of what it undoes', () => {
    let ran = 0;
    const options = undoOptions({
      project: scanLocal,
      verb: 'hiding',
      onUndo: () => {
        ran += 1;
      },
    });

    assert.equal(options.action.label, 'Undo');
    assert.equal(options.undoLabel, 'hiding tugas-satu');
    options.action.onSelect();
    assert.equal(ran, 1);
  });

  test('a manual project uses the same Undo shape, and a missing name falls back', () => {
    const named = undoOptions({ project: manualLocal, verb: 'removing', onUndo: () => {} });
    assert.equal(named.action.label, 'Undo');
    assert.equal(named.undoLabel, 'removing manual-folder');

    const unnamed = undoOptions({ project: { path: 'C:/fixtures/x' }, verb: 'removing', onUndo: () => {} });
    assert.equal(unnamed.undoLabel, 'removing this project');
  });
});
