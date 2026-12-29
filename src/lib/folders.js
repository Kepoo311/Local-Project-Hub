// Pure helpers behind FolderPicker. They live outside the component so the
// rules DESIGN.md and TECH_SPEC §5.1 state can be tested with node:test without
// a DOM, and so ticket 06 can reuse them inside Settings.

// Windows paths compare case-insensitively but display as typed (TECH_SPEC
// §4.3), so every comparison goes through this and no display value does.
// The trailing separator is dropped the same way server/paths.js does it; a
// frontend cannot call path.resolve, so mixed separators collapse to one form
// here instead.
export function pathKey(value) {
  return value.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

// `C:\laragon\www` becomes the clickable trail `C: › laragon › www`. Each entry
// carries the full path up to and including itself, so a click is a jump.
export function buildTrail(folderPath) {
  if (!folderPath) return [];

  const parts = folderPath.split(/[\\/]+/).filter(Boolean);
  const trail = [];
  let current = '';

  parts.forEach((part, index) => {
    // The first segment is a drive (`C:`) or a POSIX root, and both keep their
    // trailing separator so the next join produces an absolute path.
    current = index === 0 ? `${part}\\` : `${current.replace(/\\$/, '')}\\${part}`;
    trail.push({ label: part, path: current });
  });

  return trail;
}

// Which lists already hold this folder, or null when it is not watched. This is
// what puts `Already watched` next to a folder in the list.
export function watchedKinds(config, folderPath) {
  if (!config || !folderPath) return null;

  const key = pathKey(folderPath);
  const git = (config.gitRoots ?? []).some((root) => pathKey(root) === key);
  const local = (config.localRoots ?? []).some((root) => pathKey(root) === key);

  return git || local ? { git, local } : null;
}

// The two toggles map to the two lists (TECH_SPEC §5.1). A folder already in a
// list is not appended again, so saving the same choice twice changes nothing.
// One folder may sit in BOTH lists on purpose: the picker offers both boxes
// together, and the scanner decides per folder that a repo is never also Local.
export function addRootToConfig(config, folderPath, { git = true, local = true } = {}) {
  const base = config ?? { gitRoots: [], localRoots: [] };
  const key = pathKey(folderPath);
  const gitRoots = [...(base.gitRoots ?? [])];
  const localRoots = [...(base.localRoots ?? [])];

  if (git && !gitRoots.some((root) => pathKey(root) === key)) gitRoots.push(folderPath);
  if (local && !localRoots.some((root) => pathKey(root) === key)) localRoots.push(folderPath);

  return { ...base, gitRoots, localRoots };
}

// Counted as unique folders, not list entries: one folder chosen for both kinds
// is one watched folder, not two (TECH_SPEC §5.1).
export function watchedRootCount(config) {
  const keys = new Set();

  for (const root of [...(config?.gitRoots ?? []), ...(config?.localRoots ?? [])]) {
    keys.add(pathKey(root));
  }

  return keys.size;
}
