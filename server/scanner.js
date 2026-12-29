import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

import { GIT_TIMEOUT_MS, readGitFacts } from './gitService.js';
import { createMetaService, DEFAULT_LOCAL_STATUS, DEFAULT_META } from './metaService.js';
import { normalizePath, pathKey } from './paths.js';
import { detectStack, measureLocalFolder } from './stack.js';

// TECH_SPEC §5 performance: at most 6 repos are read from git at a time. Each
// read spawns a few git processes, so the cap keeps a wide root from forking
// dozens of them and starving the rest of the machine.
export const GIT_READ_CONCURRENCY = 6;

// Only folder names may be ignored; a path or an empty string would silently
// never match and the folder would keep being scanned.
function createIgnoreList(names) {
  // Lowercased up front: the list is compared against folder names that come
  // from the filesystem in whatever case they were created (TECH_SPEC §4.1).
  const ignored = new Set(
    (Array.isArray(names) ? names : [])
      .filter((name) => typeof name === 'string' && name.trim() !== '')
      .map((name) => name.toLowerCase()),
  );

  return function isIgnored(name) {
    return ignored.has(name.toLowerCase());
  };
}

// lstat never follows a link, which is exactly what the skip rule needs: a
// junction in the tree must not be entered (TECH_SPEC §5). A missing entry, or
// one that disappears between readdir and lstat, is null rather than an error.
async function lstatOrNull(entryPath) {
  try {
    return await lstat(entryPath);
  } catch {
    return null;
  }
}

// A repo is a folder with a `.git` entry, folder or file. The entry is checked
// on its own so a folder inside another repo is not mistaken for one through
// `git rev-parse` (AGENTS.md).
async function hasDotGit(dir) {
  return (await lstatOrNull(path.join(dir, '.git'))) !== null;
}

// Breadth-first walk, so the depth limit is enforced by construction: folders
// at depth maxDepth are read but never queued for the next level.
async function findRepoPaths({ root, maxDepth, isIgnored }) {
  const found = [];
  let level = [normalizePath(root)];

  // Root is depth 0 and is checked before anything below it (TECH_SPEC §5).
  for (let depth = 0; depth <= maxDepth && level.length > 0; depth += 1) {
    const next = [];

    for (const dir of level) {
      if (await hasDotGit(dir)) {
        found.push(dir);
        continue; // A repo's own subfolders are its business, not the hub's.
      }

      for (const name of await readDirNames(dir)) {
        if (name.startsWith('.') || isIgnored(name)) continue;

        const entryPath = path.join(dir, name);
        const entry = await lstatOrNull(entryPath);

        // lstat, not stat: a link to a folder is a link, not a folder to walk.
        if (!entry?.isDirectory()) continue;

        next.push(entryPath);
      }
    }

    level = next;
  }

  return found;
}

// Local roots hold folders, not repos, and TECH_SPEC §5 stops at the direct
// children: anything below a child is that child's own business. The skip rules
// are the git scan's, so an ignored or dot folder is never a project.
async function findLocalCandidates({ root, isIgnored }) {
  const candidates = [];

  for (const name of await readDirNames(root)) {
    if (name.startsWith('.') || isIgnored(name)) continue;

    const entryPath = path.join(root, name);
    const entry = await lstatOrNull(entryPath);

    if (!entry?.isDirectory()) continue;

    candidates.push(entryPath);
  }

  return candidates;
}

async function readDirNames(dir) {
  try {
    return await readdir(dir);
  } catch {
    // Unreadable subfolders are skipped silently; the root itself is the only
    // path the user chose, so only it earns a warning (TECH_SPEC §5).
    return [];
  }
}

// Runs `task` over `items` with a fixed ceiling of parallel calls, keeping the
// result order. The queue is index-based so a slow repo never blocks the rest.
async function mapWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);

  return results;
}

function gitErrorFrom(error) {
  const message = String(error?.message ?? 'Git could not read this repository.');

  if (/timed? ?out/i.test(message)) {
    return { code: 'GIT_TIMEOUT', message: `Git did not answer within ${GIT_TIMEOUT_MS / 1000} seconds.` };
  }

  return { code: 'GIT_FAILED', message: message.split('\n')[0] };
}

function emptyGitBlock() {
  return {
    branch: null,
    detached: false,
    hasCommits: false,
    hasRemote: false,
    hasUpstream: false,
    changedCount: 0,
    ahead: 0,
    behind: 0,
    lastCommit: null,
  };
}

