import { stat } from 'node:fs/promises';
import path from 'node:path';

import { pathKey } from './paths.js';

// Adding or removing one manual Local project (TECH_SPEC §8.3, ticket 04). The
// route only validates the shape of the body; every rule about what may be
// written lives here, so the metadata service keeps knowing nothing about the
// scan cache and the route keeps knowing nothing about the file.
const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  PATH_NOT_FOUND: 404,
  PATH_NOT_READABLE: 403,
  ALREADY_EXISTS: 409,
  PROJECT_NOT_FOUND: 404,
};

export class ManualProjectError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ManualProjectError';
    this.code = code;
    // Carried on the error so the route answers with the §8.2 envelope without
    // repeating the code-to-status table.
    this.httpStatus = ERROR_STATUS[code] ?? 500;
  }
}

// The folder must exist and be a directory. A file at that path is reported as
// PATH_NOT_FOUND rather than a new code, the same way the folder picker does.
async function assertFolder(target, statImpl) {
  let info;

  try {
    info = await statImpl(target);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw new ManualProjectError('PATH_NOT_FOUND', `Folder not found: ${target}.`);
    }
    throw new ManualProjectError(
      'PATH_NOT_READABLE',
      `This folder cannot be read. Check the permissions for ${target}.`,
    );
  }

  if (!info.isDirectory()) {
    throw new ManualProjectError('PATH_NOT_FOUND', `Not a folder: ${target}.`);
  }
}

function assertAbsolute(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ManualProjectError('VALIDATION_ERROR', 'path must be a non-empty string.');
  }

  const trimmed = value.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new ManualProjectError('VALIDATION_ERROR', 'path must be an absolute folder path.');
  }

  return trimmed;
}

export function createManualProjectService({ projectService, stat: statImpl = stat } = {}) {
  if (!projectService) throw new Error('createManualProjectService requires projectService');

  const { metaService } = projectService;

  async function add({ path: rawPath } = {}) {
    const requested = assertAbsolute(rawPath);
    const key = pathKey(requested);

    await assertFolder(path.resolve(requested), statImpl);

    // Every list is checked before anything is written: adding a folder that is
    // already listed under any spelling would either duplicate the row or
    // silently undo a hide (TECH_SPEC §8.3, ticket 04 notes: 409 ALREADY_EXISTS).
    const known = await projectService.getProject(requested);
    const meta = await metaService.readMeta();
    const inManual = meta.manualLocalProjects.some((entry) => pathKey(entry) === key);
    const hidden = meta.hiddenPaths.some((entry) => pathKey(entry) === key);

    if (hidden) {
      throw new ManualProjectError(
        'ALREADY_EXISTS',
        `This folder is hidden from the list. Show it again in Settings instead: ${requested}.`,
      );
    }

    if (known || inManual) {
      throw new ManualProjectError(
        'ALREADY_EXISTS',
        `This folder is already in the list: ${known?.path ?? requested}.`,
      );
    }

    const { meta: nextMeta } = await metaService.addManualProject({ path: requested });
    // The stored spelling is what the scan will use, so it is what the answer
    // and the cache are keyed on.
    const storedPath =
      nextMeta.manualLocalProjects.find((entry) => pathKey(entry) === key) ?? path.resolve(requested);

    // Only this one folder changed, so only this one row is read and swapped
    // into the cache (TECH_SPEC §5 performance): the other projects keep their
    // facts and scannedAt. With no cache yet updateProject is a no-op and the
    // next GET scans everything anyway.
    const project = await projectService.readOne(storedPath);
    if (project) projectService.updateProject(project);

    // A folder that vanished between the stat and this read has nothing to
    // answer with, but the manual entry stays in the file.
    return { project };
  }

  async function remove({ path: rawPath } = {}) {
    const requested = assertAbsolute(rawPath);
    const key = pathKey(requested);
    const meta = await metaService.readMeta();
    const storedPath = meta.manualLocalProjects.find((entry) => pathKey(entry) === key);

    // Only a manual entry can be removed this way. A scanned project is removed
    // with `hidden: true` and keeps its metadata (TECH_SPEC §8.3).
    if (!storedPath) {
      throw new ManualProjectError(
        'PROJECT_NOT_FOUND',
        'This folder is not a manually added project. Rescan and try again.',
      );
    }

    await metaService.removeManualProject({ path: storedPath });

    // The row leaves the cache without a rescan. The exception is a folder that
    // is also a scan result (a hand-edited file, or a root added later): the
    // table is showing the scanned row, so it stays listed.
    const known = await projectService.getProject(storedPath);
    if (!known || known.source === 'manual') {
      projectService.updateProject(null, storedPath);
    }

    return { ok: true };
  }

  return { add, remove };
}
