import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createFolderService, FolderError } from '../server/folders.js';

let root;
let folders;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hub-dirs-'));

  // Names are deliberately mixed-case and out of order so a plain readdir
  // order cannot pass as "sorted by name".
  for (const name of ['zeta', 'alpha', 'Beta']) {
    await mkdir(path.join(root, name));
  }

  await mkdir(path.join(root, '.hidden'));
  await writeFile(path.join(root, 'notes.txt'), 'not a folder\n');

  // A junction is the Windows shape of a linked folder; the picker must not
  // offer it, because opening it could leave the chosen path's real location.
  try {
    await symlink(path.join(root, 'alpha'), path.join(root, 'linked'), 'junction');
  } catch {
    // Without the privilege to create one there is nothing to skip here.
  }

  folders = createFolderService();
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('GET /api/fs/dirs listing', () => {
  test('without a path it offers the drives and the home folder', async () => {
    const result = await folders.list({});

    assert.equal(result.path, null);
    assert.equal(result.parent, null);

    const home = result.dirs.find((dir) => dir.path === path.resolve(homedir()));
    assert.ok(home, 'the home folder is always offered');
    assert.equal(home.name, path.basename(homedir()));

    for (const dir of result.dirs) {
      assert.equal(typeof dir.name, 'string');
      assert.equal(typeof dir.path, 'string');
      assert.ok(path.isAbsolute(dir.path), `${dir.path} is absolute`);
    }
  });

  test('every offered drive really exists on this machine', async () => {
    const result = await folders.list({});
    const drives = result.dirs.filter((dir) => /^[A-Za-z]:\\$/.test(dir.path));

    if (process.platform !== 'win32') {
      assert.equal(drives.length, 0);
      return;
    }

    assert.ok(drives.length > 0, 'a Windows machine always has at least one drive');
    for (const drive of drives) {
      await assert.doesNotReject(
        () => folders.list({ path: drive.path }),
        `${drive.path} should be readable`,
      );
    }
  });

  test('with a path it returns the subfolders sorted by name, never files', async () => {
    const result = await folders.list({ path: root });

    assert.equal(result.path, path.resolve(root));
    assert.equal(result.parent, path.dirname(path.resolve(root)));
    assert.deepEqual(
      result.dirs.map((dir) => dir.name),
      ['alpha', 'Beta', 'zeta'],
    );
    assert.deepEqual(
      result.dirs.map((dir) => dir.path),
      ['alpha', 'Beta', 'zeta'].map((name) => path.join(path.resolve(root), name)),
    );
    assert.ok(!result.dirs.some((dir) => dir.name === 'notes.txt'), 'files are never listed');
  });

  test('dot-folders and junctions are skipped', async () => {
    const result = await folders.list({ path: root });
    const names = result.dirs.map((dir) => dir.name);

    assert.ok(!names.includes('.hidden'));
    assert.ok(!names.includes('linked'));
  });

  test('an empty folder answers an empty list, not an error', async () => {
    const empty = await mkdtemp(path.join(tmpdir(), 'hub-dirs-empty-'));
    try {
      const result = await folders.list({ path: empty });
      assert.deepEqual(result.dirs, []);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  test('a missing path is PATH_NOT_FOUND', async () => {
    await assert.rejects(
      () => folders.list({ path: path.join(root, 'does-not-exist') }),
      (error) => {
        assert.ok(error instanceof FolderError);
        assert.equal(error.code, 'PATH_NOT_FOUND');
        return true;
      },
    );
  });

  test('a relative path is refused before the filesystem is touched', async () => {
    await assert.rejects(
      () => folders.list({ path: 'alpha' }),
      (error) => {
        assert.equal(error.code, 'VALIDATION_ERROR');
        return true;
      },
    );
  });

  test('a file is not a folder: PATH_NOT_FOUND', async () => {
    await assert.rejects(
      () => folders.list({ path: path.join(root, 'notes.txt') }),
      (error) => {
        assert.equal(error.code, 'PATH_NOT_FOUND');
        return true;
      },
    );
  });
});

// Windows cannot chmod a folder unreadable, so the permission mapping is driven
// through the module's own seam: the same code path the route uses, with a
// filesystem that answers EACCES.
describe('unreadable folder', () => {
  test('answers PATH_NOT_READABLE', async () => {
    const denied = createFolderService({
      stat: async () => ({ isDirectory: () => true }),
      readdir: async () => {
        const error = new Error('EACCES: permission denied');
        error.code = 'EACCES';
        throw error;
      },
    });

    await assert.rejects(
      () => denied.list({ path: path.join(tmpdir(), 'denied') }),
      (error) => {
        assert.equal(error.code, 'PATH_NOT_READABLE');
        assert.match(error.message, /permission/i);
        return true;
      },
    );
  });
});
