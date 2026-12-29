import path from 'node:path';

import { META_FILE, StoreError } from './store.js';
import { normalizePath, pathKey } from './paths.js';

// TECH_SPEC §4.2, verbatim. The first read creates the file from these values,
// so a user never has to write projects-meta.json by hand.
export const DEFAULT_META = {
  manualLocalProjects: [],
  hiddenPaths: [],
  items: {},
};

export const LOCAL_STATUSES = ['In Progress', 'Review', 'Done', 'Archive'];
export const DEFAULT_LOCAL_STATUS = 'In Progress';

// TECH_SPEC §4.2: at most 10 tags, each at most 24 characters, and a note of at
// most 2,000. The values are limits on what the scan sends, so a hand-edited
// file cannot push a 40-character chip into the row.
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 24;
export const MAX_NOTE_LENGTH = 2000;

// Only `local` is a meaningful mode: it is what forces a folder with `.git` to
// show as Local. Anything else is treated as "no override" rather than kept,
// so a typo cannot silently change how a project is typed.
const MODES = new Set(['local']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Lowercase and trimmed, because tags are matched by search and shown as chips:
// `Kuliah` and `kuliah ` are one tag, and a tag made of spaces is not a tag.
function normalizeTags(value) {
  if (!Array.isArray(value)) return [];

  const seen = new Set();
  const tags = [];

  for (const entry of value) {
    if (typeof entry !== 'string') continue;

    // Truncated rather than dropped: a tag one character too long is still the
    // tag the user meant, and losing it would be the bigger surprise.
    const tag = entry.trim().toLowerCase().slice(0, MAX_TAG_LENGTH);
    if (tag === '' || seen.has(tag)) continue;

    seen.add(tag);
    tags.push(tag);
    if (tags.length === MAX_TAGS) break;
  }

  return tags;
}

// The note is free text, so only the ceiling and the type are enforced; its
// line breaks and spacing are the user's.
function normalizeNote(value) {
  if (typeof value !== 'string') return '';
  return value.length > MAX_NOTE_LENGTH ? value.slice(0, MAX_NOTE_LENGTH) : value;
}

function pathList(value) {
  if (!Array.isArray(value)) return [];

  const seen = new Set();
  const list = [];

  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') continue;

    const normalized = normalizePath(entry);
    const key = pathKey(normalized);
    // A folder listed twice, in any spelling, is one folder; the first spelling
    // is the one that gets displayed (TECH_SPEC §4.3).
    if (seen.has(key)) continue;

    seen.add(key);
    list.push(normalized);
  }

  return list;
}

// Every field is optional in the file but always present on the result, so the
// scanner never has to fall back and the project object keeps the §4.4 shape.
function normalizeItem(value) {
  if (!isPlainObject(value)) return null;

  return {
    pinned: value.pinned === true,
    tags: normalizeTags(value.tags),
    note: normalizeNote(value.note),
    mode: MODES.has(value.mode) ? value.mode : null,
    localStatus: LOCAL_STATUSES.includes(value.localStatus) ? value.localStatus : DEFAULT_LOCAL_STATUS,
  };
}

// Every `items` key is compared as a pathKey, so a file written in another
// letter case never splits one project into two entries.
function normalizeItems(value) {
  if (!isPlainObject(value)) return {};

  const items = {};

  for (const [key, item] of Object.entries(value)) {
    const normalized = normalizeItem(item);
    if (!normalized) continue;

    items[pathKey(key)] = normalized;
  }

  return items;
}

// A refused patch carries the code and status from TECH_SPEC §8.2 so the route
// can answer with the envelope without translating anything. Unlike a corrupt
// file, this one is the client's fault and the file on disk is left alone.
export class MetaValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MetaValidationError';
    this.code = 'VALIDATION_ERROR';
    this.httpStatus = 400;
  }
}

function invalid(message) {
  throw new MetaValidationError(message);
}

// The patch API writes these five fields and nothing else; `mode` is kept from
// the file because it is changed by the convert-to-Git action, not by a patch.
const PATCHABLE_FIELDS = ['pinned', 'tags', 'localStatus', 'note', 'hidden'];

// `null` is not a missing key: an explicit null is a client bug, not a request
// to keep the old value.
function has(changes, key) {
  return Object.prototype.hasOwnProperty.call(changes, key) && changes[key] !== undefined;
}

function validatePath(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    invalid('path must be an absolute folder path.');
  }

  const trimmed = value.trim();
  if (!path.isAbsolute(trimmed)) {
    invalid('path must be an absolute folder path.');
  }

  return normalizePath(trimmed);
}

