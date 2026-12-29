// Pure helpers behind the Custom Editors section of SettingsModal. They live
// outside the component so the rules in TECH_SPEC §4.1 and DESIGN.md > Settings
// > Custom Editors can be tested with node:test, and nothing here needs a DOM.
//
// The section is edited as a list of ROWS. A row is the editor as the user is
// typing it, not as the server would store it: `id` is null for a row that has
// not been saved yet, and fields keep the user's spacing until `applyEditors`
// trims them the way the server does. That lets an empty field stay on screen
// with an error under it instead of being dropped.
//
// `applyEditors` turns the rows back into a COMPLETE config, since PUT
// /api/config takes the whole object (TECH_SPEC §8.3). A new row is sent
// WITHOUT an id on purpose: the server derives it from the name and checks
// uniqueness across the whole list, so the client must not guess one.
//
// Every function returns a new value and never mutates its input, so the
// loaded config stays a valid "Cancel" target.

// Same pattern and same messages the server uses (server/configService.js), so
// a field error reads the same whether it was caught in the UI or by the API.
const EDITOR_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

function asText(value) {
  return typeof value === 'string' ? value : '';
}

// A row from one config entry. A missing `enabled` counts as on, because the
// server defaults it to true on save.
export function editorRows(config) {
  const editors = Array.isArray(config?.editors) ? config.editors : [];

  return editors
    .filter((editor) => editor && typeof editor === 'object')
    .map((editor) => ({
      id: typeof editor.id === 'string' ? editor.id : null,
      name: asText(editor.name),
      command: asText(editor.command),
      args: asText(editor.args),
      enabled: editor.enabled !== false,
    }));
}

// A new launcher starts enabled and with no id, so its errors have somewhere
// to show and the server decides the id on save (§4.1).
export function addEditorRow(rows, { name = '', command = '', args = '', enabled = true } = {}) {
  return [...rows, { id: null, name, command, args, enabled }];
}

export function updateEditorRow(rows, index, patch) {
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return rows;

  return rows.map((row, position) => (position === index ? { ...row, ...patch } : row));
}

// `value` is optional so the toggle can flip the flag it currently has.
export function toggleEditorRow(rows, index, value) {
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return rows;

  return rows.map((row, position) => {
    if (position !== index) return row;

    return { ...row, enabled: typeof value === 'boolean' ? value : !row.enabled };
  });
}

// Removing only edits config.json; nothing here touches a program or a folder
// (AGENTS.md: the app never deletes anything the user owns).
export function removeEditorRow(rows, index) {
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return rows;

  return rows.filter((_, position) => position !== index);
}

// Mirrors the server's normalization: name and command are trimmed, args are
// kept exactly because the launcher passes them as typed, and `enabled` is
// always a boolean. `id` is kept only for an entry that already has one.
export function applyEditors(config, rows) {
  const editors = rows.map((row) => {
    const entry = {
      name: asText(row.name).trim(),
      command: asText(row.command).trim(),
      args: asText(row.args),
      enabled: row.enabled !== false,
    };

    if (typeof row.id === 'string' && row.id !== '') return { id: row.id, ...entry };

    return entry;
  });

  return { ...config, editors };
}

// The TECH_SPEC §4.1 table, per field, so each message can be shown under the
// input that caused it (DESIGN.md > Settings: "Error muncul di bawah field
// terkait"). An id is only checked when the row carries one: a new row gets
// its id from the server.
export function validateEditorRow(row) {
  const errors = {};
  const name = asText(row?.name);
  const command = asText(row?.command);
  const args = asText(row?.args);
  const id = row?.id;

  if (name.trim() === '') errors.name = 'Label must not be empty.';
  if (command.trim() === '') errors.command = 'Command must not be empty.';
  if (!args.includes('{path}')) errors.args = 'Arguments must include {path}.';

  if (id !== null && id !== undefined) {
    if (typeof id !== 'string' || !EDITOR_ID_PATTERN.test(id)) {
      errors.id = 'Id must match ^[a-z0-9-]{1,40}$.';
    }
  }

  return errors;
}

// One error object per row, in the same order, so the component can look up
// `errors[index]` without searching. Duplicate ids are checked here because
// they depend on the other rows, not on one row alone.
export function editorErrors(rows) {
  const used = new Set();

  return rows.map((row) => {
    const errors = validateEditorRow(row);
    const id = row?.id;

    if (id === null || id === undefined || errors.id) return errors;

    if (used.has(id)) {
      errors.id = `Id "${id}" is used by another editor.`;
    } else {
      used.add(id);
    }

    return errors;
  });
}

// What is compared is what would be written: trimmed name/command, enabled as
// a boolean, and the list as a SET keyed by id (or by the name for a new row),
// because the order of the list is not something the user needs to confirm on
// close. Two identical new rows with no id collapse to one key, which is fine:
// either they differ somewhere and the comparison sees it, or they are equal
// and there is nothing to confirm.
function editorKey(editor) {
  return typeof editor?.id === 'string' && editor.id !== ''
    ? `id:${editor.id}`
    : `new:${asText(editor?.name).trim()}`;
}

function sameEditors(a, b) {
  if (a.size !== b.size) return false;

  for (const [key, editor] of a) {
    const other = b.get(key);
    if (!other) return false;
    if (other.name !== editor.name || other.command !== editor.command) return false;
    if (other.args !== editor.args || other.enabled !== editor.enabled) return false;
  }

  return true;
}

export function editorsChanged(draft, saved) {
  if (!draft) return false;

  const index = (config) => {
    const map = new Map();

    for (const editor of applyEditors({}, editorRows(config)).editors) {
      map.set(editorKey(editor), editor);
    }

    return map;
  };

  return !sameEditors(index(draft), index(saved));
}

// A long command or executable path is cut in the middle (DESIGN.md > Settings)
// so both the drive or program folder and the executable name stay readable.
// The full value is always in the `title` next to it.
export function truncateMiddle(value, max = 48) {
  const text = asText(value);
  if (text.length <= max) return text;

  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;

  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}
