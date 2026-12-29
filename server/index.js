import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import express from 'express';

import {
  apiErrorHandler,
  apiNotFound,
  createApiBodyParser,
  createApiGuard,
  mountStatic,
  sendError,
} from './middleware.js';
import { configureGitEnvironment } from './gitService.js';
import { createConfigService } from './configService.js';
import { createFolderService } from './folders.js';
import { createGitActionsService } from './gitActions.js';
import { createGitChangesService } from './gitChanges.js';
import { createLauncher } from './launcher.js';
import { createManualProjectService } from './manualProjects.js';
import { createMetaActionsService } from './metaActions.js';
import { createProjectService } from './scanner.js';
import { createPresenceService, openPresenceStream, PRESENCE_PATH } from './presence.js';
import { createStore, resolveDataDir, StoreError } from './store.js';
import { pathKey } from './paths.js';

// Development runs on its own port and data directory so it can coexist with
// the daily app (TECH_SPEC §2).
export const SANDBOX_PORT = 4174;
export const DEFAULT_PORT = 4173;

// Derived from this file's location so the folder can be moved and still find
// config.example.json, its data directory and the built frontend.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

// Only this loopback address is ever bound (TECH_SPEC §8.1). Not configurable
// on purpose: the server can launch programs on the user's machine.
const HOST = '127.0.0.1';

export function parseArgs(argv) {
  return {
    sandbox: argv.includes('--sandbox'),
    // Only launch-hub.vbs passes this: the server then exits once the last hub
    // window has closed its presence stream (TECH_SPEC §9).
    exitOnIdle: argv.includes('--exit-on-idle'),
  };
}

// Sandbox keeps its fixed port whatever the config says, so development never
// collides with the daily app on 4173 (TECH_SPEC §2).
// A port outside the range in TECH_SPEC §4.1 is rejected at startup: listen()
// would otherwise fail silently and the app would exit without explaining why.
export function resolvePort({ sandbox = false, config = null } = {}) {
  if (sandbox) return SANDBOX_PORT;

  const port = config?.port ?? DEFAULT_PORT;

  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new StoreError(
      'CONFIG_INVALID',
      `config.json: port must be an integer between 1024 and 65535, got ${JSON.stringify(port)}.`,
    );
  }

  return port;
}

async function loadExampleConfig() {
  const raw = await readFile(path.join(REPO_ROOT, 'config.example.json'), 'utf8');
  return JSON.parse(raw);
}

// Runs before the listener starts: a missing config.json is created from the
// example with empty root lists, and a corrupt one stops startup with
// CONFIG_INVALID instead of being overwritten (TECH_SPEC §4.3).
export async function bootstrap({ sandbox = false, env = process.env, repoRoot = REPO_ROOT } = {}) {
  const dataDir = resolveDataDir({ repoRoot, sandbox, env });
  const store = createStore({ dataDir, defaultConfig: await loadExampleConfig() });

  try {
    const config = await store.readConfig();
    return { store, config, dataDir };
  } catch (error) {
    // Naming the directory turns a bare "config.json is invalid" into something
    // the user can act on, since the file may live outside the app folder.
    if (error instanceof StoreError) {
      error.message = `${error.message} Looked for it in ${dataDir}.`;
    }
    throw error;
  }
}

// Without a store the app still serves: the projects route answers with an
// empty list instead of reading config.json from a folder the caller never
// chose. Tests that only care about the guard use this path.
// The shape must still satisfy the TECH_SPEC §4.1 table — a partial config
// would make any route that validates it fail with VALIDATION_ERROR.
function createEmptyStore() {
  const config = {
    port: DEFAULT_PORT,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: [],
    editors: [],
  };

  return {
    readConfig: async () => config,
    readMeta: async () => ({ manualLocalProjects: [], hiddenPaths: [], items: {} }),
  };
}

