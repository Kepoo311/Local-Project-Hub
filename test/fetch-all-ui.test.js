import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  FETCH_ALL_LABELS,
  applyFetchAllResults,
  fetchAllButtonState,
  fetchAllToast,
} from '../src/lib/fetchAll.js';

// Pure rules for the `Fetch All` button and its toast summary (DESIGN.md >
// Top bar and > Keadaan, ticket 03). The wording is from the ticket 03 notes:
// all succeeded is `N repos fetched.`; any failure names the count that worked
// and the repos that did not, e.g. `Fetched 6 of 8 repos. Failed: repo-a, repo-b.`

const projects = [
  { path: 'C:/fixtures/repo-a', name: 'repo-a', type: 'git' },
  { path: 'C:/fixtures/repo-b', name: 'repo-b', type: 'git' },
  { path: 'C:/fixtures/unnamed', name: '', type: 'git' },
];

const keyOf = (value) => String(value).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();

describe('fetchAllToast', () => {
  test('all repos succeeded answers a success toast with `N repos fetched.`', () => {
    const results = [
      { path: 'C:/fixtures/repo-a', ok: true },
      { path: 'C:/fixtures/repo-b', ok: true },
    ];

    assert.deepEqual(fetchAllToast(results, projects), { kind: 'success', message: '2 repos fetched.' });
  });

  test('a single repo succeeded uses the singular wording', () => {
    const results = [{ path: 'C:/fixtures/repo-a', ok: true }];

    assert.deepEqual(fetchAllToast(results, projects), { kind: 'success', message: '1 repo fetched.' });
  });

  test('a failure answers an error toast with the worked count and the failed repo names', () => {
    const results = [
      { path: 'C:/fixtures/repo-a', ok: true },
      { path: 'C:/fixtures/repo-b', ok: false, error: { code: 'GIT_AUTH_FAILED', message: 'x' } },
      { path: 'C:/fixtures/repo-a', ok: true },
      { path: 'C:/fixtures/unnamed', ok: false, error: { code: 'GIT_FAILED', message: 'x' } },
    ];

    assert.deepEqual(fetchAllToast(results, projects), {
      kind: 'error',
      message: 'Fetched 2 of 4 repos. Failed: repo-b, unnamed.',
    });
  });

  test('failed names are joined with a comma and a space in result order', () => {
    const results = [
      { path: 'C:/fixtures/repo-b', ok: false, error: { code: 'GIT_FAILED', message: 'x' } },
      { path: 'C:/fixtures/repo-a', ok: false, error: { code: 'GIT_TIMEOUT', message: 'x' } },
      { path: 'C:/fixtures/unnamed', ok: true },
    ];

    assert.deepEqual(fetchAllToast(results, projects), {
      kind: 'error',
      message: 'Fetched 1 of 3 repos. Failed: repo-b, repo-a.',
    });
  });

  test('a project without a name falls back to the folder name of its path', () => {
    const results = [
      { path: 'C:/fixtures/repo-a', ok: false, error: { code: 'GIT_FAILED', message: 'x' } },
      { path: 'C:\\fixtures\\no-name-project\\', ok: false, error: { code: 'GIT_FAILED', message: 'x' } },
    ];

    assert.deepEqual(fetchAllToast(results, projects), {
      kind: 'error',
      message: 'Fetched 0 of 2 repos. Failed: repo-a, no-name-project.',
    });
  });

  test('a result path that no project carries still gets a readable name', () => {
    const results = [{ path: 'C:/fixtures/ghost-repo', ok: false, error: { code: 'GIT_BUSY', message: 'x' } }];

    assert.deepEqual(fetchAllToast(results, projects), {
      kind: 'error',
      message: 'Fetched 0 of 1 repo. Failed: ghost-repo.',
    });
  });

  test('an empty result list is a success toast with 0 repos fetched.', () => {
    assert.deepEqual(fetchAllToast([], projects), { kind: 'success', message: '0 repos fetched.' });
  });
});

describe('fetchAllButtonState', () => {
  test('is disabled when there is no Git project, even when Local projects exist', () => {
    assert.deepEqual(fetchAllButtonState({ gitCount: 0, running: false }), {
      disabled: true,
      label: 'Fetch All',
    });
  });

  test('is enabled when at least one Git project is listed', () => {
    assert.deepEqual(fetchAllButtonState({ gitCount: 2, running: false }), {
      disabled: false,
      label: 'Fetch All',
    });
  });

  test('is disabled and says Fetching… while a fetch-all is running', () => {
    assert.deepEqual(fetchAllButtonState({ gitCount: 2, running: true }), {
      disabled: true,
      label: 'Fetching…',
    });
    assert.equal(FETCH_ALL_LABELS.fetching, 'Fetching…');
  });
});

describe('applyFetchAllResults', () => {
  const current = [
    { path: 'C:/fixtures/repo-a', name: 'repo-a', type: 'git', git: { behind: 0 } },
    { path: 'C:/fixtures/repo-b', name: 'repo-b', type: 'git', git: { behind: 0 } },
    { path: 'C:/fixtures/repo-c', name: 'repo-c', type: 'git', git: { behind: 0 } },
  ];

  test('swaps only the rows whose fetch succeeded and keeps the order', () => {
    const results = [
      { path: 'C:/fixtures/repo-a', ok: true },
      { path: 'C:/fixtures/repo-b', ok: false, error: { code: 'GIT_FAILED', message: 'x' } },
      { path: 'C:/fixtures/repo-c', ok: true },
    ];
    const serverItems = [
      { path: 'C:/fixtures/repo-a', name: 'repo-a', type: 'git', git: { behind: 2 } },
      { path: 'C:/fixtures/repo-c', name: 'repo-c', type: 'git', git: { behind: 1 } },
    ];

    const merged = applyFetchAllResults(current, results, serverItems);

    assert.deepEqual(merged, [
      serverItems[0],
      current[1],
      serverItems[1],
    ]);
    assert.equal(merged[1], current[1], 'the failed row keeps the exact old object');
  });

  test('matches paths case-insensitively and with any separator', () => {
    const results = [{ path: 'c:/FIXTURES/REPO-A/', ok: true }];
    const serverItems = [{ path: 'C:\\fixtures\\repo-a', name: 'repo-a', type: 'git', git: { behind: 3 } }];

    const merged = applyFetchAllResults(current, results, serverItems);

    assert.equal(keyOf(merged[0].path), keyOf(serverItems[0].path));
    assert.equal(merged[0].git.behind, 3);
    assert.equal(merged[1], current[1]);
  });

  test('a successful row the server answer does not carry stays as it was', () => {
    const results = [{ path: 'C:/fixtures/repo-a', ok: true }];

    const merged = applyFetchAllResults(current, results, []);

    assert.deepEqual(merged, current);
    assert.equal(merged[0], current[0]);
  });
});
