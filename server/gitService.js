import { simpleGit } from 'simple-git';

// TECH_SPEC §6.1: reads give up after 15 seconds without output.
export const GIT_TIMEOUT_MS = 15000;

// TECH_SPEC §6.1: fetch and pull get their own, longer no-output budget.
export const GIT_WRITE_TIMEOUT_MS = 60000;

// `git diff` against the empty tree is how a pull that creates the first
// commit of an unborn branch counts its files without touching the worktree.
const EMPTY_TREE_HASH = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// simple-git strips guarded GIT_* variables from the ambient environment unless
// they are allow-listed, so without this the prompt-disabling pair set by
// configureGitEnvironment never reaches the git process and a 401 remote would
// sit on a credential prompt until the timeout fires. Never .env() (AGENTS.md).
const PROMPT_ENV_ALLOWLIST = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE'];

// TECH_SPEC §8.2: every failure a git action can report already carries the
// HTTP status and API code, so routes never repeat this table.
const ACTION_STATUS = {
  PROJECT_NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  GIT_BUSY: 409,
  NOT_FAST_FORWARD: 409,
  ALREADY_GIT: 409,
  PATH_NOT_FOUND: 404,
  GIT_FAILED: 502,
  GIT_AUTH_FAILED: 502,
  GIT_TIMEOUT: 504,
};

export class GitActionError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'GitActionError';
    this.code = code;
    this.httpStatus = ACTION_STATUS[code] ?? 500;
  }
}

// Git reports a failed credential exchange in several ways: prompts disabled,
// no terminal for the prompt script, a rejected password, or a refused SSH key.
const AUTH_FAILURE_PATTERN =
  /terminal prompts disabled|could not read (username|password)|authentication failed|authentication required|invalid username or password|access denied|permission denied \(publickey\)|host key verification failed/i;

const NOT_FAST_FORWARD_PATTERN =
  /not possible to fast-forward|diverging branches can't be fast-forwarded|diverging branches cannot be fast-forwarded/i;

const TIMEOUT_PATTERN = /block timeout reached|timed? ?out/i;

// Git must never stop to ask for a password on a machine nobody is watching.
// The values live on process.env because simple-git's .env() is rejected when
// the caller's environment carries entries like GIT_PAGER (AGENTS.md).
export function configureGitEnvironment(env = process.env) {
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
}

// Done on import as well as at server start: this module is the only one that
// runs git, so anything that can reach it is already protected from a prompt.
configureGitEnvironment();

function clientFor(repoPath) {
  // A fresh client per call: simple-git keeps a task queue per instance, and a
  // shared instance would serialise every repo behind one slow read.
  return simpleGit({
    baseDir: repoPath,
    timeout: { block: GIT_TIMEOUT_MS },
    // Keeps the prompt-disabling variables from configureGitEnvironment on the
    // child's environment (simple-git strips guarded GIT_* keys otherwise).
    allowEnvironment: PROMPT_ENV_ALLOWLIST,
  });
}

// A fresh client per write: its own no-output budget (TECH_SPEC §6.1) and the
// same prompt guards, plus a per-call timeout override for tests.
function writeClientFor(repoPath, timeoutMs) {
  return simpleGit({
    baseDir: repoPath,
    timeout: { block: timeoutMs },
    allowEnvironment: PROMPT_ENV_ALLOWLIST,
  });
}

// Whole lines of git output: the failure message is the most specific line git
// printed, with fatal: preferred over error: because the hint: lines only
// explain.
function gitFailureText(error) {
  const raw = String(error?.message ?? '').replace(/\r\n/g, '\n');
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

  const fatal = lines.find((line) => /^fatal:/i.test(line));
  const specific = lines.find((line) => /^error:/i.test(line));
  const chosen = fatal ?? specific ?? lines.find((line) => !/^hint:/i.test(line)) ?? lines[0] ?? '';

  return chosen.replace(/^(fatal|error):\s*/i, '').trim();
}

// One mapping for every git action failure (TECH_SPEC §8.2, ticket 01): the
// timeout and auth cases get their own codes, a fast-forward refusal its own,
// and anything else keeps git's own sentence so the user can act on it.
function actionErrorFrom(error, { timeoutMs = GIT_WRITE_TIMEOUT_MS, branch = null } = {}) {
  if (error instanceof GitActionError) return error;

  const raw = String(error?.message ?? '');

  if (error?.plugin === 'timeout' || TIMEOUT_PATTERN.test(raw)) {
    return new GitActionError(
      'GIT_TIMEOUT',
      `Git did not answer within ${Math.round(timeoutMs / 1000)} seconds. Check the remote and your connection.`,
      { cause: error },
    );
  }

  if (AUTH_FAILURE_PATTERN.test(raw)) {
    return new GitActionError(
      'GIT_AUTH_FAILED',
      'Git could not authenticate with the remote. Store your credentials with Git and try again.',
      { cause: error },
    );
  }

  if (NOT_FAST_FORWARD_PATTERN.test(raw)) {
    return new GitActionError(
      'NOT_FAST_FORWARD',
      `${branch ? `Branch "${branch}"` : 'This branch'} has diverged from its upstream and needs a merge or rebase outside this app.`,
      { cause: error },
    );
  }

  return new GitActionError('GIT_FAILED', gitFailureText(error) || 'Git could not complete this action.', { cause: error });
}