// The fields TECH_SPEC §4.4 lists with their defaults. Pinned, tags and note
// start at the §4.2 defaults and are replaced by metadata in `applyMeta`.
function projectBase({ dir, type, source }) {
  return {
    path: dir,
    name: path.basename(dir),
    type,
    source,
    stack: null,
    lastActivity: null,
    pinned: false,
    tags: [],
    note: '',
    git: type === 'git' ? emptyGitBlock() : null,
    local: null,
    error: null,
  };
}

// Metadata is display data, not a fact about the disk, so it is applied after
// the read and to both project types: a Git repo can be pinned and tagged the
// same way a Local folder can (TECH_SPEC §4.2). The values are already
// normalised by metaService, so this only copies what the user wrote.
function applyMeta(project, meta) {
  if (!meta) return project;

  project.pinned = meta.pinned === true;
  project.tags = Array.isArray(meta.tags) ? [...meta.tags] : [];
  project.note = typeof meta.note === 'string' ? meta.note : '';

  return project;
}

// Turns one repo folder into a Project object (TECH_SPEC §4.4).
async function readGitProject({ dir, source, meta, readGit = readGitFacts }) {
  const project = applyMeta(projectBase({ dir, type: 'git', source }), meta);

  try {
    project.git = await readGit(dir);
    project.lastActivity = project.git.lastCommit?.date ?? null;
  } catch (error) {
    project.error = gitErrorFrom(error);
  }

  return project;
}

// Turns one non-Git folder into a Local project (TECH_SPEC §4.4). Stack and
// activity are read from the folder root, so a marker inside a dependency never
// decides the project's type.
async function readLocalProject({ dir, source, meta, isIgnored }) {
  const project = applyMeta(projectBase({ dir, type: 'local', source }), meta);
  const measured = await measureLocalFolder({ dir, isIgnored });

  project.stack = await detectStack(dir);
  project.lastActivity = measured.lastActivity;
  project.local = {
    // Metadata may name the status; `In Progress` is the §4.2 default.
    status: meta?.localStatus ?? DEFAULT_LOCAL_STATUS,
    fileCount: measured.fileCount,
    fileCountCapped: measured.fileCountCapped,
  };

  return project;
}

function warningFor(root, error) {
  if (error?.code === 'ENOENT') {
    return { path: root, message: 'Folder not found. Check it in Settings.' };
  }

  if (error?.code === 'EACCES' || error?.code === 'EPERM') {
    return { path: root, message: 'Folder cannot be read. Check its permissions.' };
  }

  return { path: root, message: 'Folder cannot be read. Check the path in Settings.' };
}

// A missing or unreadable root is reported, never thrown: one broken drive must
// not hide every repo on the others (TECH_SPEC §5).
// lstat alone is not enough: it succeeds on a folder we cannot list, and the
// unreadable root would then vanish silently instead of earning a warning.
async function probeRoot(root) {
  try {
    const info = await lstat(root);

    if (!info.isDirectory()) {
      return { ok: false, warning: { path: root, message: 'Path is not a folder.' } };
    }

    await readdir(root);

    return { ok: true, root };
  } catch (error) {
    return { ok: false, warning: warningFor(root, error) };
  }
}

// The parents of every folder git reported as a repo. A local candidate that is
// one of these is a grouping folder, not a project (TECH_SPEC §5). Computed
// from the git results rather than by asking git, so a local root inside this
// repo is never mistaken for a repo's parent (AGENTS.md pitfall).
function repoParentKeys(repoPaths) {
  const parents = new Set();

  for (const repoPath of repoPaths) {
    const parent = path.dirname(normalizePath(repoPath));
    if (pathKey(parent) !== pathKey(repoPath)) parents.add(pathKey(parent));
  }

  return parents;
}

// Reads a project whose folder may not exist any more. A manual entry for a
// folder on an unmounted drive is normal, so it is skipped rather than
// reported: only a root the user chose for scanning earns a warning.
async function readProjectIfPresent({ dir, ...rest }) {
  const info = await lstatOrNull(dir);

  if (!info?.isDirectory()) return null;

  return rest.type === 'git' ? readGitProject({ dir, ...rest }) : readLocalProject({ dir, ...rest });
}

