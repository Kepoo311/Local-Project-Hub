import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildChangedFiles,
  classifyStatusEntry,
  parseNumstat,
  parseStatusEntries,
} from '../server/gitChanges.js';

// GET /api/git/changes (TECH_SPEC §8.3, ticket 02): the parsing rules are pure
// so every status and numstat shape git can print is pinned without spawning
// git. test/git-changes-service.test.js then proves the same states against
// real repositories.

describe('classifyStatusEntry', () => {
  test('maps the porcelain status pairs to the six codes the API exposes', () => {
    assert.equal(classifyStatusEntry(' ', 'M'), 'M');
    assert.equal(classifyStatusEntry('M', ' '), 'M');
    assert.equal(classifyStatusEntry('M', 'M'), 'M');
    assert.equal(classifyStatusEntry('A', ' '), 'A');
    assert.equal(classifyStatusEntry('D', ' '), 'D');
    assert.equal(classifyStatusEntry(' ', 'D'), 'D');
    assert.equal(classifyStatusEntry('R', ' '), 'R');
    assert.equal(classifyStatusEntry('R', 'M'), 'R');
    assert.equal(classifyStatusEntry('?', '?'), '??');
  });

  test('every unmerged pair is U', () => {
    const pairs = [
      ['U', 'U'],
      ['A', 'A'],
      ['D', 'D'],
      ['A', 'U'],
      ['U', 'A'],
      ['D', 'U'],
      ['U', 'D'],
    ];

    for (const [index, worktree] of pairs) {
      assert.equal(classifyStatusEntry(index, worktree), 'U', `${index}${worktree}`);
    }
  });

  test('a file with staged and unstaged work is one M row (ticket 02 notes)', () => {
    assert.equal(classifyStatusEntry('A', 'M'), 'M');
  });

  test('ignored entries are dropped instead of becoming M', () => {
    assert.equal(classifyStatusEntry('!', '!'), null);
  });
});

describe('parseStatusEntries', () => {
  test('reads one entry per NUL-terminated record with the code and the path verbatim', () => {
    const output = ' M app.js\u0000A  staged.txt\u0000?? untracked.txt\u0000';

    assert.deepEqual(parseStatusEntries(output), [
      { path: 'app.js', code: 'M' },
      { path: 'staged.txt', code: 'A' },
      { path: 'untracked.txt', code: '??' },
    ]);
  });

  test('keeps spaces and non-ASCII characters intact', () => {
    const output = ' M spasi nama.txt\u0000 M ünïcode-ファイル.txt\u0000?? baru dibuat.txt\u0000';

    assert.deepEqual(parseStatusEntries(output).map((entry) => entry.path), [
      'spasi nama.txt',
      'ünïcode-ファイル.txt',
      'baru dibuat.txt',
    ]);
  });

  test('a rename uses the destination path and drops the origin NUL field', () => {
    // git status --porcelain=v1 -z prints "XY new\u0000old\u0000" for renames.
    const output = 'R  baru/nama.txt\u0000lama/nama.txt\u0000 M lain.txt\u0000';

    assert.deepEqual(parseStatusEntries(output), [
      { path: 'baru/nama.txt', code: 'R' },
      { path: 'lain.txt', code: 'M' },
    ]);
  });

  test('a conflict pair becomes U', () => {
    assert.deepEqual(parseStatusEntries('UU konflik.txt\u0000AA dua.txt\u0000'), [
      { path: 'konflik.txt', code: 'U' },
      { path: 'dua.txt', code: 'U' },
    ]);
  });

  test('an empty or non-string output has no entries', () => {
    assert.deepEqual(parseStatusEntries(''), []);
    assert.deepEqual(parseStatusEntries(null), []);
  });
});

describe('parseNumstat', () => {
  test('maps a path to its additions and deletions', () => {
    const stats = parseNumstat('2\t1\ta.txt\u00005\t0\tdir/b.txt\u0000');

    assert.deepEqual(stats.get('a.txt'), { additions: 2, deletions: 1 });
    assert.deepEqual(stats.get('dir/b.txt'), { additions: 5, deletions: 0 });
  });

  test('a binary file keeps null numbers', () => {
    const stats = parseNumstat('-\t-\tlogo.png\u0000');

    assert.deepEqual(stats.get('logo.png'), { additions: null, deletions: null });
  });

  test('a rename record names the destination and carries 0/0 when nothing changed', () => {
    // git diff --numstat -z -M prints "0\t0\t\u0000old\u0000new\u0000" for a pure rename.
    const stats = parseNumstat('0\t0\t\u0000lama.txt\u0000baru.txt\u0000');

    assert.equal(stats.has('lama.txt'), false);
    assert.deepEqual(stats.get('baru.txt'), { additions: 0, deletions: 0 });
  });

  test('keeps spaces and non-ASCII paths intact and ignores empty output', () => {
    const stats = parseNumstat('1\t1\tspasi nama.txt\u00001\t0\tünïcode-ファイル.txt\u0000');

    assert.deepEqual(stats.get('spasi nama.txt'), { additions: 1, deletions: 1 });
    assert.deepEqual(stats.get('ünïcode-ファイル.txt'), { additions: 1, deletions: 0 });
    assert.equal(parseNumstat('').size, 0);
    assert.equal(parseNumstat(undefined).size, 0);
  });
});

describe('buildChangedFiles', () => {
  test('reports tracked files with numstat numbers and untracked ones with null', () => {
    const result = buildChangedFiles({
      statusOutput: ' M app.js\u0000A  staged.txt\u0000?? untracked.txt\u0000',
      numstatOutput: '1\t1\tapp.js\u00001\t0\tstaged.txt\u0000',
      hasCommits: true,
    });

    assert.deepEqual(result, {
      files: [
        { path: 'app.js', code: 'M', additions: 1, deletions: 1 },
        { path: 'staged.txt', code: 'A', additions: 1, deletions: 0 },
        { path: 'untracked.txt', code: '??', additions: null, deletions: null },
      ],
    });
  });

  test('binary files have null numbers', () => {
    const result = buildChangedFiles({
      statusOutput: ' M logo.png\u0000',
      numstatOutput: '-\t-\tlogo.png\u0000',
      hasCommits: true,
    });

    assert.deepEqual(result.files, [{ path: 'logo.png', code: 'M', additions: null, deletions: null }]);
  });

  test('a repo without commits reports every untracked file with null numbers', () => {
    const result = buildChangedFiles({
      statusOutput: '?? README.md\u0000?? catatan/awal.txt\u0000',
      numstatOutput: '',
      hasCommits: false,
    });

    assert.deepEqual(result.files, [
      { path: 'README.md', code: '??', additions: null, deletions: null },
      { path: 'catatan/awal.txt', code: '??', additions: null, deletions: null },
    ]);
  });

  test('a tracked file missing from numstat keeps null numbers instead of inventing zeroes', () => {
    const result = buildChangedFiles({
      statusOutput: 'R  baru.txt\u0000lama.txt\u0000',
      numstatOutput: '',
      hasCommits: true,
    });

    assert.deepEqual(result.files, [{ path: 'baru.txt', code: 'R', additions: null, deletions: null }]);
  });

  test('a clean repo answers an empty list', () => {
    assert.deepEqual(buildChangedFiles({ statusOutput: '', numstatOutput: '', hasCommits: true }), { files: [] });
  });
});
