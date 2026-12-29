import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { GIT_WRITE_TIMEOUT_MS, fetchRepo, initRepo, pullRepo, GitActionError } from './gitService.js';
import { normalizePath, pathKey } from './paths.js';

// POST /api/git/fetch and POST /api/git/pull in one place (TECH_SPEC §8.3,
// ticket 01). The route only validates the body shape and hands over, so the
// per-repo lock, the preconditions that never reach git, and the single-row
// cache swap live here where they can be tested without Express (AGENTS.md).
//
// Every failure keeps the { code, httpStatus } pair from TECH_SPEC §8.2 so the
// route answers with replyWithServiceError and never repeats the status table.

const NO_REMOTE_MESSAGE = 'This repository has no remote configured. Add one with Git first.';

// TECH_SPEC §6.1: `fetch-all` runs at most four fetches at once. The cap lives
// here rather than in the route so the service is the one place that decides
// how wide a fetch-all fans out (AGENTS.md).
export const FETCH_ALL_CONCURRENCY = 4;

// Runs `task` over `items` with a fixed ceiling of parallel calls and keeps the
// result order. Same shape as the scanner's walker: index-based so a slow repo
// never blocks the queue behind it.
async function mapWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(items[index]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);

  return results;
}

function busyError() {
  return new GitActionError('GIT_BUSY', 'This repository is already running another Git operation. Try again in a moment.');
}

function noRemote() {
  return new GitActionError('VALIDATION_ERROR', NO_REMOTE_MESSAGE);
}

function alreadyGit() {
  return new GitActionError(
    'ALREADY_GIT',
    'This folder already has a Git repository. Rescan and try again.',
  );
}

// The client's path must be a non-empty absolute folder path before anything is
// looked up (TECH_SPEC §8.2: 400 VALIDATION_ERROR). Same rule as
// server/metaService.js's validatePath, so the two never disagree.
function absolutePath(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GitActionError('VALIDATION_ERROR', 'path must be a non-empty string.');
  }

  const trimmed = value.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new GitActionError('VALIDATION_ERROR', 'path must be an absolute folder path.');
  }

  return normalizePath(trimmed);
}

