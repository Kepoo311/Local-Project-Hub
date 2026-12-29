// Pure helpers behind the Workspace Paths section of SettingsModal. They live
// outside the component for the same reason as src/lib/folders.js: the rules in
// TECH_SPEC §5.1 and DESIGN.md > Settings > Workspace Paths can then be tested
// with node:test, and nothing here needs a DOM.
//
// The section is edited as a list of ROWS (one per monitored folder, each with a
// Git and a Non-Git tick), because a folder with neither kind ticked has to stay
// on screen with an error under it rather than disappear from a list derived from
// config.json. `applyRows` turns the rows back into a COMPLETE config, since
// PUT /api/config takes the whole object (TECH_SPEC §8.3).
//
// Every function returns a new value and never mutates its input, so the loaded
// config stays a valid "Cancel" target.
import { pathKey } from './folders.js';

// A folder listed in both lists is one monitored folder, not two: the picker
// saves both kinds at once by default (§5.1). The first spelling met wins, so
// the row shows the path the way the user typed it.
export function workspaceRows(config) {
  const rows = [];
  const byKey = new Map();

  for (const [field, kind] of [
    ['gitRoots', 'git'],
    ['localRoots', 'local'],
  ]) {
    for (const root of config?.[field] ?? []) {
      const key = pathKey(root);
      const existing = byKey.get(key);

      if (existing) {
        existing[kind] = true;
        continue;
      }

      const row = { path: root, git: false, local: false };
      row[kind] = true;
      byKey.set(key, row);
      rows.push(row);
    }
  }

  return rows;
}

function replaceRow(rows, folderPath, update) {
  const key = pathKey(folderPath);

  return rows.map((row) => (pathKey(row.path) === key ? update(row) : row));
}

// Ticking or unticking a kind never moves the row, so the row the user is
// looking at cannot jump away mid-click.
export function setRowKinds(rows, folderPath, { git = false, local = false } = {}) {
  return replaceRow(rows, folderPath, (row) => ({ ...row, git, local }));
}

// Adding a folder that is already listed only widens its kinds and keeps the
// spelling already on screen (§5.1: a watched folder is not added twice).
export function addRow(rows, folderPath, { git = true, local = true } = {}) {
  const key = pathKey(folderPath);

  if (rows.some((row) => pathKey(row.path) === key)) {
    return replaceRow(rows, folderPath, (row) => ({ ...row, git: row.git || git, local: row.local || local }));
  }

  return [...rows, { path: folderPath, git, local }];
}

// Removing a monitored folder only edits config.json: the folder, its files and
// its projects-meta.json entry are left alone (§5.1). Nothing in this module
// touches the filesystem — that is the point of it being a list edit.
export function removeRow(rows, folderPath) {
  const key = pathKey(folderPath);

  return rows.filter((row) => pathKey(row.path) !== key);
}

// A row with no kind would contribute nothing to the scan, so it is left out of
// the saved config. The UI refuses to save while one exists, which makes this a
// backstop rather than a silent drop.
export function applyRows(config, rows) {
  const gitRoots = rows.filter((row) => row.git).map((row) => row.path);
  const localRoots = rows.filter((row) => row.local).map((row) => row.path);

  return { ...config, gitRoots, localRoots };
}

function rootKeys(config) {
  const keys = (field) => new Set((config?.[field] ?? []).map(pathKey));

  return { git: keys('gitRoots'), local: keys('localRoots') };
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;

  for (const value of a) {
    if (!b.has(value)) return false;
  }

  return true;
}

// Whether the draft differs from what is saved. The lists are compared as sets
// of folders, because their order carries no meaning and a reorder is not
// something the user needs to confirm on close.
export function rootsChanged(draft, saved) {
  if (!draft) return false;

  const a = rootKeys(draft);
  const b = rootKeys(saved);

  return !sameSet(a.git, b.git) || !sameSet(a.local, b.local);
}
