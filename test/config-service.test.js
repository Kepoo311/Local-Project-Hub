import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { createConfigService, editorIdFor } from '../server/configService.js';

// A config shaped exactly like config.example.json, so the expected values below
// come from the spec (§4.1) and not from the code under test.
function validConfig(overrides = {}) {
  return {
    port: 4173,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: ['node_modules', '.venv'],
    editors: [
      { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', enabled: true },
      { id: 'terminal', name: 'Terminal', command: 'wt', args: '-d {path}', enabled: true },
    ],
    ...overrides,
  };
}

function rejection(error) {
  assert.equal(error.name, 'ConfigError');
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.length > 0);
  return true;
}

let root;
let dataDir;
let saved;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-config-'));
  await mkdir(path.join(root, 'real'), { recursive: true });
});

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(root, 'data-'));
  saved = null;
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

function service({ config = validConfig() } = {}) {
  return createConfigService({
    store: {
      dataDir,
      readConfig: async () => structuredClone(config),
      writeConfig: async (next) => {
        saved = structuredClone(next);
        return structuredClone(next);
      },
    },
    // Only `root/real` exists; every other path is missing.
    exists: async (target) => target === path.join(root, 'real'),
  });
}

describe('config validation (§4.1)', () => {
  test('accepts the example config unchanged', async () => {
    const result = await service().save(validConfig());

    assert.deepEqual(result.config, validConfig());
    assert.deepEqual(result.warnings, []);
  });

  test('port must be an integer between 1024 and 65535', async () => {
    const svc = service();

    for (const port of [1023, 65536, 0, -1, 4173.5, '4173', null, undefined]) {
      await assert.rejects(() => svc.save(validConfig({ port })), rejection, `port ${JSON.stringify(port)}`);
    }
  });

  test('maxDepth must be an integer between 1 and 5', async () => {
    const svc = service();

    for (const maxDepth of [0, 6, 2.5, '2', null]) {
      await assert.rejects(
        () => svc.save(validConfig({ maxDepth })),
        rejection,
        `maxDepth ${JSON.stringify(maxDepth)}`,
      );
    }

    assert.equal((await svc.save(validConfig({ maxDepth: 1 }))).config.maxDepth, 1);
    assert.equal((await svc.save(validConfig({ maxDepth: 5 }))).config.maxDepth, 5);
  });

  test('gitRoots and localRoots must be arrays of absolute paths', async () => {
    const svc = service();

    for (const field of ['gitRoots', 'localRoots']) {
      await assert.rejects(() => svc.save(validConfig({ [field]: 'C:\\Projects' })), rejection, field);
      await assert.rejects(() => svc.save(validConfig({ [field]: ['relative\\folder'] })), rejection, field);
      await assert.rejects(() => svc.save(validConfig({ [field]: [42] })), rejection, field);
    }
  });

  test('a root that does not exist is stored, and reported as a warning', async () => {
    const missing = path.join(root, 'not-there-yet');

    const result = await service().save(validConfig({ gitRoots: [missing, path.join(root, 'real')] }));

    assert.deepEqual(result.config.gitRoots, [missing, path.join(root, 'real')]);
    assert.equal(result.warnings.length, 1);
    assert.equal(result.warnings[0].path, missing);
    assert.match(result.warnings[0].message, /not found/i);
  });

  test('a missing root already on disk is reported as a warning when read', async () => {
    const missing = path.join(root, 'gone');

    const result = await service({ config: validConfig({ localRoots: [missing] }) }).read();

    assert.deepEqual(result.config.localRoots, [missing]);
    assert.equal(result.warnings.length, 1);
    assert.equal(result.warnings[0].path, missing);
  });

  test('ignoredFolders must be an array of non-empty folder names', async () => {
    const svc = service();

    await assert.rejects(() => svc.save(validConfig({ ignoredFolders: 'node_modules' })), rejection);
    await assert.rejects(() => svc.save(validConfig({ ignoredFolders: [1] })), rejection);
    await assert.rejects(() => svc.save(validConfig({ ignoredFolders: [''] })), rejection);
  });

  test('ignoredFolders are case-insensitive: the same name twice is stored once', async () => {
    const result = await service().save(validConfig({ ignoredFolders: ['Dist', 'dist', 'build'] }));

    assert.deepEqual(result.config.ignoredFolders, ['Dist', 'build']);
  });

  test('editor ids must be unique and match ^[a-z0-9-]{1,40}$', async () => {
    const svc = service();

    for (const id of ['VS Code', 'vs_code', '', 'a'.repeat(41), 'code!']) {
      await assert.rejects(
        () => svc.save(validConfig({ editors: [{ id, name: 'X', command: 'x', args: '{path}' }] })),
        rejection,
        `id ${JSON.stringify(id)}`,
      );
    }

    await assert.rejects(
      () =>
        svc.save(
          validConfig({
            editors: [
              { id: 'vscode', name: 'VS Code', command: 'code', args: '{path}' },
              { id: 'vscode', name: 'Other', command: 'other', args: '{path}' },
            ],
          }),
        ),
      rejection,
    );
  });

  test('an editor name and command must not be empty', async () => {
    const svc = service();

    for (const overrides of [{ name: '' }, { name: '   ' }, { command: '' }]) {
      await assert.rejects(
        () =>
          svc.save(
            validConfig({
              editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '{path}', ...overrides }],
            }),
          ),
        rejection,
      );
    }
  });

  test('editor args must contain {path}', async () => {
    const svc = service();

    await assert.rejects(
      () =>
        svc.save(
          validConfig({ editors: [{ id: 'vscode', name: 'VS Code', command: 'code', args: '--new-window' }] }),
        ),
      rejection,
    );
  });

  test('editors must be an array', async () => {
    await assert.rejects(() => service().save(validConfig({ editors: {} })), rejection);
  });

  test('a body that is not an object is refused', async () => {
    const svc = service();

    for (const body of [null, [], 'config', 42]) {
      await assert.rejects(() => svc.save(body), rejection, JSON.stringify(body));
    }
  });

  test('unknown fields are dropped instead of written back', async () => {
    const result = await service().save(validConfig({ secret: 'nope' }));

    assert.equal('secret' in result.config, false);
    assert.deepEqual(Object.keys(result.config).sort(), [
      'editors',
      'gitRoots',
      'ignoredFolders',
      'localRoots',
      'maxDepth',
      'port',
    ]);
  });
});