// A repo is a folder with a `.git` entry, folder or file. Checked with lstat so
// a link counts and a missing folder is simply false, never an error.
async function hasDotGit(dir) {
  try {
    await lstat(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(dir) {
  try {
    return (await lstat(dir)).isDirectory();
  } catch {
    return false;
  }
}

// Reads the one cached project and refuses the actions that git itself would
// only answer unhelpfully for: a Local folder has no git block at all, a repo
// whose read failed has no facts to trust, and a repo without a remote is a
// silent no-op for `git fetch` (ticket 01 note), so it is refused up front.
async function requireGitProject(projectService, rawPath) {
  const known = await projectService.getProject(rawPath);

  if (!known) {
    throw new GitActionError('PROJECT_NOT_FOUND', 'Unknown project. Rescan and try again.');
  }

  if (known.type !== 'git') {
    throw new GitActionError('VALIDATION_ERROR', 'Only Git repositories can be fetched or pulled.');
  }

  if (known.error) {
    throw new GitActionError('GIT_FAILED', known.error.message || 'Git could not read this repository.', {
      cause: known.error,
    });
  }

  if (!known.git?.hasRemote) {
    throw noRemote();
  }

  return known;
}

function pullPrecondition(known) {
  if (known.git.detached) {
    throw new GitActionError(
      'VALIDATION_ERROR',
      'HEAD is detached. Check out a branch before pulling.',
    );
  }

  if (!known.git.hasUpstream) {
    const name = known.git.branch ? `Branch "${known.git.branch}"` : 'This branch';
    throw new GitActionError('VALIDATION_ERROR', `${name} has no upstream branch to pull from.`);
  }

  // The cached ahead/behind counts are only as fresh as the last fetch, so a
  // repo the user already merged and pushed outside this app would still look
  // diverged. `git pull --ff-only` decides from the real remote state and its
  // "Not possible to fast-forward" is mapped to NOT_FAST_FORWARD by
  // server/gitService.js, so there is no pre-check here.
}

// One write operation per repo at a time (TECH_SPEC §6.1). The lock is keyed
// by pathKey, so another letter case or separator spelling of the same folder
// is refused too, and it is released in a finally so a failure never wedges the
// repo. A second request is answered GIT_BUSY without invoking git at all.
export function createGitActionsService({
  projectService,
  timeoutMs = GIT_WRITE_TIMEOUT_MS,
  runFetch = fetchRepo,
  runPull = pullRepo,
  runInit = initRepo,
} = {}) {
  if (!projectService) throw new Error('createGitActionsService requires projectService');

  const busy = new Set();

  async function withRepoLock(repoPath, task) {
    const key = pathKey(repoPath);

    if (busy.has(key)) {
      throw busyError();
    }

    busy.add(key);

    try {
      return await task();
    } finally {
      busy.delete(key);
    }
  }

  // The cache row is rebuilt from the one repo, never a full scan (TECH_SPEC §5
  // performance): readOne reads just this project from disk and updateProject
  // swaps that row, so the other rows and scannedAt stay as they were.
  async function refreshRow(repoPath) {
    const project = await projectService.readOne(repoPath);
    if (project) projectService.updateProject(project);
    return project;
  }

  async function fetchProject({ path: rawPath } = {}) {
    const known = await requireGitProject(projectService, rawPath);

    return withRepoLock(known.path, async () => {
      await runFetch(known.path, { timeoutMs });
      const project = await refreshRow(known.path);
      return { project };
    });
  }

  async function pullProject({ path: rawPath } = {}) {
    const known = await requireGitProject(projectService, rawPath);
    pullPrecondition(known);

    return withRepoLock(known.path, async () => {
      const { filesChanged } = await runPull(known.path, { timeoutMs });
      const project = await refreshRow(known.path);
      return { project, filesChanged };
    });
  }

  // POST /api/git/init (TECH_SPEC §8.3, ticket 04): turns a Local folder into a
  // Git repo. Every refusal happens before git is started, and the cache swap
  // is the single row readOne -> updateProject, never a rescan.
  async function initProject({ path: rawPath } = {}) {
    const requested = absolutePath(rawPath);
    const known = await projectService.getProject(requested);

    if (!known) {
      throw new GitActionError('PROJECT_NOT_FOUND', 'Unknown project. Rescan and try again.');
    }

    // A Git project already has a repo, and so does a Local row whose folder
    // holds a `.git` entry (which is how `mode: "local"` keeps a repo shown as
    // Local, TECH_SPEC §4.2). Both are refused before git is asked anything.
    if (known.type === 'git') {
      throw alreadyGit();
    }

    const dir = normalizePath(known.path);

    // The lock is taken before the disk checks, so a second request for a repo
    // that is busy with another Git operation is always answered GIT_BUSY and
    // never runs (TECH_SPEC §6.1), and two concurrent converts cannot both pass
    // the `.git` check and call `git init` on the same folder.
    return withRepoLock(dir, async () => {
      // The folder must still be there: `git init` on a missing path would
      // create it, which is the wrong thing to do for a project on an unplugged
      // drive (ticket 04 notes).
      if (!(await isDirectory(dir))) {
        throw new GitActionError(
          'PATH_NOT_FOUND',
          `The folder for this project no longer exists: ${dir}. Put it back or remove the project from the list.`,
        );
      }

      // The `.git` entry is checked on its own rather than through git, because
      // a folder inside another repo would answer yes to `git rev-parse`
      // (AGENTS.md pitfall) and a `.git` file (worktree, submodule) counts as a
      // repo too. A Local row may still hold a repo through `mode: "local"`.
      if (await hasDotGit(dir)) {
        throw alreadyGit();
      }

      await runInit(dir, { timeoutMs });

      // Clearing `mode: "local"` before the row is re-read is what lets the
      // scanner classify the folder as Git; every other metadata field is kept
      // and the item itself stays (ticket 04 notes).
      await clearModeLocal(dir);

      // `localRoots` skips repos (TECH_SPEC §5), so a folder that only sat
      // under a localRoot would vanish from the next scan now that it has
      // `.git`. Under a gitRoot the scan finds it on its own; outside every
      // gitRoot the folder needs a manual entry to stay listed, and the entry
      // must be written before readOne so the row is sourced `manual`.
      await ensureManualProject(dir);

      const project = await refreshRow(dir);
      if (!project) {
        throw new GitActionError('PATH_NOT_FOUND', `The folder for this project no longer exists: ${dir}.`);
      }

      return { project };
    });
  }

  // POST /api/git/fetch-all (TECH_SPEC §6.1, §8.3, ticket 03). One failing repo
  // never fails the request: every known Git project becomes one item, in the
  // order the scan listed them, and a repo that is busy or cannot be fetched
  // keeps its old facts in the cache. Only successful rows are re-read and
  // swapped, so the other rows and scannedAt stay as they were.
  async function fetchAllProjects({ concurrency = FETCH_ALL_CONCURRENCY } = {}) {
    const { projects } = await projectService.getProjects();
    const gitProjects = projects.filter((project) => project.type === 'git');

    const results = await mapWithConcurrency(gitProjects, concurrency, async (project) => {
      try {
        const known = await requireGitProject(projectService, project.path);

        return await withRepoLock(known.path, async () => {
          await runFetch(known.path, { timeoutMs });
          await refreshRow(known.path);
          return { path: known.path, ok: true };
        });
      } catch (error) {
        return { path: project.path, ok: false, error: itemError(error) };
      }
    });

    return { results };
  }

  // The one metadata write this action makes (TECH_SPEC §4.2). It lives on the
  // project service's metaService so it shares patchMeta's write chain; a test
  // fake can leave it out, in which case there is nothing to clear.
  async function clearModeLocal(dir) {
    const metaService = projectService.metaService;
    if (typeof metaService?.clearModeLocal !== 'function') return;
    await metaService.clearModeLocal({ path: dir });
  }

  // Keeps a converted folder findable by the next scan when no gitRoot covers
  // it (TECH_SPEC §5). The write goes through metaService.addManualProject so
  // it shares patchMeta's read-modify-write queue; a folder already on the
  // list or one a gitRoot will find is left alone, and a test fake without
  // metaService has nothing to write.
  async function ensureManualProject(dir) {
    const metaService = projectService.metaService;
    if (typeof metaService?.addManualProject !== 'function') return;

    if (typeof projectService.gitRootCovers === 'function' && (await projectService.gitRootCovers(dir))) {
      return;
    }

    const meta = typeof metaService.readMeta === 'function' ? await metaService.readMeta() : null;
    const key = pathKey(dir);
    const listed = Array.isArray(meta?.manualLocalProjects)
      && meta.manualLocalProjects.some((entry) => pathKey(entry) === key);
    if (listed) return;

    await metaService.addManualProject({ path: dir });
  }

  return { fetchProject, pullProject, fetchAllProjects, initProject };
}

// An item failure carries the §8.2 code and message only; anything unexpected
// is reported as GIT_FAILED so one repo's crash cannot become a 500 for the
// whole batch.
function itemError(error) {
  if (error instanceof GitActionError) return { code: error.code, message: error.message };

  return {
    code: 'GIT_FAILED',
    message: typeof error?.message === 'string' && error.message !== '' ? error.message : 'Git could not complete this action.',
  };
}