// Reads ONE project straight from disk, without walking any root. TECH_SPEC §5
// performance: an action on one project only needs that project's facts, so
// adding a manual folder or showing a hidden one again must not throw the whole
// scan cache away. The rules are the scan's: a `.git` entry makes it Git,
// `mode: "local"` moves it to Local, and a manual entry is `source: "manual"`;
// a folder that is gone answers null rather than a warning.
async function readProjectAt(
  dir,
  { meta = DEFAULT_META, ignoredFolders = [], source = 'scan', readGit = readGitFacts } = {},
) {
  const normalized = normalizePath(dir);
  const item = meta?.items?.[pathKey(normalized)] ?? null;
  const isGit = (await hasDotGit(normalized)) && item?.mode !== 'local';
  const isIgnored = createIgnoreList(ignoredFolders);

  return readProjectIfPresent({
    dir: normalized,
    type: isGit ? 'git' : 'local',
    source,
    meta: item,
    isIgnored,
    readGit,
  });
}

// DESIGN.md > Layout: pinned first, then newest activity. Git and Local projects
// share the one list, so the rule is applied once, after both halves are read.
// A project with no date (a failed read, a folder with no files) goes after the
// dated ones rather than jumping to the top; the name tiebreak keeps a rescan
// from reshuffling rows the filesystem happened to return in another order.
function compareProjects(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;

  const aTime = Date.parse(a.lastActivity ?? '');
  const bTime = Date.parse(b.lastActivity ?? '');
  const aHas = Number.isFinite(aTime);
  const bHas = Number.isFinite(bTime);

  if (aHas && bHas && aTime !== bTime) return bTime - aTime;
  if (aHas !== bHas) return aHas ? -1 : 1;

  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

// Scans gitRoots and localRoots together (TECH_SPEC §5). Git wins over Local
// unless metadata says `mode: "local"`; duplicates collapse by pathKey, and the
// path that ends up stored is the one the folder was first found under.
export async function scanProjects({
  gitRoots = [],
  localRoots = [],
  manualLocalProjects = [],
  maxDepth = 2,
  ignoredFolders = [],
  meta = DEFAULT_META,
  // Injectable so the concurrency ceiling can be observed without spawning git
  // processes in a test; production always uses the real reader.
  readProject = null,
  concurrency = GIT_READ_CONCURRENCY,
} = {}) {
  const readGit = readProject ?? readGitFacts;
  const warnings = [];
  const isIgnored = createIgnoreList(ignoredFolders);
  const items = meta?.items ?? {};
  const itemFor = (dir) => items[pathKey(dir)] ?? null;
  const hidden = new Set((meta?.hiddenPaths ?? []).map((dir) => pathKey(dir)));

  // One entry per path: git first, so a repo found by both roots is read once
  // and never gains a local twin.
  const gitCandidates = new Map();
  const localCandidates = new Map();

  for (const rawRoot of Array.isArray(gitRoots) ? gitRoots : []) {
    if (typeof rawRoot !== 'string' || rawRoot.trim() === '') continue;

    const root = normalizePath(rawRoot);
    const probe = await probeRoot(root);

    if (!probe.ok) {
      warnings.push(probe.warning);
      continue;
    }

    for (const repoPath of await findRepoPaths({ root, maxDepth, isIgnored })) {
      // Overlapping roots reach the same repo twice; the first spelling wins so
      // the stored path keeps the case the user typed (TECH_SPEC §5).
      const key = pathKey(repoPath);
      if (!gitCandidates.has(key)) gitCandidates.set(key, { dir: repoPath, source: 'scan' });
    }
  }

  const repoParents = repoParentKeys([...gitCandidates.values()].map((candidate) => candidate.dir));

  for (const rawRoot of Array.isArray(localRoots) ? localRoots : []) {
    if (typeof rawRoot !== 'string' || rawRoot.trim() === '') continue;

    const root = normalizePath(rawRoot);
    const probe = await probeRoot(root);

    if (!probe.ok) {
      warnings.push(probe.warning);
      continue;
    }

    for (const dir of await findLocalCandidates({ root, isIgnored })) {
      const key = pathKey(dir);

      // A repo is a Git project, and a grouping folder that holds one belongs
      // to that repo's tree, not to the Local list (TECH_SPEC §5).
      if (await hasDotGit(dir)) continue;
      if (repoParents.has(key)) continue;

      if (!localCandidates.has(key)) localCandidates.set(key, { dir, source: 'scan' });
    }
  }

  // Manual entries are read exactly like a scanned folder; a `.git` entry makes
  // one a Git project, which is what "a manual folder with .git shows as Git"
  // means in practice (TECH_SPEC §5).
  for (const rawDir of Array.isArray(manualLocalProjects) ? manualLocalProjects : []) {
    if (typeof rawDir !== 'string' || rawDir.trim() === '') continue;

    const dir = normalizePath(rawDir);
    const key = pathKey(dir);

    if (gitCandidates.has(key) || localCandidates.has(key)) continue;
    if (await hasDotGit(dir)) gitCandidates.set(key, { dir, source: 'manual' });
    else localCandidates.set(key, { dir, source: 'manual' });
  }

  // Git wins over Local, except for a folder the user marked `mode: "local"`.
  // The override moves it to the local side rather than keeping both, so the
  // table never shows the same folder twice.
  for (const [key, candidate] of gitCandidates) {
    if (itemFor(candidate.dir)?.mode === 'local') {
      gitCandidates.delete(key);
      if (!localCandidates.has(key)) localCandidates.set(key, candidate);
    }
  }

  const keep = (key) => !hidden.has(key);

  const gitProjects = await mapWithConcurrency(
    [...gitCandidates].filter(([key]) => keep(key)),
    concurrency,
    ([, candidate]) =>
      readProjectIfPresent({ ...candidate, meta: itemFor(candidate.dir), type: 'git', readGit }),
  );

  const localProjects = await mapWithConcurrency(
    [...localCandidates].filter(([key]) => keep(key)),
    concurrency,
    ([, candidate]) =>
      readProjectIfPresent({
        ...candidate,
        meta: itemFor(candidate.dir),
        type: 'local',
        isIgnored,
      }),
  );

  return {
    projects: [...gitProjects, ...localProjects].filter(Boolean).sort(compareProjects),
    warnings,
  };
}

// Same shape as the public scanner name used before ticket 02, so the route and
// the existing tests keep working while the local half is added.
export const scanGitProjects = (options = {}) =>
  scanProjects({ localRoots: [], manualLocalProjects: [], ...options });

const DEFAULT_MAX_DEPTH = 2;
const MIN_MAX_DEPTH = 1;
const MAX_MAX_DEPTH = 5;

// Config is validated when it is saved (Phase 2), so the scan tolerates a value
// that is missing or out of range instead of failing on it (TECH_SPEC §4.1).
function scanOptions(config, meta) {
  return {
    gitRoots: Array.isArray(config?.gitRoots) ? config.gitRoots : [],
    localRoots: Array.isArray(config?.localRoots) ? config.localRoots : [],
    manualLocalProjects: meta?.manualLocalProjects ?? [],
    maxDepth: depthLimit(config?.maxDepth),
    ignoredFolders: Array.isArray(config?.ignoredFolders) ? config.ignoredFolders : [],
    meta: meta ?? DEFAULT_META,
  };
}

// Holds the last scan in memory (TECH_SPEC §5 performance). The cache exists so
// switching tabs or reopening the page never walks the disk again; only a
// refresh, or a change to the roots, asks for a new scan.
export function createProjectService({ store, scan = scanProjects } = {}) {
  if (!store) throw new Error('createProjectService requires store');

  const metaService = createMetaService({ store });
  let cached = null;
  let inFlight = null;
  // Bumped by invalidate(). A scan that started before the bump must not write
  // its stale result into the cache, or the next read would serve the old roots
  // even though the config has already changed.
  let generation = 0;

  async function runScan(atGeneration) {
    // Read the config at scan time, not at startup: the roots are what the user
    // edits, and the cache is the only thing that has to be invalidated.
    const config = await store.readConfig();
    // Metadata is read per scan so a manual folder added later appears without
    // a restart.
    const meta = await metaService.readMeta();
    const result = await scan(scanOptions(config, meta));

    const snapshot = {
      projects: result.projects,
      warnings: result.warnings,
      scannedAt: new Date().toISOString(),
    };

    if (atGeneration === generation) cached = snapshot;

    return snapshot;
  }

  const service = {
    // Shared with any route that writes metadata, so the read-modify-write queue
    // in patchMeta is one chain rather than one per caller.
    metaService,

    // `refresh` is dropped on purpose while a scan runs: the answer to "scan
    // again" is already being computed, and a second walk would only queue up.
    getProjects({ refresh = false } = {}) {
      if (inFlight) return inFlight;

      if (cached && !refresh) return Promise.resolve(cached);

      inFlight = runScan(generation).finally(() => {
        inFlight = null;
      });

      return inFlight;
    },

    // Called after the roots, depth or ignore list change, and after any action
    // that makes one project's facts stale. The generation bump also stops a
    // scan already running from caching the result it computed for the old
    // roots.
    invalidate() {
      cached = null;
      generation += 1;
    },

    // TECH_SPEC §5 performance: an action on one project only replaces that row
    // in the cache, so the other projects keep their git facts and scannedAt
    // stays what it was. `null` removes the row (a hidden project), and `path`
    // is then required because the removed object has nothing to key on. With
    // no cache yet there is nothing to update: the next getProjects scans.
    updateProject(project, targetPath = project?.path) {
      if (!cached || typeof targetPath !== 'string') return;

      const key = pathKey(targetPath);
      const projects = cached.projects.filter((entry) => pathKey(entry.path) !== key);
      if (project) projects.push(project);

      cached = { ...cached, projects: projects.sort(compareProjects) };
    },

    // The cached copy of one project. A project the server has not scanned yet
    // is not known to it (TECH_SPEC §8.1), so the cache is filled first.
    async getProject(targetPath) {
      if (typeof targetPath !== 'string') return null;

      const { projects } = await service.getProjects();
      const key = pathKey(targetPath);
      return projects.find((entry) => pathKey(entry.path) === key) ?? null;
    },

    // Reads one project from disk without a scan and without touching the
    // cache (TECH_SPEC §5 performance): callers that change a single project
    // use the result with updateProject so the other rows keep their facts and
    // scannedAt. Reads config and metadata through the store so a caller does
    // not have to. Answers null when the folder is missing or unreadable.
    async readOne(targetPath) {
      if (typeof targetPath !== 'string' || targetPath.trim() === '') return null;

      const dir = normalizePath(targetPath.trim());
      const [config, meta] = await Promise.all([store.readConfig(), metaService.readMeta()]);
      const key = pathKey(dir);
      const manual = meta.manualLocalProjects.some((entry) => pathKey(entry) === key);

      return readProjectAt(dir, {
        meta,
        ignoredFolders: Array.isArray(config?.ignoredFolders) ? config.ignoredFolders : [],
        source: manual ? 'manual' : 'scan',
      });
    },

    // Whether the git scan would find `targetPath` as a repo: it must sit at or
    // below one of `gitRoots` within `maxDepth` levels (TECH_SPEC §5). Convert
    // to Git Repo uses this to decide whether the folder needs a manual entry
    // to survive the next scan, since `localRoots` skips repos.
    async gitRootCovers(targetPath) {
      if (typeof targetPath !== 'string' || targetPath.trim() === '') return false;

      const config = await store.readConfig();
      const maxDepth = depthLimit(config?.maxDepth);
      const target = pathKey(targetPath.trim());

      for (const rawRoot of Array.isArray(config?.gitRoots) ? config.gitRoots : []) {
        if (typeof rawRoot !== 'string' || rawRoot.trim() === '') continue;

        if (depthUnderRoot(rawRoot, target, maxDepth) !== null) return true;
      }

      return false;
    },
  };

  return service;
}

// Same clamp as scanOptions, so the two never disagree about how deep the walk
// goes when the file holds a missing or out-of-range value (TECH_SPEC §4.1).
function depthLimit(depth) {
  return Number.isInteger(depth)
    ? Math.min(MAX_MAX_DEPTH, Math.max(MIN_MAX_DEPTH, depth))
    : DEFAULT_MAX_DEPTH;
}

// The number of path segments between `root` and `target`, or null when target
// is outside root or deeper than `maxDepth`. The root itself is depth 0. Both
// sides are compared through pathKey because Windows paths ignore case
// (AGENTS.md); trailing separators on a drive root must not double up.
function depthUnderRoot(rawRoot, targetKey, maxDepth) {
  let rootKey;
  try {
    rootKey = pathKey(rawRoot.trim());
  } catch {
    return null;
  }

  if (rootKey === targetKey) return 0;

  const prefix = rootKey.endsWith(path.sep) ? rootKey : `${rootKey}${path.sep}`;
  if (!targetKey.startsWith(prefix)) return null;

  const depth = targetKey.slice(prefix.length).split(path.sep).filter((part) => part !== '').length;
  return depth <= maxDepth ? depth : null;
}
