// GET /api/git/changes (TECH_SPEC §8.3, ticket 02). Two layers live here: the
// pure parsers for `git status --porcelain=v1 -z` and `git diff --numstat -z`
// so every output shape git can print is pinned without spawning git, and the
// read that runs those two read-only commands against one repository.
//
// Nothing in this module stages, commits or cleans: the only git commands it
// starts are status and diff, which never touch a file.
import { simpleGit } from 'simple-git';

import { GIT_TIMEOUT_MS, GitActionError } from './gitService.js';

// simple-git strips guarded GIT_* variables from the ambient environment unless
// they are allow-listed (see server/gitService.js). The read client uses the
// same pair and never .env(), so git can never stop on a credential prompt.
const PROMPT_ENV_ALLOWLIST = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE'];

// The oil patch options git expects on stdout even when the caller is not a tty.
const STATUS_ARGS = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
const NUMSTAT_ARGS = ['diff', '--numstat', '-z', '-M', 'HEAD'];

// Code points for the two porcelain columns, as one-character strings.
const UNTRACKED = ['?', '?'];
const IGNORED = ['!', '!'];

// git reports an unmerged path with both columns as A, D or U; of the nine
// pairs that gives, the seven below are the conflict states git documents (AD
// and DA never occur).
const UNMERGED_PAIRS = new Set([
  'UU',
  'AA',
  'DD',
  'AU',
  'UA',
  'DU',
  'UD',
]);

// TECH_SPEC §8.3: `code` is one of M, A, D, R, U or ??, read from the index and
// working-tree columns together. `!!` (ignored, only present with --ignored)
// is dropped because it is not a change the user made.
export function classifyStatusEntry(index, worktree) {
  const x = typeof index === 'string' ? index[0] ?? ' ' : ' ';
  const y = typeof worktree === 'string' ? worktree[0] ?? ' ' : ' ';

  if (x === IGNORED[0] && y === IGNORED[1]) return null;
  if (x === UNTRACKED[0] && y === UNTRACKED[1]) return '??';

  const pair = `${x}${y}`;
  if (UNMERGED_PAIRS.has(pair)) return 'U';

  // A rename is reported on the index side; a copy is treated the same way
  // (the destination path is the one that matters to the list).
  if (x === 'R' || x === 'C') return 'R';

  // A file with both staged and unstaged changes (A M, M M, ...) is one M row,
  // because the numbers come from `diff --numstat HEAD`, which merges both.
  if (x === 'M' || y === 'M') return 'M';
  if (x === 'A' || y === 'A') return 'A';
  if (x === 'D' || y === 'D') return 'D';

  // An entry git printed without a column we know about is still a change, and
  // M is the only code that claims nothing more specific.
  return 'M';
}

// `git status --porcelain=v1 -z --untracked-files=all` prints one record per
// path, NUL-terminated, in the form `XY path\0`. A rename/copy record is
// followed by the origin path as its own NUL-terminated field, which is skipped
// because the API reports the destination. Paths are kept verbatim.
export function parseStatusEntries(output) {
  if (typeof output !== 'string' || output === '') return [];

  const fields = output.split('\0');
  const entries = [];

  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (field === '') continue;

    const code = classifyStatusEntry(field[0], field[1]);
    // Field layout is always `XY path`; anything shorter is a fragment and
    // cannot name a file.
    const filePath = field.slice(3);
    if (filePath === '') continue;

    // The origin path of an R/C record is the next NUL field.
    if (field[0] === 'R' || field[0] === 'C') i += 1;

    if (code === null) continue;
    entries.push({ path: filePath, code });
  }

  return entries;
}

// `git diff --numstat -z -M HEAD` prints `add\tdel\tpath\0` per file. When a
// rename is detected the path field is empty and the record is followed by the
// old and the new path as separate NUL fields: `add\tdel\t\0old\0new\0`. Binary
// files print `-\t-`, kept as null. A missing output has no stats.
export function parseNumstat(output) {
  const stats = new Map();
  if (typeof output !== 'string' || output === '') return stats;

  const fields = output.split('\0');

  const number = (text) => (text === '-' ? null : Number.parseInt(text, 10));

  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (field === '') continue;

    const parts = field.split('\t');
    if (parts.length < 3) continue;

    const additions = number(parts[0]);
    const deletions = number(parts[1]);
    const inlinePath = parts.slice(2).join('\t');

    let filePath = inlinePath;
    if (inlinePath === '') {
      // Rename record: the next two NUL fields are the origin and destination.
      const destination = fields[i + 2];
      i += 2;
      if (!destination) continue;
      filePath = destination;
    }

    stats.set(filePath, { additions, deletions });
  }

  return stats;
}

