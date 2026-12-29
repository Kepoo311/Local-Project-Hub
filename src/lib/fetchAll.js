// Pure rules for the `Fetch All` button and its summary toast (DESIGN.md > Top
// bar and > Keadaan, ticket 03). App, TopBar and the tests all read this one
// module, so the labels, the disabled rule and the wording cannot drift. No
// React here so it can be unit-tested with node:test (AGENTS.md).
import { pathKey } from './folders.js';

export const FETCH_ALL_LABELS = {
  idle: 'Fetch All',
  fetching: 'Fetching…',
};

// The button is disabled with no Git project to fetch (a Local folder is not a
// Git repo) and while a fetch-all is in flight (DESIGN.md > Keadaan: the
// running action disables the button and changes its label).
export function fetchAllButtonState({ gitCount = 0, running = false } = {}) {
  if (running) return { disabled: true, label: FETCH_ALL_LABELS.fetching };

  return { disabled: gitCount <= 0, label: FETCH_ALL_LABELS.idle };
}

// The display name for a failed repo: the project's name, with the folder name
// as the fallback so an unnamed project never renders an empty slot (ticket 03
// notes).
function fallbackName(repoPath) {
  const name = String(repoPath ?? '').split(/[\\/]/).filter(Boolean).pop();
  return name || 'Project';
}

function nameByPathKey(projects) {
  const names = new Map();

  for (const project of Array.isArray(projects) ? projects : []) {
    if (typeof project?.path === 'string') {
      names.set(pathKey(project.path), project.name || fallbackName(project.path));
    }
  }

  return names;
}

// All succeeded: `N repos fetched.` (singular for one). Any failure: an error
// toast naming how many worked and the repos that did not, e.g.
// `Fetched 6 of 8 repos. Failed: repo-a, repo-b.` (ticket 03 notes).
export function fetchAllToast(results, projects = []) {
  const list = Array.isArray(results) ? results : [];
  const total = list.length;
  const succeeded = list.filter((item) => item?.ok === true).length;
  const names = nameByPathKey(projects);
  const failed = list
    .filter((item) => item?.ok !== true)
    .map((item) => names.get(pathKey(item?.path ?? '')) ?? fallbackName(item?.path));

  if (failed.length === 0) {
    return { kind: 'success', message: `${total} repo${total === 1 ? '' : 's'} fetched.` };
  }

  return {
    kind: 'error',
    message: `Fetched ${succeeded} of ${total} ${total === 1 ? 'repo' : 'repos'}. Failed: ${failed.join(', ')}.`,
  };
}

// The page is replaced row by row for the repos that succeeded: the server
// already swapped those rows in its scan cache, so `serverItems` is the answer
// from GET /api/projects without a refresh. Failed rows and rows the server
// answer does not carry keep the exact old object, so a failed repo keeps the
// facts it had (ticket 03 acceptance).
export function applyFetchAllResults(currentItems, results, serverItems) {
  const current = Array.isArray(currentItems) ? currentItems : [];
  const okKeys = new Set(
    (Array.isArray(results) ? results : []).filter((item) => item?.ok === true).map((item) => pathKey(item?.path ?? '')),
  );
  const fresh = new Map();

  for (const project of Array.isArray(serverItems) ? serverItems : []) {
    if (typeof project?.path === 'string') fresh.set(pathKey(project.path), project);
  }

  return current.map((project) => {
    const key = typeof project?.path === 'string' ? pathKey(project.path) : null;
    if (key === null || !okKeys.has(key)) return project;
    return fresh.get(key) ?? project;
  });
}
