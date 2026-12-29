import { pathKey } from './paths.js';

// PATCH /api/projects/meta in one place (TECH_SPEC §8.3, ticket 02). The route
// validates the shape of the body and hands over to this service, so the cache
// decisions and the project row rebuild live here where they can be tested
// without Express (AGENTS.md: routes only validate and call a service).
// A refused value is the metadata service's MetaValidationError (400); the
// unknown-path case adds MetaActionError below.
const ERROR_STATUS = {
  PROJECT_NOT_FOUND: 404,
};

// A typed error for the unknown-path case, so the route answers with the §8.2
// envelope without repeating the code-to-status table.
export class MetaActionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MetaActionError';
    this.code = code;
    this.httpStatus = ERROR_STATUS[code] ?? 500;
  }
}

// The metadata service refuses bad values with MetaValidationError (400). The
// path must name a project the server already knows, so a stale tab cannot
// write metadata for a folder outside the watch list (§8.1); the one exception
// is un-hiding a path that is already in hiddenPaths, because such a project is
// not in the scan cache by definition.
export function createMetaActionsService({ projectService }) {
  if (!projectService) throw new Error('createMetaActionsService requires projectService');

  async function patchProjectMeta({ path: rawPath, changes = {} } = {}) {
    const known = await projectService.getProject(rawPath);

    if (!known) {
      const meta = await projectService.metaService.readMeta();
      const key = pathKey(rawPath);
      const wasHidden = meta.hiddenPaths.some((entry) => pathKey(entry) === key);

      if (!wasHidden || changes.hidden !== false) {
        throw new MetaActionError('PROJECT_NOT_FOUND', 'Unknown project. Rescan and try again.');
      }
    }

    // The server's own spelling of the path is what gets written, so a request
    // in another letter case cannot fork one project into two keys.
    const targetPath = known?.path ?? rawPath;
    const result = await projectService.metaService.patchMeta({ path: targetPath, changes });

    // A hidden project has no row to show. Only that row leaves the cache;
    // every other project keeps its facts and scannedAt (TECH_SPEC §5).
    if (result.hidden) {
      projectService.updateProject(null, targetPath);
      return { project: null };
    }

    // A path that was hidden and is shown again was never in the cache, so its
    // facts are read from disk for that one row and swapped in, without
    // dropping the rest of the cache (TECH_SPEC §5 performance).
    if (!known) {
      const project = await projectService.readOne(targetPath);
      if (project) projectService.updateProject(project);
      return { project };
    }

    // A `hidden: false` on a project that has no metadata yet writes nothing,
    // so the project is still exactly what the scan produced.
    if (!result.item) {
      return { project: known };
    }

    const project = {
      ...known,
      pinned: result.item.pinned,
      tags: [...result.item.tags],
      note: result.item.note,
      // The scanner reads a Local status from the metadata item, so the cached
      // row has to carry it or the dropdown would snap back.
      local: known.local ? { ...known.local, status: result.item.localStatus } : null,
    };

    projectService.updateProject(project);
    return { project };
  }

  return { patchProjectMeta };
}