// Combines the status entries with the numstat numbers into the response body
// of TECH_SPEC §8.3. Untracked files have no numstat record and a repo without
// commits has no HEAD to diff, so both keep null numbers; a tracked file git
// left out of the numstat output also stays null instead of a false 0/0.
export function buildChangedFiles({ statusOutput, numstatOutput, hasCommits } = {}) {
  const entries = parseStatusEntries(statusOutput);
  const stats = hasCommits ? parseNumstat(numstatOutput) : new Map();

  const files = entries.map((entry) => {
    const numbers = stats.get(entry.path) ?? null;

    return {
      path: entry.path,
      code: entry.code,
      additions: numbers ? numbers.additions : null,
      deletions: numbers ? numbers.deletions : null,
    };
  });

  return { files };
}

// A fresh client per read so two reads never share one task queue (see
// clientFor in server/gitService.js). Read timeout is the 15 second budget of
// TECH_SPEC §6.1, and the prompt guards are allow-listed rather than .env().
function readClientFor(repoPath, timeoutMs) {
  return simpleGit({
    baseDir: repoPath,
    timeout: { block: timeoutMs },
    allowEnvironment: PROMPT_ENV_ALLOWLIST,
  });
}

function readErrorFrom(error) {
  if (error instanceof GitActionError) return error;

  const plugin = error?.plugin;
  if (plugin === 'timeout') {
    return new GitActionError(
      'GIT_FAILED',
      `Git did not answer within ${Math.round(GIT_TIMEOUT_MS / 1000)} seconds while reading this repository.`,
      { cause: error },
    );
  }

  const raw = String(error?.message ?? '').replace(/\r\n/g, '\n');
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const fatal = lines.find((line) => /^fatal:/i.test(line));
  const detail = (fatal ?? lines.find((line) => !/^hint:/i.test(line)) ?? lines[0] ?? '')
    .replace(/^(fatal|error):\s*/i, '')
    .trim();

  return new GitActionError('GIT_FAILED', detail || 'Git could not read this repository.', { cause: error });
}

// Reads the changed files of one repository. `hasCommits` tells it whether
// `git diff --numstat HEAD` is even possible: on an unborn branch HEAD does
// not exist and the diff would fail, so only untracked files are reported.
export async function readGitChanges(repoPath, { hasCommits = true, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const git = readClientFor(repoPath, timeoutMs);

  let statusOutput;
  try {
    statusOutput = await git.raw(STATUS_ARGS);
  } catch (error) {
    throw readErrorFrom(error);
  }

  let numstatOutput = '';
  if (hasCommits) {
    try {
      numstatOutput = await git.raw(NUMSTAT_ARGS);
    } catch (error) {
      throw readErrorFrom(error);
    }
  }

  return buildChangedFiles({ statusOutput, numstatOutput, hasCommits });
}

// GET /api/git/changes?path= (TECH_SPEC §8.3, ticket 02). Rejects everything
// git should not be asked about: an empty path is 400, a project the server has
// not scanned is 404, a Local folder has no git block, and a repo whose facts
// failed to read is 502 — all before any process starts.
export function createGitChangesService({ projectService, runChanges = readGitChanges } = {}) {
  if (!projectService) throw new Error('createGitChangesService requires projectService');

  async function getChanges({ path: rawPath } = {}) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
      throw new GitActionError('VALIDATION_ERROR', 'path must be a non-empty string.');
    }

    const known = await projectService.getProject(rawPath.trim());

    if (!known) {
      throw new GitActionError('PROJECT_NOT_FOUND', 'Unknown project. Rescan and try again.');
    }

    if (known.type !== 'git') {
      throw new GitActionError('VALIDATION_ERROR', 'Only Git repositories have a changed files list.');
    }

    if (known.error) {
      throw new GitActionError('GIT_FAILED', known.error.message || 'Git could not read this repository.', {
        cause: known.error,
      });
    }

    try {
      return await runChanges(known.path, { hasCommits: Boolean(known.git?.hasCommits) });
    } catch (error) {
      if (error instanceof GitActionError) throw error;
      throw new GitActionError('GIT_FAILED', error?.message || 'Git could not read this repository.', {
        cause: error,
      });
    }
  }

  return { getChanges };
}
