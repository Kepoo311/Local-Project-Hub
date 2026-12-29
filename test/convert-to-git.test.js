import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CONVERT_TO_GIT_HINT,
  canConvertToGit,
} from '../src/lib/localDetail.js';
import {
  convertConfirmMessage,
  convertDialogTitle,
  convertDialogPath,
  convertToastMessage,
  convertingLabel,
} from '../src/lib/convertToGit.js';
import { rowMenuActions, rowMenuItemLabel, rowMenuItems } from '../src/lib/rowMenu.js';

// DESIGN.md > Baris project and > Panel detail: Local, ticket 04. The dialog,
// the button label and the toast are React, but their words and the menu order
// live in src/lib so they are tested without a DOM (AGENTS.md).
const localProject = {
  path: 'C:\\Projects\\tugas-satu',
  name: 'tugas-satu',
  type: 'local',
  source: 'scan',
  git: null,
  local: { status: 'In Progress', fileCount: 3, fileCountCapped: false },
};
const manualLocal = { ...localProject, path: 'C:\\Projects\\manual', name: 'manual', source: 'manual' };
const gitProject = {
  path: 'C:\\Projects\\siakadu',
  name: 'SIAKADU',
  type: 'git',
  source: 'scan',
  git: { branch: 'main', hasCommits: true, hasRemote: true },
};
const manualGit = { ...gitProject, path: 'C:\\Projects\\manual-git', name: 'manual-git', source: 'manual' };

describe('row menu order for a Local row (ticket 04)', () => {
  test('a scanned Local folder is Copy Path, Convert to Git Repo, Remove from List', () => {
    assert.deepEqual(rowMenuActions(localProject), ['copy-path', 'convert-to-git', 'remove-from-list']);
  });

  test('a manual Local folder gets the same three items in the same order', () => {
    assert.deepEqual(rowMenuActions(manualLocal), ['copy-path', 'convert-to-git', 'remove-from-list']);
  });

  test('a Local folder whose read failed has no Convert to Git Repo entry', () => {
    const broken = { ...localProject, error: { code: 'PATH_NOT_FOUND', message: 'gone' } };
    assert.deepEqual(rowMenuActions(broken), ['copy-path', 'remove-from-list']);
  });

  test('a Git project never gets Convert to Git Repo, scanned or manual', () => {
    assert.deepEqual(rowMenuActions(gitProject), ['fetch', 'pull', 'copy-path', 'hide']);
    assert.deepEqual(rowMenuActions(manualGit), ['fetch', 'pull', 'copy-path', 'remove-from-list']);
    assert.equal(rowMenuActions(gitProject).includes('convert-to-git'), false);
    assert.equal(rowMenuActions(manualGit).includes('convert-to-git'), false);
  });

  test('a manual project that is already a Git repo has no Convert to Git Repo (it is typed git)', () => {
    for (const project of [gitProject, manualGit, { ...gitProject, source: 'manual', git: { branch: 'main' } }]) {
      assert.equal(rowMenuActions(project).includes('convert-to-git'), false);
    }
  });

  test('the item label is exactly Convert to Git Repo', () => {
    assert.equal(rowMenuItemLabel('convert-to-git'), 'Convert to Git Repo');
  });

  test('the menu items carry the labels in order and stay enabled while idle', () => {
    const items = rowMenuItems(localProject, []);
    assert.deepEqual(items.map((item) => item.label), ['Copy Path', 'Convert to Git Repo', 'Remove from List']);
    assert.equal(items.every((item) => item.disabled === false), true);
  });

  test('Convert to Git Repo is disabled and relabelled while converting, and so are the other git actions', () => {
    const converting = rowMenuItems(localProject, [{ path: localProject.path, action: 'convert' }]);
    assert.deepEqual(converting.map((item) => item.label), ['Copy Path', 'Converting…', 'Remove from List']);
    assert.equal(converting[1].disabled, true);
    // Copy Path and Remove from List are not Git operations on the repo.
    assert.equal(converting[0].disabled, false);
    assert.equal(converting[2].disabled, false);
  });

  test('a running fetch on a Git row does not relabel Convert to Git Repo on another Local row', () => {
    const items = rowMenuItems(localProject, [{ path: gitProject.path, action: 'fetch' }]);
    assert.deepEqual(items.map((item) => item.label), ['Copy Path', 'Convert to Git Repo', 'Remove from List']);
  });
});

describe('dialog and toast wording (ticket 04)', () => {
  test('the dialog title names the action', () => {
    assert.equal(convertDialogTitle(), 'Convert to Git Repo');
  });

  test('the dialog names the folder path', () => {
    assert.equal(convertDialogPath(localProject), 'C:\\Projects\\tugas-satu');
    assert.equal(convertDialogPath({}), '');
    assert.equal(convertDialogPath(null), '');
  });

  test('the dialog explains that only a repo is created, with no commit', () => {
    const message = convertConfirmMessage(localProject);
    assert.match(message, /git init/i);
    assert.match(message, /no commit|without.*commit/i);
    assert.match(message, /tugas-satu\.git|\.git folder|repository/i);
  });

  test('the success toast names the project', () => {
    assert.equal(convertToastMessage(localProject), '"tugas-satu" is now a Git repository.');
    assert.equal(convertToastMessage({ path: 'C:/fixtures/no-name' }), '"no-name" is now a Git repository.');
  });

  test('the running label is Converting…', () => {
    assert.equal(convertingLabel(true), 'Converting…');
    assert.equal(convertingLabel(false), 'Convert to Git Repo');
  });
});

describe('the Convert to Git Repo button hint (ticket 04)', () => {
  test('canConvertToGit stays true for a Local folder without a git block', () => {
    assert.equal(canConvertToGit(localProject), true);
    assert.equal(canConvertToGit(manualLocal), true);
    assert.equal(canConvertToGit(gitProject), false);
    assert.equal(canConvertToGit({ ...localProject, error: { code: 'GIT_FAILED', message: 'x' } }), false);
  });

  test('the tooltip no longer says the action arrives in a later phase', () => {
    assert.equal(CONVERT_TO_GIT_HINT.includes('later phase'), false);
    assert.match(CONVERT_TO_GIT_HINT, /git/i);
  });
});