describe('editor ids for new entries', () => {
  test('are derived from the name', () => {
    assert.equal(editorIdFor('VS Code', []), 'vscode');
    assert.equal(editorIdFor('Sublime Text', []), 'sublimetext');
    assert.equal(editorIdFor('My Editor 2!', []), 'myeditor2');
  });

  test('never collide with an existing id', () => {
    assert.equal(editorIdFor('VS Code', ['vscode']), 'vscode-2');
    assert.equal(editorIdFor('VS Code', ['vscode', 'vscode-2']), 'vscode-3');
  });

  test('still match the id pattern for a name with no usable characters', () => {
    assert.match(editorIdFor('***', []), /^[a-z0-9-]{1,40}$/);
  });

  test('the server fills in a missing id when saving', async () => {
    const result = await service().save(
      validConfig({ editors: [{ name: 'Sublime Text', command: 'subl', args: '{path}' }] }),
    );

    assert.equal(result.config.editors[0].id, 'sublimetext');
  });
});

describe('saving watched folders', () => {
  test('a folder chosen with both kinds active stays in both lists', async () => {
    // The folder picker defaults to Git repos inside AND Non-Git folders, so one
    // chosen folder must reach both roots. Dropping the local entry here would
    // silently hide every non-Git folder beneath it (TECH_SPEC §5.1).
    const target = path.join(root, 'real');

    const result = await service().save(
      validConfig({ gitRoots: [target], localRoots: [target] }),
    );

    assert.deepEqual(result.config.gitRoots, [target]);
    assert.deepEqual(result.config.localRoots, [target]);
  });

  test('repeats inside one list collapse to the first spelling', async () => {
    const target = path.join(root, 'real');

    const result = await service().save(
      validConfig({ gitRoots: [target, target.toUpperCase()], localRoots: [] }),
    );

    assert.deepEqual(result.config.gitRoots, [target]);
  });

  test('a folder saved twice in one request is not duplicated', async () => {
    const target = path.join(root, 'real');

    const result = await service().save(validConfig({ localRoots: [target, target, target] }));

    assert.deepEqual(result.config.localRoots, [target]);
  });

  test('Git repos inside and Non-Git folders land in gitRoots and localRoots', async () => {
    const gitOnly = path.join(root, 'real');

    const result = await service().save(validConfig({ gitRoots: [gitOnly], localRoots: [] }));

    assert.deepEqual(result.config.gitRoots, [gitOnly]);
    assert.deepEqual(result.config.localRoots, []);
  });

  test('the saved config is what the store writes', async () => {
    const target = path.join(root, 'real');

    await service().save(validConfig({ localRoots: [target] }));

    assert.deepEqual(saved.localRoots, [target]);
    assert.equal(saved.port, 4173);
  });

  test('a refused config is never written', async () => {
    await assert.rejects(() => service().save(validConfig({ port: 80 })), rejection);

    assert.equal(saved, null);
  });
});
