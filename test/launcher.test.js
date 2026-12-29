import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  LauncherError,
  assertCmdArgsSafe,
  buildComSpecLine,
  createLauncher,
  expandEditorArgs,
  findUnsafeCmdArg,
  isExistingFile,
  launchEditor,
  parseEditorArgs,
  resolveEditorCommand,
} from '../server/launcher.js';

// TECH_SPEC §7 is the recipe under test here: tokenize first, substitute per
// token, resolve on PATH, then spawn either directly (.exe) or through ComSpec
// (.cmd/.bat). The spawn call is injected so the exact arguments can be checked
// without opening an editor, and one test drives a real .cmd stub to prove the
// awkward folder name survives the real cmd.exe parsing.
const SPECIAL_FOLDER = "a & b's (x) 100%";

function fakeSpawn({ failWith = null, exitCode = null } = {}) {
  const calls = [];

  function spawn(file, args, options) {
    const child = new EventEmitter();
    child.unrefCount = 0;
    child.unref = () => {
      child.unrefCount += 1;
    };

    const call = { file, args, options, child };
    calls.push(call);

    process.nextTick(() => {
      if (failWith) {
        const error = new Error(`spawn ${file} ${failWith}`);
        error.code = failWith;
        child.emit('error', error);
        return;
      }

      child.emit('spawn');
      if (exitCode !== null) child.emit('exit', exitCode, null);
    });

    return child;
  }

  return { spawn, calls };
}

function assertLauncherError(code, httpStatus) {
  return (error) => {
    assert.ok(error instanceof LauncherError, `expected LauncherError, got ${error}`);
    assert.equal(error.code, code);
    assert.equal(error.httpStatus, httpStatus);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  };
}

let root;
let toolDir;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-launcher-'));
  toolDir = path.join(root, 'tools');
  await mkdir(toolDir, { recursive: true });
  // resolveEditorCommand now insists an absolute path exists on disk, so the
  // launch tests need real files rather than names that are never created.
  for (const name of ['Code.exe', 'launch.cmd', 'launch.bat', 'x.cmd', 'tool.cmd']) {
    await writeFile(path.join(toolDir, name), '');
  }
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('parseEditorArgs', () => {
  test('splits on whitespace and keeps a bare {path} token', () => {
    assert.deepEqual(parseEditorArgs('{path}'), ['{path}']);
    assert.deepEqual(parseEditorArgs('-d {path}'), ['-d', '{path}']);
    assert.deepEqual(parseEditorArgs('  --new-window   --wait  {path}  '), ['--new-window', '--wait', '{path}']);
  });

  test('keeps whitespace inside double quotes and drops the quotes', () => {
    assert.deepEqual(parseEditorArgs('--profile "C:\\Program Files\\App" {path}'), [
      '--profile',
      'C:\\Program Files\\App',
      '{path}',
    ]);
    assert.deepEqual(parseEditorArgs('-d "{path}"'), ['-d', '{path}']);
    assert.deepEqual(parseEditorArgs('--name="two words" {path}'), ['--name=two words', '{path}']);
  });

  test('an empty or missing args string yields no tokens', () => {
    assert.deepEqual(parseEditorArgs(''), []);
    assert.deepEqual(parseEditorArgs('   '), []);
  });

  test('an empty quoted token is kept as an empty argument', () => {
    assert.deepEqual(parseEditorArgs('--title "" {path}'), ['--title', '', '{path}']);
  });
});

describe('expandEditorArgs', () => {
  test('replaces {path} in every token, including once per occurrence', () => {
    const projectPath = path.join(root, SPECIAL_FOLDER);

    assert.deepEqual(expandEditorArgs(['-d', '{path}', '--folder={path}'], projectPath), [
      '-d',
      projectPath,
      `--folder=${projectPath}`,
    ]);
    assert.deepEqual(expandEditorArgs(['{path}', '{path}'], projectPath), [projectPath, projectPath]);
  });

  test('a $ in the path is copied literally, not read as a replacement pattern', () => {
    // A string replacement would expand `$&` and `$1`; the function replacer
    // TECH_SPEC §7 asks for leaves them alone.
    const projectPath = path.join(root, 'price $& $1 $` folder');

    assert.deepEqual(expandEditorArgs(['--open={path}'], projectPath), [`--open=${projectPath}`]);
  });

  test('the awkward folder name arrives in one token', () => {
    const projectPath = path.join(root, SPECIAL_FOLDER);

    const tokens = expandEditorArgs(parseEditorArgs('-d "{path}"'), projectPath);
    assert.deepEqual(tokens, ['-d', projectPath]);
  });
});

