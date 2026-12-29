import path from 'node:path';

// Stored and displayed paths keep the case the user typed, because Windows
// paths are case-insensitive for lookup but not for display (AGENTS.md).
export function normalizePath(value) {
  // path.resolve already drops trailing separators except on a drive root,
  // which must stay as `C:\` to remain a valid absolute path.
  return path.resolve(value);
}

// Lowercase form used only to compare and dedupe paths, never to display or
// write them.
export function pathKey(value) {
  return normalizePath(value).toLowerCase();
}
