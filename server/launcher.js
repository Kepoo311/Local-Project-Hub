import { spawn as nodeSpawn } from 'node:child_process';
import { statSync, lstatSync } from 'node:fs';
import path from 'node:path';

// Every editor launch goes through this module (AGENTS.md): no exec, no
// shell: true. TECH_SPEC §7 is the recipe, including why each step is shaped
// the way it is.
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const CMD_KINDS = new Set(['.cmd', '.bat']);

// cmd.exe expands %NAME% even inside double quotes, and a `"` inside an
// argument would close the quoted line early (TECH_SPEC §7 point 4). A bare
// trailing percent sign like `100%` is not a variable and stays allowed, which
// is why the pattern needs a closing `%` around a name-like run. The name run
// is `[^%]+` rather than `[A-Za-z0-9_]+` because cmd.exe also expands names
// with parentheses such as `%ProgramFiles(x86)%`.
const CMD_VARIABLE_PATTERN = /%[^%]+%/;
const CMD_UNSAFE_MESSAGE_TAIL = 'Use the .exe path for this editor in Settings instead.';

const NOT_FOUND_MESSAGE = 'Editor program not found. Check its path in Settings.';

// Carries the HTTP status from TECH_SPEC §8.2 so a route can answer without
// translating codes (same convention as ConfigError in configService.js).
export class LauncherError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LauncherError';
    this.code = code;
    this.httpStatus = code === 'EDITOR_ARGS_UNSAFE' ? 400 : 404;
  }
}

// TECH_SPEC §7 point 1, first half: split on whitespace but keep anything
// inside double quotes as one piece. Quotes are removed from the token; an
// empty quoted token (`""`) stays as an empty argument rather than vanishing.
export function parseEditorArgs(args) {
  const tokens = [];
  let current = '';
  let inToken = false;
  let quoted = false;

  for (const char of String(args ?? '')) {
    if (char === '"') {
      quoted = !quoted;
      inToken = true;
      continue;
    }

    if (!quoted && /\s/.test(char)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    current += char;
    inToken = true;
  }

  if (inToken) tokens.push(current);
  return tokens;
}

// TECH_SPEC §7 point 1, second half: substitute per token with a function
// replacer so a `$` in the project path (`$&`, `$1`, ...) is copied literally
// rather than read as a replacement pattern. Substituting after tokenizing
// means spaces in the path never split an argument.
export function expandEditorArgs(tokens, projectPath) {
  return tokens.map((token) => token.replaceAll('{path}', () => projectPath));
}

function extensionKind(file) {
  return CMD_KINDS.has(path.extname(file).toLowerCase()) ? 'cmd' : 'exe';
}

// Only a regular file can be launched. A folder at the path, or a path that is
// not there at all, would otherwise pass the resolve step and fail silently
// (or fail as an opaque spawn error); returning null lets the launcher answer
// EDITOR_NOT_FOUND instead (plan.md Phase 2: a wrong editor path must show an
// error, not fail quietly).
//
// A Windows app execution alias (wt.exe under WindowsApps) is a reparse point
// into the protected WindowsApps store: stat() follows the link and answers
// EACCES, while lstat() still sees the link itself. The alias is launchable, so
// a symlink counts as existing when only the target is unreadable.
export function isExistingFile(file, { stat = statSync, lstat = lstatSync } = {}) {
  try {
    return stat(file).isFile();
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') return false;

    try {
      return lstat(file).isSymbolicLink();
    } catch {
      return false;
    }
  }
}

function pathEntries(env) {
  // Windows looks PATH up case-insensitively; an environment object built by a
  // test or a launcher may spell it either way.
  const key = Object.keys(env ?? {}).find((name) => name.toUpperCase() === 'PATH');
  const raw = key ? env[key] : '';
  if (typeof raw !== 'string') return [];

  return raw
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry !== '');
}

