// Every frontend call to the API goes through here (AGENTS.md). Paths are
// relative so the Vite proxy handles them in dev and Express serves them later.
async function request(path, options = {}) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const error = new Error(body?.error?.message ?? `Request failed with status ${res.status}`);
    error.code = body?.error?.code ?? 'REQUEST_FAILED';
    error.status = res.status;
    throw error;
  }

  return body;
}

export function getHealth() {
  return request('/api/health');
}

// `refresh` asks the server to walk the folders again instead of answering from
// its in-memory cache (TECH_SPEC §5).
export function getProjects({ refresh = false } = {}) {
  const query = refresh ? '?refresh=true' : '';
  return request(`/api/projects${query}`);
}

// Without a path the server answers the drives and the home folder; with one it
// answers that folder's subfolders (TECH_SPEC §5.1). Only folder names and
// paths ever come back, so the picker can never show a file's contents.
export function getDirs({ path: folderPath = null } = {}) {
  const query = folderPath ? `?path=${encodeURIComponent(folderPath)}` : '';
  return request(`/api/fs/dirs${query}`);
}

export function getConfig() {
  return request('/api/config');
}

// A save is the only way the roots change, and the server drops its scan cache
// when it succeeds, so the caller can just fetch /api/projects afterwards.
export function putConfig(config) {
  return request('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
}

// Writes one project's metadata (TECH_SPEC §8.3). The server answers with the
// updated row so the caller can swap it in without asking for a rescan: the
// scan cache already holds the new values (TECH_SPEC §5 performance).
export function patchProjectMeta({ path, ...changes }) {
  return request('/api/projects/meta', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, ...changes }),
  });
}

// The paths hidden from the list (TECH_SPEC §8.3). Hidden projects are not in
// GET /api/projects by definition, so this is the only way to see them.
export function getHiddenProjects() {
  return request('/api/projects/hidden');
}

// Adds one folder to manualLocalProjects (TECH_SPEC §8.3). The server answers
// the new row with `source: "manual"` so the caller can select it; only that
// row is read and swapped into the scan cache, the other rows are kept.
export function addManualProject({ path }) {
  return request('/api/projects/local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

// Removes a manual project from the list without touching the folder on disk.
// A scanned project is hidden instead (PATCH meta with hidden: true).
export function removeManualProject({ path }) {
  return request('/api/projects/local', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

// Opens a project in one configured editor (TECH_SPEC §8.3). The server
// matches the path against its own project list, so the caller only passes the
// project's path and the editor's id.
export function openProject({ path, editorId }) {
  return request('/api/projects/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, editorId }),
  });
}

// The changed files of one known repo (TECH_SPEC §8.3, ticket 02). The server
// answers { files: [{ path, code, additions, deletions }] }; it refuses a path
// it has not scanned, so this is only ever called for a listed project.
export function getGitChanges({ path }) {
  return request(`/api/git/changes?path=${encodeURIComponent(path)}`);
}

// Fetch one known repo (TECH_SPEC §8.3, ticket 01). The server answers with the
// updated project row; only the changed row is swapped in, no rescan.
export function fetchProject({ path }) {
  return request('/api/git/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

// Pull one known repo with --ff-only (TECH_SPEC §6.1). The server answers with
// the updated row and filesChanged, the number of files between the old and
// new HEAD.
export function pullProject({ path }) {
  return request('/api/git/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

// Turns one known Local folder into a Git repo (TECH_SPEC §8.3, ticket 04).
// The server runs `git init` only, clears `mode: "local"` and answers the
// refreshed row already swapped into its scan cache.
export function initGitRepo({ path }) {
  return request('/api/git/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

// Fetch every known Git repo at once (TECH_SPEC §8.3, ticket 03). The body is
// `{}` because the server decides which projects exist; the answer is one item
// per repo in GET /api/projects order: `{ results: [{ path, ok, error? }] }`.
export function fetchAllProjects() {
  return request('/api/git/fetch-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
}
