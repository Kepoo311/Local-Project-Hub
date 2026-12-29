import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CODE_VARIANTS,
  MAX_PATH_CHARS,
  changesErrorText,
  changesSignature,
  codeBoxClass,
  codeVariant,
  diffParts,
  needsChangesFetch,
  truncateMiddle,
} from '../src/lib/gitChanges.js';

// DESIGN.md > Panel detail: Git (Changed Files, ticket 02): the code box
// colours, the `+42 -8` / `untracked` numbers, the middle-truncated path and
// the refetch rule are pure, so they are pinned here without React.

const files = [
  { path: 'internal/middleware/ratelimit.go', code: 'M', additions: 42, deletions: 8 },
  { path: 'internal/middleware/ratelimit_test.go', code: 'A', additions: 118, deletions: 0 },
  { path: 'scripts/bench_redis.sh', code: '??', additions: null, deletions: null },
  { path: 'old/thing.go', code: 'D', additions: 0, deletions: 12 },
  { path: 'renamed.go', code: 'R', additions: 0, deletions: 0 },
  { path: 'conflict.go', code: 'U', additions: 3, deletions: 1 },
];

describe('code box colours (DESIGN.md > Panel detail: Git)', () => {
  test('M and R are warning, A is success, D and U are danger, ?? is neutral', () => {
    assert.equal(codeVariant('M'), 'warning');
    assert.equal(codeVariant('R'), 'warning');
    assert.equal(codeVariant('A'), 'success');
    assert.equal(codeVariant('D'), 'danger');
    assert.equal(codeVariant('U'), 'danger');
    assert.equal(codeVariant('??'), 'neutral');
  });

  test('an unknown code falls back to neutral instead of crashing', () => {
    assert.equal(codeVariant('Z'), 'neutral');
    assert.equal(codeVariant(undefined), 'neutral');
    assert.equal(codeVariant(null), 'neutral');
  });

  test('every pair carries the tint background and the 30% border of DESIGN.md', () => {
    assert.match(codeBoxClass('M'), /bg-warning-tint/);
    assert.match(codeBoxClass('M'), /text-warning/);
    assert.match(codeBoxClass('M'), /border-warning\/30/);
    assert.match(codeBoxClass('A'), /bg-success-tint/);
    assert.match(codeBoxClass('A'), /text-success/);
    assert.match(codeBoxClass('A'), /border-success\/30/);
    assert.match(codeBoxClass('D'), /bg-danger-tint/);
    assert.match(codeBoxClass('D'), /text-danger/);
    assert.match(codeBoxClass('D'), /border-danger\/30/);
    assert.match(codeBoxClass('??'), /bg-surface-hover/);
    assert.match(codeBoxClass('??'), /text-muted/);
    assert.match(codeBoxClass('??'), /border-border-default/);
  });

  test('the six codes are the only variants the table names', () => {
    assert.deepEqual(Object.keys(CODE_VARIANTS).sort(), ['??', 'A', 'D', 'M', 'R', 'U']);
  });
});

describe('the numbers next to a file', () => {
  test('a tracked file prints +N and -M from its numbers', () => {
    assert.deepEqual(diffParts(files[0]), [
      { kind: 'added', text: '+42' },
      { kind: 'removed', text: '-8' },
    ]);
    assert.deepEqual(diffParts(files[1]), [
      { kind: 'added', text: '+118' },
      { kind: 'removed', text: '-0' },
    ]);
  });

  test('an untracked, binary or no-commit file prints untracked', () => {
    assert.deepEqual(diffParts({ path: 'a', code: '??', additions: null, deletions: null }), [
      { kind: 'untracked', text: 'untracked' },
    ]);
    assert.deepEqual(diffParts({ path: 'logo.png', code: 'M', additions: null, deletions: null }), [
      { kind: 'untracked', text: 'untracked' },
    ]);
    assert.deepEqual(diffParts({ path: 'x', code: 'A', additions: null, deletions: null }), [
      { kind: 'untracked', text: 'untracked' },
    ]);
  });

  test('diffParts splits the additions and deletions so each can carry its colour', () => {
    assert.deepEqual(diffParts(files[0]), [
      { kind: 'added', text: '+42' },
      { kind: 'removed', text: '-8' },
    ]);
    assert.deepEqual(diffParts(files[2]), [{ kind: 'untracked', text: 'untracked' }]);
    assert.deepEqual(diffParts({ code: 'M', additions: null, deletions: null }), [
      { kind: 'untracked', text: 'untracked' },
    ]);
  });

  test('a zero on one side is still printed', () => {
    assert.deepEqual(diffParts({ code: 'A', additions: 3, deletions: 0 }), [
      { kind: 'added', text: '+3' },
      { kind: 'removed', text: '-0' },
    ]);
    assert.deepEqual(diffParts({ code: 'D', additions: 0, deletions: 4 }), [
      { kind: 'added', text: '+0' },
      { kind: 'removed', text: '-4' },
    ]);
  });
});

