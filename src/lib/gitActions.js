// Pure rules for the Fetch and Pull actions (DESIGN.md > Baris project and >
// Panel detail: Git, ticket 01). The menu, the detail panel and App all read
// these, so the labels, the running text and the toast wording cannot drift
// between the row and the panel. No React here so it can be unit-tested with
// node:test (AGENTS.md).
import { pathKey } from './folders.js';

// DESIGN.md > Keadaan: `Aksi berjalan | Tombol nonaktif dan label berubah,
// misalnya Fetching…`. DESIGN.md > Baris project spells the idle labels.
export const GIT_ACTION_LABELS = {
  fetch: 'Fetch',
  pull: 'Pull',
  fetching: 'Fetching…',
  pulling: 'Pulling…',
};

// The word shown while an action runs, keyed by the action name.
export const RUNNING_VERBS = {
  fetch: GIT_ACTION_LABELS.fetching,
  pull: GIT_ACTION_LABELS.pulling,
};

// The project name for toast text, with the folder name as the fallback so a
// project without a name never renders `"undefined"` (same rule as rowMenu.js).
function projectDisplayName(project) {
  return project?.name || project?.path?.split(/[\\/]/).filter(Boolean).pop() || 'Project';
}

// DESIGN.md > Keadaan: a success toast disappears after 4 seconds (the toast
// queue already does that), an error stays until dismissed. The wording is from
// the ticket 01 notes: `"<nama>" fetched.` and `"<nama>" pulled. N files
// changed.` with singular and zero forms.
export function fetchToastMessage(project) {
  return `"${projectDisplayName(project)}" fetched.`;
}

export function pullToastMessage(project, filesChanged) {
  const count = Number.isInteger(filesChanged) && filesChanged > 0 ? filesChanged : 0;
  const changed =
    count === 0 ? 'No files changed.' : `${count} file${count === 1 ? '' : 's'} changed.`;

  return `"${projectDisplayName(project)}" pulled. ${changed}`;
}

// One builder for both toasts, so the kind can never differ between them.
export function gitActionToast(action, project, result = {}) {
  if (action === 'pull') {
    return { kind: 'success', message: pullToastMessage(project, result.filesChanged) };
  }

  return { kind: 'success', message: fetchToastMessage(project) };
}

// Which git actions are running for `projectPath` (or for the whole list when
// no path is given in `running`). One write operation per repo at a time
// (TECH_SPEC §6.1), so a running fetch disables Pull too; the running one is
// named in `running` so its label can become `Fetching…` / `Pulling…`. A
// running Convert to Git Repo is reported the same way under `convert` so the
// row menu and the panel disable that row while it runs.
// `running` is an array of `{ path, action }` (a single entry is accepted too)
// or empty when nothing runs; different repos may run at the same time.
export function gitActionRunning(running, projectPath = null) {
  const list = Array.isArray(running) ? running : running ? [running] : [];
  const idle = { fetch: false, pull: false };

  const entry = list.find((item) => {
    if (item?.action !== 'fetch' && item?.action !== 'pull' && item?.action !== 'convert') return false;
    if (projectPath === null) return true;
    return pathKey(item.path ?? '') === pathKey(projectPath);
  });

  if (!entry) return idle;

  return { fetch: true, pull: true, running: entry.action };
}

// The label for one action given the running state: the `-ing` word while it
// runs, the plain label otherwise.
export function gitActionLabel(action, running = null) {
  if (running === action) return RUNNING_VERBS[action] ?? GIT_ACTION_LABELS[action];
  return GIT_ACTION_LABELS[action] ?? action;
}