describe('resolveEditorCommand', () => {
  test('an absolute path is used directly, without a PATH search', async () => {
    const dir = path.join(root, 'absolute');
    await mkdir(dir, { recursive: true });
    const exe = path.join(dir, 'installed.exe');
    const script = path.join(dir, 'installed.cmd');
    await writeFile(exe, '');
    await writeFile(script, '');

    try {
      assert.deepEqual(resolveEditorCommand(exe, { env: { PATH: '' }, platform: 'win32' }), {
        file: exe,
        kind: 'exe',
      });
      assert.deepEqual(resolveEditorCommand(script, { env: { PATH: '' }, platform: 'win32' }), {
        file: script,
        kind: 'cmd',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('an absolute path that does not exist resolves to null instead of a silent launch', () => {
    const missingExe = path.join(toolDir, 'not-installed.exe');
    const missingCmd = path.join(toolDir, 'not-installed.cmd');

    assert.equal(resolveEditorCommand(missingExe, { env: { PATH: '' }, platform: 'win32' }), null);
    assert.equal(resolveEditorCommand(missingCmd, { env: { PATH: '' }, platform: 'win32' }), null);
  });

  test('an absolute path that is a folder resolves to null', async () => {
    const dir = path.join(root, 'folder-not-program');
    await mkdir(dir, { recursive: true });

    try {
      assert.equal(resolveEditorCommand(dir, { env: { PATH: '' }, platform: 'win32' }), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a Windows app execution alias (stat EACCES on the target) still counts as a program', () => {
    // wt.exe under WindowsApps is a reparse point into a protected store: stat
    // follows it and answers EACCES, while lstat still sees the link. Rejecting
    // it would make the default `wt` Terminal button answer 404 on this machine.
    const alias = path.join(toolDir, 'wt.exe');
    const eacces = () => {
      const error = new Error('permission denied');
      error.code = 'EACCES';
      return error;
    };
    const stat = (file) => {
      assert.equal(file, alias);
      throw eacces();
    };
    const lstat = (file) => {
      assert.equal(file, alias);
      return { isSymbolicLink: () => true };
    };

    assert.equal(isExistingFile(alias, { stat, lstat }), true);
  });

  test('an EACCES path that is not a symlink is still rejected', () => {
    const file = path.join(toolDir, 'locked.exe');
    const eacces = () => {
      const error = new Error('permission denied');
      error.code = 'EACCES';
      return error;
    };

    assert.equal(
      isExistingFile(file, {
        stat: () => {
          throw eacces();
        },
        lstat: () => ({ isSymbolicLink: () => false }),
      }),
      false,
    );
    assert.equal(
      isExistingFile(file, {
        stat: () => {
          throw eacces();
        },
        lstat: () => {
          throw eacces();
        },
      }),
      false,
    );
  });

  test('a short name is looked up on PATH in .exe, .cmd, .bat order', async () => {
    const dir = path.join(root, 'order');
    await mkdir(dir, { recursive: true });
    const exe = path.join(dir, 'tool.exe');
    const cmd = path.join(dir, 'tool.cmd');
    const bat = path.join(dir, 'tool.bat');
    await writeFile(exe, '');
    await writeFile(cmd, '');
    await writeFile(bat, '');
    const env = { PATH: dir };

    try {
      assert.deepEqual(resolveEditorCommand('tool', { env, platform: 'win32' }), { file: exe, kind: 'exe' });

      await unlink(exe);
      assert.deepEqual(resolveEditorCommand('tool', { env, platform: 'win32' }), { file: cmd, kind: 'cmd' });

      await unlink(cmd);
      assert.deepEqual(resolveEditorCommand('tool', { env, platform: 'win32' }), { file: bat, kind: 'cmd' });

      await unlink(bat);
      assert.equal(resolveEditorCommand('tool', { env, platform: 'win32' }), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a name that already carries a known extension is looked up literally', async () => {
    const dir = path.join(root, 'literal');
    await mkdir(dir, { recursive: true });
    const bat = path.join(dir, 'mytool.bat');
    await writeFile(bat, '');

    try {
      assert.deepEqual(resolveEditorCommand('mytool.bat', { env: { PATH: dir }, platform: 'win32' }), {
        file: bat,
        kind: 'cmd',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('PATH entries are searched in order and the PATH key is case-insensitive', async () => {
    const first = path.join(root, 'path-first');
    const second = path.join(root, 'path-second');
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    // Windows cmd.exe walks the directories in PATH order and tries the
    // extension list inside each one, so the first directory wins.
    const bat = path.join(first, 'duo.bat');
    const exe = path.join(second, 'duo.exe');
    await writeFile(bat, '');
    await writeFile(exe, '');

    try {
      const env = { Path: `${first};${second}` };
      assert.deepEqual(resolveEditorCommand('duo', { env, platform: 'win32' }), { file: bat, kind: 'cmd' });
    } finally {
      await rm(first, { recursive: true, force: true });
      await rm(second, { recursive: true, force: true });
    }
  });

  test('quoted PATH entries are understood', async () => {
    const dir = path.join(root, 'quoted path dir');
    await mkdir(dir, { recursive: true });
    const exe = path.join(dir, 'spaced.exe');
    await writeFile(exe, '');

    try {
      assert.deepEqual(resolveEditorCommand('spaced', { env: { PATH: `"${dir}"` }, platform: 'win32' }), {
        file: exe,
        kind: 'exe',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('outside Windows only the literal name is looked up', async () => {
    const dir = path.join(root, 'posix');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'code.cmd'), '');
    await writeFile(path.join(dir, 'code'), '');

    try {
      assert.deepEqual(resolveEditorCommand('code', { env: { PATH: dir }, platform: 'linux' }), {
        file: path.join(dir, 'code'),
        kind: 'exe',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('an empty command or an empty PATH resolves to null', () => {
    assert.equal(resolveEditorCommand('', { env: { PATH: toolDir }, platform: 'win32' }), null);
    assert.equal(resolveEditorCommand('   ', { env: { PATH: toolDir }, platform: 'win32' }), null);
    assert.equal(resolveEditorCommand('tool', { env: {}, platform: 'win32' }), null);
  });
});

describe('launchEditor with an .exe', () => {
  test('spawns the program directly with the TECH_SPEC §7 options and unrefs it', async () => {
    const { spawn, calls } = fakeSpawn();
    const exe = path.join(toolDir, 'Code.exe');
    const projectPath = path.join(root, SPECIAL_FOLDER);

    const result = await launchEditor(
      { id: 'vscode', name: 'VS Code', command: exe, args: '--new-window {path}', enabled: true },
      projectPath,
      { spawn, env: { PATH: '' }, platform: 'win32' },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, exe);
    assert.deepEqual(calls[0].args, ['--new-window', projectPath]);
    assert.deepEqual(calls[0].options, { cwd: projectPath, detached: true, stdio: 'ignore' });
    assert.equal(calls[0].child.unrefCount, 1);
  });

  test('an exit code after the spawn event is ignored', async () => {
    const { spawn } = fakeSpawn({ exitCode: 1 });
    const exe = path.join(toolDir, 'Code.exe');

    await launchEditor(
      { command: exe, args: '{path}', enabled: true },
      path.join(root, SPECIAL_FOLDER),
      { spawn, env: {}, platform: 'win32' },
    );
  });

  test('a .exe editor may carry %NAME% and quotes in its path', async () => {
    const { spawn, calls } = fakeSpawn();
    const exe = path.join(toolDir, 'Code.exe');
    const projectPath = path.join(root, '%USERPROFILE%');

    await launchEditor({ command: exe, args: '{path}', enabled: true }, projectPath, {
      spawn,
      env: {},
      platform: 'win32',
    });

    assert.deepEqual(calls[0].args, [projectPath]);
  });
});

describe('launchEditor with a .cmd or .bat', () => {
  test('goes through ComSpec with /d /s /c and the quoted line', async () => {
    const { spawn, calls } = fakeSpawn();
    const script = path.join(toolDir, 'launch.cmd');
    const projectPath = path.join(root, SPECIAL_FOLDER);

    await launchEditor({ command: script, args: '-d {path}', enabled: true }, projectPath, {
      spawn,
      env: { ComSpec: process.env.ComSpec, PATH: '' },
      platform: 'win32',
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, process.env.ComSpec);
    assert.deepEqual(calls[0].args, ['/d', '/s', '/c', `""${script}" "-d" "${projectPath}""`]);
    assert.deepEqual(calls[0].options, {
      cwd: projectPath,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    assert.equal(calls[0].child.unrefCount, 1);
  });

  test('the ComSpec comes from the injected environment', async () => {
    const { spawn, calls } = fakeSpawn();

    await launchEditor({ command: path.join(toolDir, 'x.cmd'), args: '{path}', enabled: true }, root, {
      spawn,
      env: { ComSpec: 'C:\\Fake\\cmd.exe', PATH: '' },
      platform: 'win32',
    });

    assert.equal(calls[0].file, 'C:\\Fake\\cmd.exe');
  });

  test('a .bat file takes the same ComSpec route', async () => {
    const { spawn, calls } = fakeSpawn();
    const script = path.join(toolDir, 'launch.bat');

    const result = await launchEditor({ command: script, args: '{path}', enabled: true }, root, {
      spawn,
      env: { ComSpec: process.env.ComSpec, PATH: '' },
      platform: 'win32',
    });

    assert.equal(result.kind, 'cmd');
    assert.equal(calls[0].args[0], '/d');
    assert.match(calls[0].args[3], /launch\.bat/);
  });

  test('buildComSpecLine quotes every argument', () => {
    assert.equal(buildComSpecLine('C:\\Tools\\x.cmd', ['-d', 'C:\\a b']), '""C:\\Tools\\x.cmd" "-d" "C:\\a b""');
  });

  test('rejects an argument with a %NAME% pattern with EDITOR_ARGS_UNSAFE (400)', async () => {
    const { spawn, calls } = fakeSpawn();
    const dir = path.join(root, 'unsafe-cmd');
    await mkdir(dir, { recursive: true });
    const script = path.join(dir, 'tool.cmd');
    await writeFile(script, '');

    try {
      await assert.rejects(
        launchEditor({ command: script, args: '{path}', enabled: true }, path.join(root, '%USERPROFILE%\\proj'), {
          spawn,
          env: { PATH: '' },
          platform: 'win32',
        }),
        assertLauncherError('EDITOR_ARGS_UNSAFE', 400),
      );
      assert.equal(calls.length, 0, 'an unsafe launch must never reach spawn');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the EDITOR_ARGS_UNSAFE message suggests switching to the .exe', async () => {
    const { spawn } = fakeSpawn();

    await assert.rejects(
      launchEditor({ command: path.join(toolDir, 'tool.cmd'), args: '--env %PATH% {path}', enabled: true }, root, {
        spawn,
        env: { PATH: '' },
        platform: 'win32',
      }),
      (error) => {
        assert.equal(error.code, 'EDITOR_ARGS_UNSAFE');
        assert.match(error.message, /\.exe/);
        return true;
      },
    );
  });

  test('findUnsafeCmdArg and assertCmdArgsSafe reject quotes and %NAME%', () => {
    assert.equal(findUnsafeCmdArg(['-d', 'C:\\plain', '100%']), null);
    assert.equal(findUnsafeCmdArg(['--title', 'say "hi"']), 'say "hi"');
    assert.equal(findUnsafeCmdArg(['--x', '%USERPROFILE%']), '%USERPROFILE%');
    // cmd.exe also expands names that contain parentheses, so the guard must
    // not stop at [A-Za-z0-9_].
    assert.equal(findUnsafeCmdArg(['--env', '%ProgramFiles(x86)%']), '%ProgramFiles(x86)%');

    assert.doesNotThrow(() => assertCmdArgsSafe(['-d', 'C:\\a & b\'s (x) 100%']));
    assert.throws(() => assertCmdArgsSafe(['a"b']), assertLauncherError('EDITOR_ARGS_UNSAFE', 400));
    assert.throws(() => assertCmdArgsSafe(['%TEMP%']), assertLauncherError('EDITOR_ARGS_UNSAFE', 400));
    assert.throws(() => assertCmdArgsSafe(['%ProgramFiles(x86)%']), assertLauncherError('EDITOR_ARGS_UNSAFE', 400));
  });
});

describe('the wt command', () => {
  test('semicolons in the project path are escaped as \\; before substitution', async () => {
    const { spawn, calls } = fakeSpawn();
    const dir = path.join(root, 'wt-tools');
    await mkdir(dir, { recursive: true });
    const wt = path.join(dir, 'wt.exe');
    await writeFile(wt, '');
    const projectPath = path.join(root, 'semi;colon', 'one;two');

    try {
      await launchEditor({ id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true }, projectPath, {
        spawn,
        env: { PATH: dir },
        platform: 'win32',
      });

      assert.equal(calls[0].file, wt);
      assert.deepEqual(calls[0].args, ['-d', projectPath.replaceAll(';', '\\;')]);
      assert.equal(calls[0].options.cwd, projectPath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a program that is not wt keeps its semicolons', async () => {
    const { spawn, calls } = fakeSpawn();
    const dir = path.join(root, 'code-tools');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'code.exe'), '');
    const projectPath = path.join(root, 'semi;colon');

    try {
      await launchEditor({ id: 'vscode', name: 'VS Code', command: 'code', args: '-d {path}', enabled: true }, projectPath, {
        spawn,
        env: { PATH: dir },
        platform: 'win32',
      });

      assert.deepEqual(calls[0].args, ['-d', projectPath]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('program not found', () => {
  test('a short name missing from PATH is rejected without spawning', async () => {
    const { spawn, calls } = fakeSpawn();

    await assert.rejects(
      launchEditor({ command: 'definitely-not-installed-xyz', args: '{path}', enabled: true }, root, {
        spawn,
        env: { PATH: toolDir },
        platform: 'win32',
      }),
      (error) => {
        assertLauncherError('EDITOR_NOT_FOUND', 404)(error);
        assert.equal(error.message, 'Editor program not found. Check its path in Settings.');
        return true;
      },
    );
    assert.equal(calls.length, 0);
  });

  test('an absolute path that does not exist is rejected as EDITOR_NOT_FOUND (404)', async () => {
    for (const name of ['missing-editor.cmd', 'missing-editor.exe']) {
      const { spawn, calls } = fakeSpawn();

      await assert.rejects(
        launchEditor(
          { command: path.join(toolDir, name), args: '{path}', enabled: true },
          root,
          { spawn, env: { PATH: '' }, platform: 'win32' },
        ),
        assertLauncherError('EDITOR_NOT_FOUND', 404),
      );
      assert.equal(calls.length, 0, `${name} must never reach spawn`);
    }
  });

  test('a spawn error event (ENOENT or EINVAL) is rejected as EDITOR_NOT_FOUND (404)', async () => {
    for (const code of ['ENOENT', 'EINVAL']) {
      const { spawn, calls } = fakeSpawn({ failWith: code });

      await assert.rejects(
        launchEditor({ command: path.join(toolDir, 'Code.exe'), args: '{path}', enabled: true }, root, {
          spawn,
          env: {},
          platform: 'win32',
        }),
        assertLauncherError('EDITOR_NOT_FOUND', 404),
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].child.unrefCount, 0, 'no process exists to unref after a failed spawn');
    }
  });

  test('a synchronous throw from spawn is rejected as EDITOR_NOT_FOUND', async () => {
    const spawn = () => {
      const error = new TypeError('invalid args');
      error.code = 'EINVAL';
      throw error;
    };

    await assert.rejects(
      launchEditor({ command: path.join(toolDir, 'Code.exe'), args: '{path}', enabled: true }, root, {
        spawn,
        env: {},
        platform: 'win32',
      }),
      assertLauncherError('EDITOR_NOT_FOUND', 404),
    );
  });
});

describe('createLauncher', () => {
  test('returns a launch() bound to the injected options', async () => {
    const { spawn, calls } = fakeSpawn();
    const launcher = createLauncher({ spawn, env: { PATH: '' }, platform: 'win32' });
    const exe = path.join(toolDir, 'Code.exe');

    const result = await launcher.launch({ command: exe, args: '{path}', enabled: true }, root);

    assert.equal(result.ok, true);
    assert.equal(calls[0].file, exe);
  });
});

describe('a real .cmd stub through the real ComSpec', () => {
  // The point of the .cmd route is the awkward folder name: `&`, `'`, `(` and
  // `%` all survive because the line is quoted and cmd.exe parses it itself.
  test('the folder a & b\'s (x) 100% reaches the script intact', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'hub-launcher-real-'));
    const projectPath = path.join(dir, SPECIAL_FOLDER);
    const marker = path.join(dir, 'marker.txt');
    const stub = path.join(dir, 'stub.cmd');

    await mkdir(projectPath, { recursive: true });
    // `>>` writes the expanded arguments as cmd.exe saw them; nothing is
    // echoed back to the parent because stdio is ignored.
    await writeFile(stub, `@echo off\r\necho %*>>"${marker}"\r\n`);

    try {
      const result = await launchEditor({ command: stub, args: '{path}', enabled: true }, projectPath);
      assert.equal(result.ok, true);

      let content = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (existsSync(marker)) {
          content = await readFile(marker, 'utf8');
          if (content.trim() !== '') break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const line = content.trim().replace(/^"|"$/g, '');
      assert.equal(line, projectPath);
    } finally {
      // The detached stub holds its cwd for a few milliseconds after the
      // spawn event, so a plain rmdir can race it.
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});