describe('truncateMiddle', () => {
  test('a path that fits is untouched', () => {
    assert.equal(truncateMiddle('app.js'), 'app.js');
    assert.equal(truncateMiddle('internal/middleware/ratelimit.go', 40), 'internal/middleware/ratelimit.go');
  });

  test('a long path keeps its head and, more importantly, its file name', () => {
    const short = truncateMiddle('very/deeply/nested/folder/structure/with/a/long/ComponentName.test.jsx', 40);

    assert.ok(short.length <= 40, `got ${short.length} chars: ${short}`);
    assert.ok(short.includes('…'), 'the middle must be marked');
    assert.ok(short.startsWith('very/'), short);
    assert.ok(short.endsWith('ComponentName.test.jsx'), `file name must survive: ${short}`);
  });

  test('the default budget is MAX_PATH_CHARS', () => {
    const long = `${'a'.repeat(200)}.js`;
    assert.equal(truncateMiddle(long).length, MAX_PATH_CHARS);
    assert.ok(truncateMiddle(long).endsWith('.js'));
  });

  test('a non-string answers an empty string', () => {
    assert.equal(truncateMiddle(null), '');
    assert.equal(truncateMiddle(undefined), '');
  });

  test('a path with non-ASCII names is cut on code units but keeps the ending', () => {
    const value = `folder/ünïcode-ファイル/nama-panjang-sekali-ファイル.txt`;
    const short = truncateMiddle(value, 30);

    assert.ok(short.length <= 30);
    assert.ok(short.endsWith('ファイル.txt'), short);
  });
});

describe('the error line inside the section', () => {
  test('is the same CODE: message as a toast, so both read alike', () => {
    assert.equal(changesErrorText({ code: 'GIT_FAILED', message: 'Git could not read this repository.' }), 'GIT_FAILED: Git could not read this repository.');
  });

  test('an error without a code still reads as a sentence', () => {
    assert.equal(changesErrorText(new Error('Network down')), 'REQUEST_FAILED: Network down');
    assert.equal(changesErrorText(null), 'REQUEST_FAILED: Something went wrong. Please try again.');
  });
});

describe('when the list has to be fetched again', () => {
  const project = {
    path: 'C:\\Projects\\repo-a',
    type: 'git',
    error: null,
    git: { changedCount: 3, hasCommits: true, lastCommit: { hash: 'abc1234' } },
  };

  test('a signature exists only for a readable Git project', () => {
    assert.equal(changesSignature(null, '2026-01-01T00:00:00.000Z'), null);
    assert.equal(changesSignature({ ...project, type: 'local', git: null }, '2026-01-01T00:00:00.000Z'), null);
    assert.equal(changesSignature({ ...project, error: { code: 'GIT_FAILED', message: 'x' } }, '2026-01-01T00:00:00.000Z'), null);
    assert.equal(changesSignature({ ...project, git: null }, '2026-01-01T00:00:00.000Z'), null);
    assert.equal(typeof changesSignature(project, '2026-01-01T00:00:00.000Z'), 'string');
  });

  test('the signature is stable across a metadata-only row swap', () => {
    const first = changesSignature(project, '2026-01-01T00:00:00.000Z');
    const pinned = { ...project, pinned: true, note: 'x', tags: ['a'] };

    assert.equal(changesSignature(pinned, '2026-01-01T00:00:00.000Z'), first);
  });

  test('a changedCount, a new lastCommit hash or a refreshed scan changes the signature', () => {
    const base = changesSignature(project, '2026-01-01T00:00:00.000Z');
    const countChanged = changesSignature({ ...project, git: { ...project.git, changedCount: 2 } }, '2026-01-01T00:00:00.000Z');
    const hashChanged = changesSignature(
      { ...project, git: { ...project.git, lastCommit: { hash: 'def5678' } } },
      '2026-01-01T00:00:00.000Z',
    );
    const rescanned = changesSignature(project, '2026-01-01T00:05:00.000Z');
    const noCommit = changesSignature(
      { ...project, git: { ...project.git, hasCommits: false, lastCommit: null } },
      '2026-01-01T00:00:00.000Z',
    );

    assert.notEqual(countChanged, base);
    assert.notEqual(hashChanged, base);
    assert.notEqual(rescanned, base);
    assert.notEqual(noCommit, base);
  });

  test('a path in another letter case is the same signature', () => {
    const base = changesSignature(project, 'scan');
    const otherCase = changesSignature({ ...project, path: 'c:/projects/REPO-A/' }, 'scan');

    assert.equal(otherCase, base);
  });

  test('needsChangesFetch is true for a new signature and false once it is loaded or loading', () => {
    const signature = changesSignature(project, 'scan');

    assert.equal(needsChangesFetch(undefined, signature), true);
    assert.equal(needsChangesFetch({ status: 'ready', signature: 'other' }, signature), true);
    assert.equal(needsChangesFetch({ status: 'error', signature: 'other' }, signature), true);
    assert.equal(needsChangesFetch({ status: 'loading', signature }, signature), false);
    assert.equal(needsChangesFetch({ status: 'ready', signature }, signature), false);
    assert.equal(needsChangesFetch({ status: 'error', signature }, signature), false);
  });

  test('nothing to fetch when there is no signature', () => {
    assert.equal(needsChangesFetch(undefined, null), false);
    assert.equal(needsChangesFetch({ status: 'ready', signature: 'x' }, null), false);
  });
});
