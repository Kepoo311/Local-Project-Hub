import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CONFIG_FILE = 'config.json';
export const META_FILE = 'projects-meta.json';

// Maps a store failure code onto its HTTP status from TECH_SPEC §8.2, so a
// route can answer with the envelope without translating strings. CONFIG_INVALID
// is the only code the store raises today and §8.2 puts it at 500 — the point of
// keeping the code is that the user is told WHICH file is broken and why, not
// that an internal error happened.
const STORE_ERROR_STATUS = {
  CONFIG_INVALID: 500,
};

export class StoreError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'StoreError';
    this.code = code;
    this.httpStatus = STORE_ERROR_STATUS[code] ?? 500;
  }
}

// HUB_DATA_DIR wins over --sandbox because it is the only explicit override:
// tests and a user pinning a directory both need it to beat the development
// flag. Order: HUB_DATA_DIR, then sandbox/.data, then the repo root. TECH_SPEC
// §4.3 leaves this precedence unstated, so it is decided here and recorded in
// PROJECT_STATE.md.
export function resolveDataDir({ repoRoot, sandbox = false, env = process.env }) {
  const override = env.HUB_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  return sandbox ? path.join(path.resolve(repoRoot), 'sandbox', '.data') : path.resolve(repoRoot);
}

export function createStore({ dataDir, defaultConfig = null }) {
  if (!dataDir) throw new Error('createStore requires dataDir');

  const root = path.resolve(dataDir);
  // One promise chain per file, so two concurrent saves of the same file run
  // one after the other instead of interleaving their temp writes and renames
  // (TECH_SPEC §4.3).
  const queues = new Map();

  const filePath = (name) => path.join(root, name);

  function enqueue(name, task) {
    const previous = queues.get(name) ?? Promise.resolve();
    // Chain with the same handler for both outcomes: a failed save must not
    // poison every later save of that file.
    const next = previous.then(task, task);
    queues.set(
      name,
      next.catch(() => {}),
    );
    return next;
  }

  // A file we could not parse may be the user's only copy of their settings, so
  // a save must refuse to replace it rather than silently fixing the typo by
  // destroying the file (TECH_SPEC §4.3).
  async function assertExistingIsValid(name) {
    let raw;

    try {
      raw = await readFile(filePath(name), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    try {
      JSON.parse(raw);
    } catch (error) {
      throw new StoreError(
        'CONFIG_INVALID',
        `${name} is not valid JSON. Fix or delete the file, then restart.`,
        { cause: error },
      );
    }
  }

  async function writeAtomic(name, value) {
    await assertExistingIsValid(name);

    const target = filePath(name);
    // The temp file sits next to the target so the rename stays on one volume,
    // which is what makes the swap atomic rather than a copy.
    const temp = `${target}.tmp`;

    await mkdir(root, { recursive: true });
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');

    try {
      await rename(temp, target);
    } catch (error) {
      // A failed swap must not leave a stray temp file behind for the next
      // save to trip over.
      await rm(temp, { force: true });
      throw error;
    }

    return value;
  }

  function writeJson(name, value) {
    return enqueue(name, () => writeAtomic(name, value));
  }

  async function readJson(name, fallbackFactory) {
    let raw;

    try {
      raw = await readFile(filePath(name), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // First run: create the file from the default so the user never has to
      // edit JSON by hand to get started (ticket 03).
      return writeJson(name, fallbackFactory());
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      // Never overwrite a file we could not parse: it may be the user's only
      // copy of their settings.
      throw new StoreError(
        'CONFIG_INVALID',
        `${name} is not valid JSON. Fix or delete the file, then restart.`,
        { cause: error },
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new StoreError('CONFIG_INVALID', `${name} must contain a JSON object.`);
    }

    return parsed;
  }

  return {
    dataDir: root,

    readConfig() {
      if (!defaultConfig) throw new Error('createStore needs defaultConfig to read config.json');
      // structuredClone keeps callers from mutating the shared default.
      return readJson(CONFIG_FILE, () => structuredClone(defaultConfig));
    },

    // Same atomic write and per-file queue as config.json (TECH_SPEC §4.3).
    // The fallback is passed in by the caller so the defaults live with the
    // metadata rules in metaService.js, not here.
    readMeta(fallbackFactory) {
      return readJson(META_FILE, fallbackFactory);
    },

    writeConfig(config) {
      return writeJson(CONFIG_FILE, config);
    },

    // Metadata goes through the same queue and atomic swap as config.json
    // (TECH_SPEC §4.3): a half-written projects-meta.json would lose every
    // pin, tag and note the user set, and there is no second copy of it.
    writeMeta(meta) {
      return writeJson(META_FILE, meta);
    },
  };
}