// The services report failures as typed errors that already carry the HTTP
// status and API code from TECH_SPEC §8.2, so a route never repeats that table.
// Anything else falls through to the shared 500 handler.
function replyWithServiceError(res, error, next) {
  if (!error?.code || !error?.httpStatus) return next(error);

  sendError(res, error.httpStatus, error.code, error.message);
}

export function createApp({ sandbox = false, distDir = DIST_DIR, store = null, idleGraceMs = undefined } = {}) {
  const app = express();
  const projectService = createProjectService({ store: store ?? createEmptyStore() });
  app.locals.projectService = projectService;
  // One presence table per app. The route is always mounted; only a server
  // started with --exit-on-idle attaches an idle handler (startServer), so a
  // plain `npm start` keeps serving after every window closed.
  const presence = createPresenceService(idleGraceMs === undefined ? {} : { graceMs: idleGraceMs });
  app.locals.presence = presence;

  // Both services sit on app.locals for the same reason the project service
  // does: a later route (Settings, ticket 06) can reach them without this
  // closure growing a second copy of the same state.
  app.locals.configService = store ? createConfigService({ store }) : null;
  app.locals.manualProjectService = createManualProjectService({ projectService });
  app.locals.metaActions = createMetaActionsService({ projectService });
  // One per app, so the per-repo write lock (TECH_SPEC §6.1) is shared by every
  // request this server handles; later routes (fetch-all, init) use the same
  // instance instead of starting a second lock table.
  app.locals.gitActions = createGitActionsService({ projectService });
  // Read-only, so it shares no lock with gitActions: reading changes never
  // blocks a Fetch or Pull and is never blocked by one.
  app.locals.gitChanges = createGitChangesService({ projectService });
  app.locals.folderService = createFolderService();
  app.locals.launcher = createLauncher();

  // Guardrails sit before any route so no /api handler can ever answer a
  // foreign Host/Origin (TECH_SPEC §8.1).
  app.use('/api', createApiGuard({ sandbox }));

  // The body parser is mounted per-route, not globally: an unknown /api route
  // must answer 404 for every method, not 400 for a missing Content-Type
  // (TECH_SPEC §8.3).
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, app: 'local-project-hub' });
  });

  // One open stream per visible hub window (TECH_SPEC §9). Read-only: the route
  // answers with an event stream of keep-alive comments, so the UI only needs
  // EventSource and no data ever travels from the page back to the server.
  app.get(PRESENCE_PATH, (req, res) => {
    openPresenceStream(req, res, app.locals.presence);
  });

  // The route only turns the query into a flag and hands over to the service
  // (AGENTS.md); caching, scanning and refresh live in scanner.js. The service
  // sits on app.locals so a later route that changes the roots can invalidate
  // the cache without reaching back into this closure.
  app.get('/api/projects', async (req, res, next) => {
    try {
      const result = await projectService.getProjects({ refresh: req.query.refresh === 'true' });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // Folder picker (TECH_SPEC §5.1): the browser cannot read a full path from the
  // native dialog, so it walks folders through this route instead. No body is
  // parsed and no path is required — the missing `path` case is the picker's
  // starting point. Only folder names and paths ever leave the service.
  app.get('/api/fs/dirs', async (req, res, next) => {
    try {
      res.json(await app.locals.folderService.list({ path: req.query.path }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  app.get('/api/config', async (req, res, next) => {
    // Without a store there is no config.json to read; the guard and the empty
    // list routes still work, which is what the guard tests need.
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    try {
      res.json(await app.locals.configService.read());
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // A PUT changes data, so it takes the per-route body parser: a request without
  // Content-Type: application/json is refused before the service sees it, while
  // unknown /api routes keep answering 404 (TECH_SPEC §8.3).
  app.put('/api/config', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    try {
      const result = await app.locals.configService.save(req.body);
      // The roots, depth and ignore list are what the scan reads, so a save
      // that changed any of them must not leave the old scan in memory
      // (TECH_SPEC §5 performance).
      app.locals.projectService.invalidate();
      res.json(result);
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Opens a known project in a configured editor (TECH_SPEC §7, §8.3). The
  // path is matched against the scanned projects, never trusted as given: the
  // server is the one that may start a program on this machine (§8.1).
  app.post('/api/projects/open', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const { path: requestedPath, editorId } = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};

    if (typeof requestedPath !== 'string' || requestedPath.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'path must be a non-empty string.');
    }
    if (typeof editorId !== 'string' || editorId.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'editorId must be a non-empty string.');
    }

    try {
      const { projects } = await app.locals.projectService.getProjects();

      let project = null;
      try {
        const key = pathKey(requestedPath.trim());
        project = projects.find((candidate) => pathKey(candidate.path) === key) ?? null;
      } catch {
        // A path that cannot even be normalised is simply not a known project.
        project = null;
      }

      if (!project) {
        return sendError(res, 404, 'PROJECT_NOT_FOUND', 'Unknown project. Rescan and try again.');
      }

      const { config } = await app.locals.configService.read();
      // A disabled editor is treated as unknown: the UI hides it, so a stale
      // tab must not be able to launch it.
      const editor = (config.editors ?? []).find((entry) => entry.id === editorId && entry.enabled !== false);

      if (!editor) {
        return sendError(
          res,
          404,
          'EDITOR_NOT_FOUND',
          `Editor "${editorId}" is not configured or is disabled. Check it in Settings.`,
        );
      }

      // The server's own spelling of the path is what the editor receives, so
      // the client cannot hand over a different spelling of the same folder.
      await app.locals.launcher.launch(editor, project.path);
      res.json({ ok: true });
    } catch (error) {
      // Launcher failures already carry code and httpStatus from §8.2.
      replyWithServiceError(res, error, next);
    }
  });

  // Writes one project's metadata (TECH_SPEC §8.3, ticket 02). The route only
  // checks the shape of the body and hands over to the service, which decides
  // what may be written and how the scan cache changes (server/metaActions.js).
  app.patch('/api/projects/meta', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { path: rawPath, ...changes } = body;

    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'path must be a non-empty string.');
    }

    try {
      const result = await app.locals.metaActions.patchProjectMeta({
        path: rawPath.trim(),
        changes,
      });
      return res.json(result);
    } catch (error) {
      // MetaValidationError (400), MetaActionError (404) and StoreError
      // (500 CONFIG_INVALID) already carry the status and code from §8.2.
      return replyWithServiceError(res, error, next);
    }
  });

  // Adds one folder to manualLocalProjects (TECH_SPEC §8.3, ticket 04). This is
  // one of the two routes that accept a path the server does not know yet
  // (§8.1), so the service insists on an absolute path to a folder that exists
  // and refuses anything already listed in any form.
  app.post('/api/projects/local', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

    try {
      res.json(await app.locals.manualProjectService.add({ path: body.path }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Removes a manual folder from the list without touching the folder on disk.
  // Only a manual entry can go this way; a scanned project uses `hidden: true`.
  app.delete('/api/projects/local', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

    try {
      res.json(await app.locals.manualProjectService.remove({ path: body.path }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // The hidden paths are read from the metadata file, not from the scan cache:
  // a hidden project is by definition not in the cache (TECH_SPEC §8.3).
  app.get('/api/projects/hidden', async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    try {
      const meta = await app.locals.projectService.metaService.readMeta();
      res.json({ paths: meta.hiddenPaths });
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Fetches one known repo (TECH_SPEC §8.3, ticket 01). The route only checks
  // the body shape and hands over to server/gitActions.js, which holds the
  // per-repo lock, the preconditions and the single-row cache swap; every
  // failure already carries its §8.2 code and status.
  app.post('/api/git/fetch', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'path must be a non-empty string.');
    }

    try {
      res.json(await app.locals.gitActions.fetchProject({ path: body.path.trim() }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Pulls one known repo with --ff-only (TECH_SPEC §6.1) and answers
  // { project, filesChanged } (TECH_SPEC §8.3, ticket 01).
  app.post('/api/git/pull', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'path must be a non-empty string.');
    }

    try {
      res.json(await app.locals.gitActions.pullProject({ path: body.path.trim() }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Fetches every known Git repo at once (TECH_SPEC §6.1, §8.3, ticket 03).
  // The body is `{}`, so only its shape is checked here; the service fans out
  // with the per-repo lock and answers one item per repo. A failed repo never
  // fails the request, so every response here is a 200 { results }.
  app.post('/api/git/fetch-all', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
    }

    try {
      res.json(await app.locals.gitActions.fetchAllProjects());
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Turns one known Local folder into a Git repo (TECH_SPEC §8.3, ticket 04).
  // The route only checks the body shape; server/gitActions.js refuses the
  // preconditions, runs `git init` under the shared per-repo lock, clears
  // `mode: "local"` and swaps the one row in the scan cache.
  app.post('/api/git/init', createApiBodyParser(), async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

    if (typeof body.path !== 'string' || body.path.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'path must be a non-empty string.');
    }

    try {
      res.json(await app.locals.gitActions.initProject({ path: body.path.trim() }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Changed files for one known repo (TECH_SPEC §8.3, ticket 02). A GET, so no
  // body parser: the only input is the query `path`, which the service refuses
  // with 400 when it is missing or empty so the rule stays in one place.
  app.get('/api/git/changes', async (req, res, next) => {
    if (!app.locals.configService) {
      return sendError(res, 500, 'CONFIG_INVALID', 'No config store is attached to this server.');
    }

    try {
      res.json(await app.locals.gitChanges.getChanges({ path: req.query.path }));
    } catch (error) {
      replyWithServiceError(res, error, next);
    }
  });

  // Must stay after every /api route: unknown API calls get JSON, not the SPA.
  app.use('/api', apiNotFound);
  app.use('/api', apiErrorHandler);

  mountStatic(app, { distDir, hasIndex: existsSync(path.join(distDir, 'index.html')) });

  return app;
}

export function startServer({ port, exitOnIdle = false, idleGraceMs = undefined, ...appOptions } = {}) {
  return new Promise((resolve, reject) => {
    // HOST is not a parameter: a caller must never be able to bind off-loopback.
    const app = createApp({ ...appOptions, idleGraceMs });
    const server = app.listen(port, HOST, () => resolve(server));
    server.once('error', reject);

    if (exitOnIdle) {
      // A plain npm start never gets here; only the launcher passes the flag.
      // Ending the presence streams first lets the listener close at once.
      app.locals.presence.setIdleHandler(() => {
        app.locals.presence.dispose();
        server.close(() => process.exit(0));
      });
    }
  });
}

async function main() {
  // Before any git process starts: no scan may ever stop on a credential prompt
  // (TECH_SPEC §6.1).
  configureGitEnvironment();

  const args = parseArgs(process.argv.slice(2));
  const { config, dataDir, store } = await bootstrap({ sandbox: args.sandbox });
  const port = resolvePort({ sandbox: args.sandbox, config });
  const server = await startServer({
    port,
    sandbox: args.sandbox,
    store,
    exitOnIdle: args.exitOnIdle && !args.sandbox,
  });
  const address = server.address();

  // listen() can report "listening" after a failed bind; TECH_SPEC §9 wants a
  // clear message and a non-zero exit when the port belongs to another program.
  if (!address) {
    console.error(`Cannot listen on http://${HOST}:${port}. The port is already in use by another program.`);
    process.exit(1);
  }

  console.log(`local-project-hub listening on http://${HOST}:${address.port} (data: ${dataDir})`);
}

// Guarded so tests can import the module without starting a listener.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
