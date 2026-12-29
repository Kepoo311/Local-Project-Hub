// Pure state for the table area: which of DESIGN.md > Keadaan the page is in,
// how many skeleton rows the first load draws, which warning rows sit above the
// table, and the cause a failed project carries into the detail panel. Kept
// free of React so it can be tested without rendering anything.

import { resultState } from './filtering.js';

// DESIGN.md > Keadaan: `Memuat pertama kali | 8 baris kerangka statis`.
export const SKELETON_ROW_COUNT = 8;

export function skeletonRows(count = SKELETON_ROW_COUNT) {
  return Array.from({ length: count }, (_, index) => ({ key: `skeleton-${index}` }));
}

// A project with `error` (TECH_SPEC §4.4) keeps its row and shows the cause in
// the detail panel. The server always sends a message; a missing one gets a
// sentence rather than an empty paragraph.
export function errorCause(project) {
  if (!project?.error) return null;

  const code = project.error.code ?? 'GIT_FAILED';
  const message =
    typeof project.error.message === 'string' && project.error.message !== ''
      ? project.error.message
      : 'This project could not be read. Check that the folder still exists.';

  return { code, message };
}

// One row per unreadable root (DESIGN.md > Keadaan). The scan and the config
// both notice the same missing folder, so duplicates are merged by path and the
// later copy wins: App lists the scan last, so the scan's freshest wording
// wins over the copy the config returned when the page loaded.
// The key normalises separators as well as case, because the two sources
// spell the same Windows path differently (`C:/x` vs `C:\x`).
export function warningRows(warnings) {
  if (!Array.isArray(warnings)) return [];

  const byPath = new Map();

  for (const warning of warnings) {
    if (!warning || typeof warning.path !== 'string' || warning.path === '') continue;

    const key = warning.path.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
    byPath.set(key, {
      path: warning.path,
      message: typeof warning.message === 'string' && warning.message !== '' ? warning.message : 'This folder cannot be read.',
    });
  }

  return [...byPath.values()];
}

// The whole table area in one decision, in the order DESIGN.md lists the
// states: no folder to watch wins over everything, because with no root the
// scan has nothing to say; a first load is the skeleton; a rescan keeps the
// rows; a failure with no rows to keep is an error, not an empty list.
//
// `hasRoots` is null while the config is still on its way: the first screen
// must not flash `Choose a folder to watch.` before the answer is known.
export function tableState({ status, items = [], hasRoots = null, tab = 'all', query = '', error = null }) {
  const scanning = status === 'loading' || status === 'refreshing';

  if (hasRoots === false) {
    return { mode: 'no-folder', scanning, visible: [], failure: null };
  }

  if (status === 'loading' && items.length === 0) {
    return { mode: 'loading', scanning, visible: [], failure: null };
  }

  if (status === 'error' && items.length === 0) {
    return { mode: 'error', scanning: false, visible: [], failure: error };
  }

  const { visible, state } = resultState(items, { tab, query });

  if (visible.length > 0) {
    return { mode: 'table', scanning, visible, failure: null };
  }

  // `resultState` returns null for an empty list; with roots watched but no
  // project found, the page still needs a line rather than a blank area.
  if (items.length === 0) {
    return { mode: 'empty', scanning, visible, failure: null };
  }

  return { mode: state, scanning, visible, failure: null };
}
