// The `…` menu of a project row (DESIGN.md > Baris project) as plain data, so
// the order, the labels and the toast text can be tested without React.
// Fetch and Pull arrived with ticket 01; Convert to Git Repo is ticket 04.
import { convertingLabel } from './convertToGit.js';
import { gitActionLabel, gitActionRunning } from './gitActions.js';
import { canConvertToGit } from './localDetail.js';

export function rowMenuActions(project) {
  if (!project) return [];

  // DESIGN.md > Baris project: Git rows open with Fetch, Pull, Copy Path, Hide.
  // A manual project is still a Git repo, so it gets Fetch and Pull too.
  const actions = project.type === 'git' ? ['fetch', 'pull', 'copy-path'] : ['copy-path'];

  // DESIGN.md > Baris project: a Local row offers Convert to Git Repo between
  // Copy Path and Remove from List. It is absent for a Git project (including a
  // manual project whose folder already has `.git`, which is typed git) and for
  // a Local row whose read failed, because there is no folder to convert.
  if (project.type !== 'git' && canConvertToGit(project)) {
    actions.push('convert-to-git');
  }

  // A manual project is always removed with DELETE /api/projects/local, even
  // when it is a Git repo: `hidden: true` would never take it out of
  // manualLocalProjects (TECH_SPEC §8.3, ticket 04), so it gets Remove from
  // List instead of Hide. Everything the scan found follows its type.
  if (project.source === 'manual') {
    actions.push('remove-from-list');
  } else if (project.type === 'git') {
    actions.push('hide');
  } else {
    actions.push('remove-from-list');
  }

  return actions;
}

// DESIGN.md > Baris project spells the items exactly like this.
const ITEM_LABELS = {
  fetch: 'Fetch',
  pull: 'Pull',
  'copy-path': 'Copy Path',
  'convert-to-git': 'Convert to Git Repo',
  hide: 'Hide',
  'remove-from-list': 'Remove from List',
};

export function rowMenuItemLabel(action) {
  return Object.hasOwn(ITEM_LABELS, action) ? ITEM_LABELS[action] : undefined;
}

// The `…` menu items for one project in one place. `running` is the action
// currently in flight for this repo (`{ path, action }` or null): Git actions
// are disabled while one runs (TECH_SPEC §6.1: one write per repo) and the
// running one's label becomes `Fetching…` / `Pulling…` / `Converting…`
// (DESIGN.md > Keadaan). Copy Path, Hide and Remove from List stay usable. The
// row and the detail panel both read this, so their labels and disabled states
// cannot drift apart.
export function rowMenuItems(project, running = null) {
  const state = gitActionRunning(running, project?.path);
  const converting = state.running === 'convert';

  return rowMenuActions(project).map((action) => {
    if (action === 'convert-to-git') {
      return {
        key: action,
        label: converting ? convertingLabel(true) : rowMenuItemLabel(action),
        disabled: converting,
      };
    }

    const disabled = Boolean(state[action]);
    const runningThis = state.running === action;

    return {
      key: action,
      label: runningThis ? gitActionLabel(action, state.running) : rowMenuItemLabel(action),
      disabled,
    };
  });
}

// TECH_SPEC §8.3: a manual project is removed with DELETE, a scanned one with
// `hidden: true`. Kept as a pure function so App cannot accidentally hide a
// manual entry (which would leave it in manualLocalProjects forever).
export function removeFromListRequest(project) {
  if (!project) return null;
  return project.source === 'manual' ? 'delete' : 'hide';
}

// DESIGN.md > Keadaan: the toast after Hide/Remove has to say the folder was
// not deleted, because the row disappearing looks like a delete otherwise.
// The path is the fallback name so a project without a name never renders
// `"undefined"`.
function projectDisplayName(project) {
  return project?.name || project?.path?.split(/[\\/]/).filter(Boolean).pop() || 'Project';
}

export function hideToastMessage(project) {
  return `"${projectDisplayName(project)}" is hidden from the list. The folder was not deleted.`;
}

// A manual project gets the same Undo as Hide: the toast puts it back through
// POST /api/projects/local, so there is no confirmation dialog either. The
// message still says the folder was not deleted, since the row vanishing looks
// like one.
export function manualRemovedToastMessage(project) {
  return `"${projectDisplayName(project)}" was removed from the list. The folder was not deleted.`;
}

// DESIGN.md > Keadaan: `Hide` and `Remove from List` never confirm; they show a
// success toast with an `Undo` button. One builder for both, so the button
// label and the accessible name of what it undoes can never drift apart.
export function undoOptions({ project, verb, onUndo }) {
  return {
    action: { label: 'Undo', onSelect: onUndo },
    undoLabel: `${verb} ${project?.name ?? 'this project'}`,
  };
}

// The copy confirmation carries no project name: the clipboard holds the full
// path and the toast would wrap a long path onto several lines.
export const COPY_PATH_TOAST = 'Path copied.';
