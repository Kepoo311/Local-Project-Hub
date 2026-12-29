import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { normalizePath } from './paths.js';

// The picker only ever walks folders (TECH_SPEC §5.1). Names and paths leave
// this module; file contents never do.
const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  PATH_NOT_READABLE: 403,
  PATH_NOT_FOUND: 404,
};

export class FolderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FolderError';
    this.code = code;
    // Carried on the error so apiErrorHandler can answer without every route
    // repeating the code-to-status table (TECH_SPEC §8.2).
    this.httpStatus = ERROR_STATUS[code] ?? 500;
  }
}

// Drive letters start at C: because A: and B: are the legacy floppy letters; on
// a machine that still maps them the probe can stall for seconds, and every
// real Windows install has its system drive at C: or later.
const DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

function isAbsoluteFolder(value) {
  return path.isAbsolute(value);
}

function compareNames(a, b) {
  // Case-insensitive first so `alpha` and `Beta` interleave like Explorer does,
  // then by raw name so two folders differing only in case keep a stable order.
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name)
  );
}

// fs errors mean different things to the user, and only the code says which:
// a missing folder is a typo to fix, an unreadable one is a permission problem
// (TECH_SPEC §8.2).
function folderErrorFrom(error, target) {
  switch (error?.code) {
    case 'EACCES':
    case 'EPERM':
      return new FolderError(
        'PATH_NOT_READABLE',
        `This folder cannot be read. Check the permissions for ${target}.`,
      );
    case 'ENOENT':
    case 'ENOTDIR':
      return new FolderError('PATH_NOT_FOUND', `Folder not found: ${target}.`);
    case 'EBUSY':
    case 'EAGAIN':
      return new FolderError('PATH_NOT_READABLE', `This folder is busy: ${target}.`);
    default:
      return new FolderError(
        'PATH_NOT_READABLE',
        `This folder cannot be read: ${target} (${error?.code ?? 'unknown error'}).`,
      );
  }
}

export function createFolderService({
  stat: statImpl = stat,
  readdir: readdirImpl = readdir,
  home = homedir(),
  platform = process.platform,
} = {}) {
  async function listDrives() {
    if (platform !== 'win32') return [];

    // Probed in parallel so the answer costs one round trip, not one per letter.
    const found = await Promise.all(
      DRIVE_LETTERS.map(async (letter) => {
        const root = `${letter}:\\`;
        try {
          const info = await statImpl(root);
          return info.isDirectory() ? { name: `${letter}:`, path: root } : null;
        } catch {
          // An unused letter is not an error; it is simply not offered.
          return null;
        }
      }),
    );

    return found.filter(Boolean);
  }

  function homeEntry() {
    const resolved = normalizePath(home);
    return { name: path.basename(resolved) || resolved, path: resolved };
  }

  async function listFolder(target) {
    const trimmed = target.trim();

    if (!isAbsoluteFolder(trimmed)) {
      throw new FolderError(
        'VALIDATION_ERROR',
        'path must be an absolute folder path, for example C:\\Projects.',
      );
    }

    const resolved = normalizePath(trimmed);

    let info;
    try {
      info = await statImpl(resolved);
    } catch (error) {
      throw folderErrorFrom(error, resolved);
    }

    if (!info.isDirectory()) {
      throw new FolderError('PATH_NOT_FOUND', `Not a folder: ${resolved}.`);
    }

    let entries;
    try {
      entries = await readdirImpl(resolved, { withFileTypes: true });
    } catch (error) {
      throw folderErrorFrom(error, resolved);
    }

    const dirs = [];

    for (const entry of entries) {
      // Dot-folders hold app state, not projects (TECH_SPEC §5.1).
      if (entry.name.startsWith('.')) continue;
      // A symlink or junction is skipped, never followed: opening one would
      // hand the hub a path that is not where the folder really lives. Node
      // reports a Windows junction as a link entry, so this one check covers
      // both.
      if (entry.isSymbolicLink()) continue;
      // Files are never listed, only folders.
      if (!entry.isDirectory()) continue;

      dirs.push({ name: entry.name, path: path.join(resolved, entry.name) });
    }

    dirs.sort(compareNames);

    // A drive root is its own parent; reporting it as parent would make the
    // Backspace control a no-op loop.
    const parent = path.dirname(resolved);

    return { path: resolved, parent: parent === resolved ? null : parent, dirs };
  }

  return {
    // No path is the picker's starting point: the drives plus the home folder,
    // which is where a user's projects almost always are (TECH_SPEC §5.1).
    async list({ path: target } = {}) {
      if (target === undefined || target === null || target === '') {
        return { path: null, parent: null, dirs: [...(await listDrives()), homeEntry()] };
      }

      if (typeof target !== 'string') {
        throw new FolderError('VALIDATION_ERROR', 'path must be a single folder path.');
      }

      return listFolder(target);
    },
  };
}