// TECH_SPEC §7 point 2: an absolute path is used as given; a short name is
// searched on PATH. Directories are walked in PATH order and each one is tried
// with .exe, then .cmd, then .bat — the same order cmd.exe uses, so a name
// that exists in two directories resolves the way the user's own shell would.
export function resolveEditorCommand(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string' || command.trim() === '') return null;

  const trimmed = command.trim();

  if (path.isAbsolute(trimmed)) {
    if (!isExistingFile(trimmed)) return null;
    return { file: trimmed, kind: extensionKind(trimmed) };
  }

  const extensions = platform === 'win32' ? WINDOWS_EXTENSIONS : [''];
  const hasExtension = extensions.some((ext) => ext !== '' && trimmed.toLowerCase().endsWith(ext));

  for (const dir of pathEntries(env)) {
    // A name that already carries .exe/.cmd/.bat is looked up literally; adding
    // another extension would only produce `tool.cmd.cmd`.
    const candidates = hasExtension
      ? [trimmed]
      : extensions.map((ext) => `${trimmed}${ext}`);

    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      if (isExistingFile(full)) return { file: full, kind: extensionKind(full) };
    }
  }

  return null;
}

// TECH_SPEC §7 point 3: the line ComSpec receives is every element wrapped in
// quotes and the whole thing wrapped in one more pair, because `cmd /s /c`
// strips the outer pair before parsing.
export function buildComSpecLine(file, args) {
  return `"${[file, ...args].map((arg) => `"${arg}"`).join(' ')}"`;
}

export function findUnsafeCmdArg(args) {
  for (const arg of args) {
    if (arg.includes('"') || CMD_VARIABLE_PATTERN.test(arg)) return arg;
  }
  return null;
}

// TECH_SPEC §7 point 4. Throws instead of returning a flag so the launch path
// cannot forget the check.
export function assertCmdArgsSafe(args) {
  const unsafe = findUnsafeCmdArg(args);

  if (unsafe === null) return;

  const reason = unsafe.includes('"') ? 'contains a double quote' : 'contains a %NAME% variable reference';
  throw new LauncherError(
    'EDITOR_ARGS_UNSAFE',
    `This editor's arguments cannot be passed through cmd.exe because an argument ${reason}: ${unsafe}. ${CMD_UNSAFE_MESSAGE_TAIL}`,
  );
}

// TECH_SPEC §7 point 5: wt treats `;` as a command separator, so the project
// path is escaped before it is substituted. Only wt gets this; other editors
// need a literal semicolon.
function pathForEditor(resolvedFile, projectPath) {
  const base = path.basename(resolvedFile).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  return base === 'wt' ? projectPath.replaceAll(';', '\\;') : projectPath;
}

export function launchEditor(editor, projectPath, options = {}) {
  const { spawn = nodeSpawn, env = process.env, platform = process.platform } = options;

  const command = editor?.command;
  const argsTemplate = editor?.args ?? '';

  const resolved = resolveEditorCommand(command, { env, platform });

  return new Promise((resolve, reject) => {
    // Everything that can fail before a process exists is settled inside the
    // executor so the promise is always rejected with a LauncherError.
    if (!resolved) {
      reject(new LauncherError('EDITOR_NOT_FOUND', NOT_FOUND_MESSAGE));
      return;
    }

    let args;
    try {
      const tokens = parseEditorArgs(argsTemplate);
      args = expandEditorArgs(tokens, pathForEditor(resolved.file, projectPath));
      if (resolved.kind === 'cmd') assertCmdArgsSafe(args);
    } catch (error) {
      reject(error);
      return;
    }

    let child;
    try {
      if (resolved.kind === 'cmd') {
        const line = buildComSpecLine(resolved.file, args);
        child = spawn(env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], {
          cwd: projectPath,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
      } else {
        child = spawn(resolved.file, args, { cwd: projectPath, detached: true, stdio: 'ignore' });
      }
    } catch (error) {
      reject(new LauncherError('EDITOR_NOT_FOUND', NOT_FOUND_MESSAGE));
      return;
    }

    // Success is the OS having started the process; the exit code is
    // meaningless (explorer.exe exits with 1 even when it opens a window).
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true, file: resolved.file, kind: resolved.kind });
    });

    child.once('error', () => {
      reject(new LauncherError('EDITOR_NOT_FOUND', NOT_FOUND_MESSAGE));
    });
  });
}

// The injectable seam for tests and for the route: one launcher instance owns
// the spawn/env/platform choices, so the production default is used exactly
// once in server/index.js.
export function createLauncher(options = {}) {
  return {
    launch(editor, projectPath) {
      return launchEditor(editor, projectPath, options);
    },
  };
}
