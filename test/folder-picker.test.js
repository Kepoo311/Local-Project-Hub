import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { addRootToConfig, buildTrail, pathKey, watchedKinds, watchedRootCount } from '../src/lib/folders.js';

// Expected values come from DESIGN.md (the `C: › laragon › www` trail) and
// TECH_SPEC §5.1 (the two toggles map to gitRoots and localRoots), not from the
// code under test.
describe('location trail', () => {
  test('splits a Windows path into clickable steps', () => {
    const trail = buildTrail('C:\\laragon\\www');

    assert.deepEqual(
      trail.map((step) => step.label),
      ['C:', 'laragon', 'www'],
    );
    assert.deepEqual(
      trail.map((step) => step.path),
      ['C:\\', 'C:\\laragon', 'C:\\laragon\\www'],
    );
  });

  test('a single segment is its own trail', () => {
    assert.deepEqual(buildTrail('C:\\'), [{ label: 'C:', path: 'C:\\' }]);
  });

  test('no folder means no trail', () => {
    assert.deepEqual(buildTrail(null), []);
    assert.deepEqual(buildTrail(''), []);
  });
});

describe('Already watched', () => {
  const config = {
    gitRoots: ['C:\\Projects\\Web'],
    localRoots: ['C:\\Projects\\Docs'],
  };

  test('reports which list holds a watched folder', () => {
    assert.deepEqual(watchedKinds(config, 'C:\\Projects\\Web'), { git: true, local: false });
    assert.deepEqual(watchedKinds(config, 'C:\\Projects\\Docs'), { git: false, local: true });
  });

  test('is case-insensitive, because Windows paths are', () => {
    assert.deepEqual(watchedKinds(config, 'c:\\projects\\web'), { git: true, local: false });
  });

  test('ignores a trailing separator', () => {
    assert.ok(watchedKinds(config, 'C:\\Projects\\Web\\'));
  });

  test('is null for a folder that is not watched', () => {
    assert.equal(watchedKinds(config, 'C:\\Elsewhere'), null);
    assert.equal(watchedKinds(null, 'C:\\Projects\\Web'), null);
  });
});

describe('mapping the two toggles to the two lists', () => {
  const empty = { gitRoots: [], localRoots: [] };

  test('Git repos inside and Non-Git folders both add the folder', () => {
    const next = addRootToConfig(empty, 'C:\\New', { git: true, local: true });

    assert.deepEqual(next.gitRoots, ['C:\\New']);
    assert.deepEqual(next.localRoots, ['C:\\New']);
  });

  test('Git repos inside alone writes only gitRoots', () => {
    const next = addRootToConfig(empty, 'C:\\New', { git: true, local: false });

    assert.deepEqual(next.gitRoots, ['C:\\New']);
    assert.deepEqual(next.localRoots, []);
  });

  test('Non-Git folders alone writes only localRoots', () => {
    const next = addRootToConfig(empty, 'C:\\New', { git: false, local: true });

    assert.deepEqual(next.gitRoots, []);
    assert.deepEqual(next.localRoots, ['C:\\New']);
  });

  test('adding the same folder twice does not duplicate it', () => {
    const once = addRootToConfig(empty, 'C:\\New', { git: true, local: true });
    const twice = addRootToConfig(once, 'c:\\new', { git: true, local: true });

    assert.deepEqual(twice.gitRoots, ['C:\\New'], 'the first spelling is kept');
    assert.deepEqual(twice.localRoots, ['C:\\New']);
  });

  test('keeps the folders that were already there', () => {
    const next = addRootToConfig(
      { gitRoots: ['C:\\Old'], localRoots: ['C:\\OldLocal'] },
      'C:\\New',
      { git: true, local: true },
    );

    assert.deepEqual(next.gitRoots, ['C:\\Old', 'C:\\New']);
    assert.deepEqual(next.localRoots, ['C:\\OldLocal', 'C:\\New']);
  });

  test('does not mutate the config it was given', () => {
    const original = { gitRoots: ['C:\\Old'], localRoots: [] };
    addRootToConfig(original, 'C:\\New', { git: true, local: true });

    assert.deepEqual(original.gitRoots, ['C:\\Old']);
    assert.deepEqual(original.localRoots, []);
  });
});

describe('the first-run screen', () => {
  test('counts both lists, so any watched folder hides the empty state', () => {
    assert.equal(watchedRootCount(null), 0);
    assert.equal(watchedRootCount({ gitRoots: [], localRoots: [] }), 0);
    assert.equal(watchedRootCount({ gitRoots: ['C:\\A'], localRoots: [] }), 1);
    assert.equal(watchedRootCount({ gitRoots: ['C:\\A'], localRoots: ['C:\\B'] }), 2);
  });
});

describe('path comparison', () => {
  test('lowercases, unifies separators and drops a trailing one', () => {
    // The frontend cannot call path.resolve, so the separator fold happens here;
    // mixed spellings of one folder must land on one key (TECH_SPEC §4.3).
    assert.equal(pathKey('C:\\Laragon\\WWW\\'), 'c:/laragon/www');
    assert.equal(pathKey('C:\\Laragon\\WWW'), 'c:/laragon/www');
    assert.equal(pathKey('C:/Laragon/WWW'), 'c:/laragon/www');
    assert.equal(pathKey('C:\\'), 'c:');
  });
});