// Same rules as the read side, except an over-limit value is refused instead of
// cut: the read side guards the UI against a hand-edited file, while a write
// that silently shortened a tag or note would lose what the user typed.
function validateTags(value) {
  if (!Array.isArray(value)) invalid('tags must be an array of strings.');

  const seen = new Set();
  const tags = [];

  for (const entry of value) {
    if (typeof entry !== 'string') invalid('tags must be an array of strings.');

    const tag = entry.trim().toLowerCase();
    if (tag === '') invalid('tags must not contain empty entries.');
    if (tag.length > MAX_TAG_LENGTH) {
      invalid(`Each tag must be at most ${MAX_TAG_LENGTH} characters long.`);
    }

    // A repeat is the same tag, not an eleventh one: it takes no slot.
    if (seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }

  if (tags.length > MAX_TAGS) invalid(`tags must contain at most ${MAX_TAGS} distinct tags.`);

  return tags;
}

function validateNote(value) {
  if (typeof value !== 'string') invalid('note must be a string.');
  if (value.length > MAX_NOTE_LENGTH) {
    invalid(`note must be at most ${MAX_NOTE_LENGTH} characters long.`);
  }

  return value;
}

function validateLocalStatus(value) {
  if (!LOCAL_STATUSES.includes(value)) {
    invalid(`localStatus must be one of: ${LOCAL_STATUSES.join(', ')}.`);
  }

  return value;
}

function validateBoolean(value, label) {
  if (typeof value !== 'boolean') invalid(`${label} must be true or false.`);
  return value;
}

// Only the keys the caller sent are checked and returned, so a patch of `note`
// never has to repeat the tags it wants to keep.
function validateChanges(value) {
  if (!isPlainObject(value)) invalid('changes must be a JSON object.');

  const changes = {};

  if (has(value, 'pinned')) changes.pinned = validateBoolean(value.pinned, 'pinned');
  if (has(value, 'tags')) changes.tags = validateTags(value.tags);
  if (has(value, 'localStatus')) changes.localStatus = validateLocalStatus(value.localStatus);
  if (has(value, 'note')) changes.note = validateNote(value.note);
  if (has(value, 'hidden')) changes.hidden = validateBoolean(value.hidden, 'hidden');

  return changes;
}

// The file as the user wrote it, not the normalized read view: a hand-written
// unknown key or a path in another spelling must survive a patch untouched.
async function readRawMeta(store) {
  const raw = await store.readMeta(() => structuredClone(DEFAULT_META));
  return isPlainObject(raw) ? raw : structuredClone(DEFAULT_META);
}

// Stored paths keep the case of the first spelling (TECH_SPEC §4.3), so an
// existing key is reused rather than replaced by the patch's own case.
function existingItemKey(items, key) {
  return Object.keys(items).find((candidate) => pathKey(candidate) === key) ?? null;
}

function withHiddenPath(list, projectPath, hidden) {
  const paths = pathList(list);
  const key = pathKey(projectPath);
  const kept = paths.filter((entry) => pathKey(entry) !== key);

  if (!hidden) return kept;

  // Already present: the stored spelling is kept as is.
  return kept.length === paths.length ? [...paths, projectPath] : paths;
}

// Turns the raw file plus one validated patch into the next raw file. Only the
// patched item is rewritten; every other item and list is copied as it was.
function applyPatch(raw, projectPath, key, changes) {
  const items = isPlainObject(raw.items) ? raw.items : {};
  const existingKey = existingItemKey(items, key);
  const itemKey = existingKey ?? projectPath;
  const itemFields = PATCHABLE_FIELDS.filter((field) => field !== 'hidden');

  // Starting from the normalized item means a new entry has every §4.2 default,
  // and a patch over an existing one can only change the fields it names:
  // `mode` is carried over untouched because no patch may set it.
  const item = normalizeItem(items[itemKey]) ?? normalizeItem({});

  for (const field of itemFields) {
    if (Object.hasOwn(changes, field)) item[field] = changes[field];
  }

  // A `hidden`-only patch must not invent an item the user never set anything on.
  const itemChanged = existingKey !== null || itemFields.some((field) => Object.hasOwn(changes, field));

  return {
    ...raw,
    manualLocalProjects: pathList(raw.manualLocalProjects),
    hiddenPaths: Object.hasOwn(changes, 'hidden')
      ? withHiddenPath(raw.hiddenPaths, projectPath, changes.hidden)
      : pathList(raw.hiddenPaths),
    items: itemChanged ? { ...items, [itemKey]: item } : items,
  };
}

// Same rule as withHiddenPath, for the manual list: an entry that is already
// there keeps its stored spelling (TECH_SPEC §4.3), and removing it takes every
// spelling of the same folder out by pathKey.
function withManualPath(list, projectPath, { add }) {
  const paths = pathList(list);
  const key = pathKey(projectPath);
  const present = paths.some((entry) => pathKey(entry) === key);

  if (add) return present ? paths : [...paths, projectPath];
  return present ? paths.filter((entry) => pathKey(entry) !== key) : paths;
}

// Writes one project's metadata (TECH_SPEC §4.2). The whole file is rewritten
// from its raw form, so fields the patch does not name are preserved; read and
// write share one queue so two concurrent patches never lose each other's work.
export function createMetaService({ store } = {}) {
  if (!store) throw new Error('createMetaService requires store');

  // The store queues only the write, not the read that came before it, so two
  // patches arriving together could both read the same old file and the second
  // write would drop the first one's change. One chain here covers the whole
  // read-modify-write (TECH_SPEC §4.3).
  let writeChain = Promise.resolve();

  function enqueueMetaWrite(task) {
    const next = writeChain.then(task, task);
    // A refused patch must not poison every later one.
    writeChain = next.catch(() => {});
    return next;
  }

  async function readMeta() {
    let raw;

    try {
      // A store with no metadata reader (the empty store server/index.js uses
      // for tests that only exercise the guard) has no metadata to report.
      if (typeof store.readMeta !== 'function') return { ...DEFAULT_META, items: {} };
      raw = await store.readMeta(() => structuredClone(DEFAULT_META));
    } catch (error) {
      // A corrupt metadata file must not take the dashboard down with it: the
      // scan continues on the defaults and the file is left untouched for the
      // user to fix (TECH_SPEC §4.3: never overwrite what we cannot parse).
      if (error instanceof StoreError) return { ...DEFAULT_META, items: {} };
      throw error;
    }

    return {
      manualLocalProjects: pathList(raw?.manualLocalProjects),
      hiddenPaths: pathList(raw?.hiddenPaths),
      items: normalizeItems(raw?.items),
    };
  }

  function assertWritable() {
    if (typeof store.writeMeta !== 'function') {
      throw new StoreError('CONFIG_INVALID', `${META_FILE} cannot be written by this store.`);
    }
  }

  async function patchMeta({ path: rawPath, changes } = {}) {
    const projectPath = validatePath(rawPath);
    const validated = validateChanges(changes);
    const key = pathKey(projectPath);

    assertWritable();

    // Read back through readMeta so the caller gets the same normalized shape a
    // scan would see, rather than raw file values a second read would interpret.
    return enqueueMetaWrite(async () => {
      const raw = await readRawMeta(store);
      const next = applyPatch(raw, projectPath, key, validated);

      await store.writeMeta(next);

      const meta = await readMeta();
      return {
        meta,
        item: meta.items[key] ?? null,
        hidden: meta.hiddenPaths.some((entry) => pathKey(entry) === key),
      };
    });
  }

  // Adds one folder to manualLocalProjects. On the same read-modify-write chain
  // as patchMeta, because both rewrite the whole file: two writes that each
  // read the old file would drop one of them. Only the manual list is replaced;
  // hiddenPaths and items are copied from the raw file untouched, so a
  // hand-written value this service does not understand survives.
  async function addManualProject({ path: rawPath } = {}) {
    const projectPath = validatePath(rawPath);

    assertWritable();

    return enqueueMetaWrite(async () => {
      const raw = await readRawMeta(store);
      const next = withManualPath(raw.manualLocalProjects, projectPath, { add: true });
      const added = next.length !== pathList(raw.manualLocalProjects).length;

      // A folder already on the list is a no-op on disk: the file keeps its
      // spelling and mtime. The route refuses this case before calling here.
      if (added) await store.writeMeta({ ...raw, manualLocalProjects: next });

      return { meta: await readMeta(), added };
    });
  }

  // Drops one folder from manualLocalProjects and nothing else: the folder on
  // disk, its metadata item and any hiddenPaths entry are left as they are.
  async function removeManualProject({ path: rawPath } = {}) {
    const projectPath = validatePath(rawPath);

    assertWritable();

    return enqueueMetaWrite(async () => {
      const raw = await readRawMeta(store);
      const next = withManualPath(raw.manualLocalProjects, projectPath, { add: false });
      const removed = next.length !== pathList(raw.manualLocalProjects).length;

      // Nothing matched: write nothing, so a stale tab cannot rewrite the file.
      if (removed) await store.writeMeta({ ...raw, manualLocalProjects: next });

      return { meta: await readMeta(), removed };
    });
  }

  // Drops `mode: "local"` from one item after Convert to Git Repo succeeds
  // (TECH_SPEC §4.2, ticket 04). It cannot go through patchMeta because `mode`
  // is deliberately not in PATCHABLE_FIELDS, so the API cannot set it; only
  // this server-side action may clear it. Every other item field, the other
  // items and both path lists are copied from the raw file as they were, and
  // the item itself stays even when `mode` was its only value: metadata is not
  // deleted when a project changes type (ticket 04 notes).
  async function clearModeLocal({ path: rawPath } = {}) {
    const projectPath = validatePath(rawPath);
    const key = pathKey(projectPath);

    assertWritable();

    return enqueueMetaWrite(async () => {
      const raw = await readRawMeta(store);
      const items = isPlainObject(raw.items) ? raw.items : {};
      const existingKey = existingItemKey(items, key);
      const existing = existingKey === null ? null : items[existingKey];

      // Written the way the file stores it: the key spelling is kept, the other
      // fields stay verbatim, and a missing `mode` means there is nothing to do.
      if (!isPlainObject(existing) || !Object.hasOwn(existing, 'mode')) {
        return { meta: await readMeta(), cleared: false };
      }

      const { mode, ...rest } = existing;
      if (mode !== 'local') {
        return { meta: await readMeta(), cleared: false };
      }

      const nextItems = { ...items, [existingKey]: rest };
      await store.writeMeta({ ...raw, items: nextItems });

      return { meta: await readMeta(), cleared: true };
    });
  }

  return { readMeta, patchMeta, addManualProject, removeManualProject, clearModeLocal };
}