// `git fetch` with the fetch's own timeout. A repo with no remote is refused
// before this is called: plain `git fetch` exits 0 doing nothing, which would
// look like success (ticket 01 note).
export async function fetchRepo(repoPath, { timeoutMs = GIT_WRITE_TIMEOUT_MS } = {}) {
  const git = writeClientFor(repoPath, timeoutMs);

  try {
    // Bare `git fetch` uses the branch's remote or `origin`, so it works for
    // any remote name; the no-remote case was refused by the caller already.
    await git.raw(['fetch']);
  } catch (error) {
    throw actionErrorFrom(error, { timeoutMs });
  }
}

// Fast-forward only (TECH_SPEC §6.1): `git pull --ff-only` never creates a
// merge commit. filesChanged is the number of files between the old and new
// HEAD, read with `git diff --name-only -z`, so the worktree is never touched.
export async function pullRepo(repoPath, { timeoutMs = GIT_WRITE_TIMEOUT_MS } = {}) {
  const git = writeClientFor(repoPath, timeoutMs);

  let before = null;
  try {
    before = (await git.revparse(['HEAD'])).trim();
  } catch {
    // Unborn branch: there is no old HEAD to diff against.
    before = null;
  }

  // Only used to name the branch in a NOT_FAST_FORWARD message; empty on a
  // detached HEAD, in which case the message says "This branch".
  const branch = await git
    .raw(['branch', '--show-current'])
    .then((name) => name.trim() || null)
    .catch(() => null);

  try {
    await git.raw(['pull', '--ff-only']);
  } catch (error) {
    throw actionErrorFrom(error, { timeoutMs, branch });
  }

  let after = null;
  try {
    after = (await git.revparse(['HEAD'])).trim();
  } catch {
    after = null;
  }

  if (!after || before === after) return { filesChanged: 0 };

  // A fast-forward only ever moves HEAD forward, so the old -> new range is
  // the exact set of files the pull brought in. An unborn branch has no old
  // HEAD; the empty tree hash lets git diff the whole first commit.
  const range = before ? [before, after] : [EMPTY_TREE_HASH, after];
  const names = await git.raw(['diff', '--name-only', '-z', ...range]);
  const filesChanged = names.split('\0').filter((name) => name !== '').length;

  return { filesChanged };
}

// `git init` only makes a repository (TECH_SPEC §8.3): no commit, no
// `.gitignore`, and no `-b`, so the initial branch name comes from the user's
// own init.defaultBranch rather than from this app (ticket 04 notes).
// The caller refuses a missing folder first (404 PATH_NOT_FOUND); a client or
// git failure here still surfaces as a typed GIT_FAILED, never a raw Error.
export async function initRepo(repoPath, { timeoutMs = GIT_WRITE_TIMEOUT_MS } = {}) {
  try {
    const git = writeClientFor(repoPath, timeoutMs);
    await git.raw(['init']);
  } catch (error) {
    throw actionErrorFrom(error, { timeoutMs });
  }
}

// `git status` is the single source for branch, upstream and working-tree
// counts, so one subprocess answers everything but the last commit.
async function readStatus(git) {
  return git.status();
}

// rev-parse --verify --quiet exits non-zero with empty output on an unborn
// branch, which is the only cheap way to ask "does HEAD point at a commit?"
// without git.log() throwing (AGENTS.md).
async function headHasCommit(git) {
  try {
    const hash = await git.revparse(['--verify', '--quiet', 'HEAD']);
    return hash.trim() !== '';
  } catch {
    return false;
  }
}

async function readLatestCommit(git) {
  // Only called when HEAD exists: git.log() throws on a repo with no commits.
  const log = await git.log({ maxCount: 1 });
  const latest = log.latest;

  if (!latest) return null;

  return {
    hash: latest.hash,
    author: latest.author_name ?? '',
    message: latest.message ?? '',
    date: latest.date ?? null,
  };
}

// Returns the `git` block of the Project object (TECH_SPEC §4.4) for one repo.
// A failure is not thrown: the caller needs the repo to stay in the table with
// an Error badge instead of vanishing from the scan.
export async function readGitFacts(repoPath) {
  const git = clientFor(repoPath);

  const status = await readStatus(git);
  const hasCommits = await headHasCommit(git);

  // status.current is the branch name, or 'HEAD' on a detached checkout.
  const detached = status.current === 'HEAD';
  const tracking = status.tracking ?? null;

  return {
    branch: detached ? null : (status.current ?? null),
    detached,
    hasCommits,
    hasRemote: (await git.getRemotes()).length > 0,
    hasUpstream: tracking !== null,
    changedCount: status.files.length,
    ahead: tracking ? status.ahead : 0,
    behind: tracking ? status.behind : 0,
    lastCommit: hasCommits ? await readLatestCommit(git) : null,
  };
}
