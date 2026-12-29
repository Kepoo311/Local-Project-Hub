// Pure helpers behind the Ignored Folders section of SettingsModal. They live
// outside the component so the rules in TECH_SPEC §4.1 and DESIGN.md > Settings
// > Ignored Folders can be tested with node:test, and nothing here needs a DOM.
//
// The section is edited as a list of NAMES, not of objects: config.json stores
// `ignoredFolders` as plain strings matched case-insensitively against folder
// names while scanning. `applyIgnoredFolders` turns the list back into a
// COMPLETE config, since PUT /api/config takes the whole object (TECH_SPEC
// §8.3). A name that contains a path separator or a drive colon can never match
// a folder name during a scan, so it is refused here and on the server
// (ticket 04 Notes).
//
// Every function returns a new value and never mutates its input, so the loaded
// config stays a valid "Cancel" target.

export const EMPTY_NAME_ERROR = 'Enter a folder name.';
export const PATH_ENTRY_ERROR = 'Enter a folder name, not a path.';

function asText(value) {
  return typeof value === 'string' ? value : '';
}

function keyOf(name) {
  return asText(name).trim().toLowerCase();
}

// The names the section lists. Anything that is not a usable string is left
// out rather than shown as a blank row; the server's own validation is what
// decides whether such an entry can ever be saved.
export function ignoredFoldersList(config) {
  const names = Array.isArray(config?.ignoredFolders) ? config.ignoredFolders : [];

  return names.filter((name) => typeof name === 'string' && name.trim() !== '');
}

// The server's rule in one place (server/configService.js), so an error reads
// the same whether it was caught by the input or by the API.
export function validateIgnoredEntry(name) {
  if (typeof name !== 'string' || name.trim() === '') return EMPTY_NAME_ERROR;

  // `/` and `\` separate path segments, and a colon is a drive letter on
  // Windows (`C:foo` is relative to the current folder on drive C). None of
  // the three can appear in a folder name the scan would ever compare against.
  if (/[\\/:]/.test(name.trim())) return PATH_ENTRY_ERROR;

  return null;
}

// Appends a name to the draft. Returns `{ list, error }` rather than throwing,
// because an invalid entry is an expected outcome the form shows under the
// input, not an exception. A name already in the list in another letter case
// keeps the spelling that is already there (TECH_SPEC §4.1: matching is
// case-insensitive), so adding `dist` after `Dist` is a no-op that still clears
// the input.
export function addIgnoredFolder(list, name) {
  const error = validateIgnoredEntry(name);
  if (error) return { list, error };

  const trimmed = name.trim();
  if (list.some((entry) => keyOf(entry) === keyOf(trimmed))) return { list, error: null };

  return { list: [...list, trimmed], error: null };
}

// Removing only edits the draft: nothing here touches a folder on disk.
export function removeIgnoredFolder(list, name) {
  const key = keyOf(name);

  return list.filter((entry) => keyOf(entry) !== key);
}

export function applyIgnoredFolders(config, list) {
  const ignoredFolders = list.map((name) => asText(name).trim()).filter((name) => name !== '');

  return { ...config, ignoredFolders };
}

// Compared as a set of lowercased names, because the scan matches names
// case-insensitively and order carries no meaning.
function nameSet(config) {
  return new Set(ignoredFoldersList(config).map(keyOf));
}

export function ignoredChanged(draft, saved) {
  if (!draft) return false;

  const a = nameSet(draft);
  const b = nameSet(saved);
  if (a.size !== b.size) return true;

  for (const name of a) {
    if (!b.has(name)) return true;
  }

  return false;
}
