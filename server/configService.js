import { access } from 'node:fs/promises';
import path from 'node:path';

import { normalizePath, pathKey } from './paths.js';

// Matches the code the API envelope already carries for a bad request body, so
// a route can answer a refused save without translating anything (TECH_SPEC §8.2).
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'VALIDATION_ERROR';
    this.httpStatus = 400;
  }
}

const EDITOR_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const MIN_MAX_DEPTH = 1;
const MAX_MAX_DEPTH = 5;

function invalid(message) {
  throw new ConfigError(message);
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid(`${label} must be a JSON object.`);
  }
  return value;
}

function validatePort(value) {
  if (!Number.isInteger(value) || value < MIN_PORT || value > MAX_PORT) {
    invalid(`port must be an integer between ${MIN_PORT} and ${MAX_PORT}.`);
  }
  return value;
}

function validateMaxDepth(value) {
  if (!Number.isInteger(value) || value < MIN_MAX_DEPTH || value > MAX_MAX_DEPTH) {
    invalid(`maxDepth must be an integer between ${MIN_MAX_DEPTH} and ${MAX_MAX_DEPTH}.`);
  }
  return value;
}

// An absolute path is checked syntactically only: a root on an unplugged drive
// is a legitimate setting, and TECH_SPEC §4.1 stores it with a warning rather
// than refusing the save.
function validateRoots(value, label) {
  if (!Array.isArray(value)) invalid(`${label} must be an array of absolute folder paths.`);

  return value.map((entry) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      invalid(`${label} must only contain folder paths.`);
    }
    if (!path.isAbsolute(entry.trim())) {
      invalid(`${label} must only contain absolute folder paths, got "${entry}".`);
    }
    return normalizePath(entry.trim());
  });
}

function validateIgnoredFolders(value) {
  if (!Array.isArray(value)) invalid('ignoredFolders must be an array of folder names.');

  const seen = new Set();
  const names = [];

  value.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      invalid('ignoredFolders must only contain folder names.');
    }

    // The scan compares these entries against folder names only, so a path
    // could never match anything and would silently keep scanning the folder
    // (ticket 04 Notes). A colon covers drive letters like `C:foo` too.
    if (/[\\/:]/.test(entry.trim())) {
      invalid(`ignoredFolders[${index}] must be a folder name, not a path.`);
    }

    // Matching is case-insensitive (§4.1), so `Dist` and `dist` are the same
    // entry and keeping both would only make the list lie about its length.
    const key = entry.trim().toLowerCase();
    if (seen.has(key)) return;

    seen.add(key);
    names.push(entry.trim());
  });

  return names;
}

// `id` is optional on the way in: the server makes one from the name for a new
// entry (§4.1), and an id the client sends is validated like any other.
function validateEditors(value) {
  if (!Array.isArray(value)) invalid('editors must be an array.');

  const used = new Set();

  return value.map((editor, index) => {
    const label = `editors[${index}]`;
    requireObject(editor, label);

    if (typeof editor.name !== 'string' || editor.name.trim() === '') {
      invalid(`${label}.name must not be empty.`);
    }
    if (typeof editor.command !== 'string' || editor.command.trim() === '') {
      invalid(`${label}.command must not be empty.`);
    }
    // Without {path} the launcher has nowhere to put the project, so the entry
    // could never work (§4.1).
    if (typeof editor.args !== 'string' || !editor.args.includes('{path}')) {
      invalid(`${label}.args must be a string that contains {path}.`);
    }

    // A missing id is a new entry and the server makes one from the name
    // (§4.1). An id the client does send is checked like any other, so an
    // empty string is a client bug rather than a silent rename.
    const id = editor.id === undefined ? editorIdFor(editor.name.trim(), [...used]) : editor.id;

    if (typeof id !== 'string' || !EDITOR_ID_PATTERN.test(id)) {
      invalid(`${label}.id must match ^[a-z0-9-]{1,40}$.`);
    }
    if (used.has(id)) invalid(`${label}.id "${id}" is used by another editor.`);
    used.add(id);

    return {
      id,
      name: editor.name.trim(),
      command: editor.command.trim(),
      args: editor.args,
      enabled: editor.enabled !== false,
    };
  });
}

// A slug of the name, because an id is used in URLs and as a React key and the
// name is free text (§4.1). A name with nothing usable still has to yield a
// valid id, so it falls back to `editor`.
export function editorIdFor(name, taken = []) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 36) || 'editor';

  const used = new Set(taken);
  if (!used.has(base)) return base;

  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

// Turns any request body into a config that can be written. Unknown keys are
// dropped on purpose: config.json is a file the user may also edit by hand, and
// a stray key from an older client would otherwise be persisted forever.
function normalizeConfig(body) {
  requireObject(body, 'The request body');

  return {
    port: validatePort(body.port),
    gitRoots: validateRoots(body.gitRoots, 'gitRoots'),
    localRoots: validateRoots(body.localRoots, 'localRoots'),
    maxDepth: validateMaxDepth(body.maxDepth),
    ignoredFolders: validateIgnoredFolders(body.ignoredFolders),
    editors: validateEditors(body.editors),
  };
}

// Drops repeats inside each list; the first spelling of a path wins, so the
// case the user typed is what gets stored.
// The same folder MAY sit in both lists: the folder picker offers "Git repos
// inside" and "Non-Git folders" together, both on by default (§5.1), so one
// chosen folder has to produce repos from gitRoots and locals from localRoots.
// Deciding which of the two wins for a single folder is the scanner's job, not
// the config's (§5: Git wins, a repo is never also listed as Local).
function dedupeRoots({ gitRoots, localRoots }) {
  function unique(paths) {
    const seen = new Set();

    return paths.filter((root) => {
      const key = pathKey(root);
      if (seen.has(key)) return false;

      seen.add(key);
      return true;
    });
  }

  return {
    gitRoots: unique(gitRoots),
    localRoots: unique(localRoots),
  };
}

async function missingRootWarnings(config, exists) {
  const warnings = [];

  for (const [field, label] of [
    ['gitRoots', 'Git root'],
    ['localRoots', 'Local root'],
  ]) {
    for (const root of config[field]) {
      if (await exists(root)) continue;

      warnings.push({ path: root, message: `${label} not found. Check it in Settings.` });
    }
  }

  return warnings;
}

// Owns config.json on behalf of the routes: every read and every save goes
// through here, so the §4.1 table is applied in exactly one place (AGENTS.md).
export function createConfigService({ store, exists = rootExists } = {}) {
  if (!store) throw new Error('createConfigService requires store');

  async function read() {
    const config = await store.readConfig();
    return { config, warnings: await missingRootWarnings(config, exists) };
  }

  async function save(body) {
    // normalizeConfig returns every §4.1 field; only the two root lists need
    // de-duplication, so the result is merged back over the validated config.
    const validated = normalizeConfig(body);
    const config = { ...validated, ...dedupeRoots(validated) };

    // Write only after every rule passed: a half-valid config must never
    // replace a good file on disk.
    await store.writeConfig(config);

    return { config, warnings: await missingRootWarnings(config, exists) };
  }

  return { read, save };
}

// "Is this folder there and usable?" — a missing or unreadable root is a
// warning on screen, not a refused save (TECH_SPEC §4.1).
async function rootExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}
