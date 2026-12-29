import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { showAgainPath } from '../src/lib/hiddenProjects.js';

// Ticket 06: 'daftar hidden diperbarui setelah Show Again'. The sequence lives
// in src/lib/hiddenProjects.js so the order and the two failure modes are
// tested here with fakes instead of through the modal.
function makeFakes({ patchError = null, refreshError = null } = {}) {
  const calls = [];

  return {
    calls,
    patch: async (target) => {
      calls.push(['patch', target]);
      if (patchError) throw patchError;
      return { project: { path: target } };
    },
    notify: () => {
      calls.push(['notify']);
    },
    refresh: async () => {
      calls.push(['refresh']);
      if (refreshError) throw refreshError;
      return { paths: [] };
    },
  };
}

const TARGET = 'C:\\Projects\\hidden-folder';

describe('showAgainPath', () => {
  test('a successful Show Again patches, then reloads the table, then re-reads the hidden list', async () => {
    const fakes = makeFakes();

    const result = await showAgainPath(TARGET, fakes);

    assert.deepEqual(result, { ok: true, error: null });
    assert.deepEqual(fakes.calls, [['patch', TARGET], ['notify'], ['refresh']]);
  });

  test('a refused patch answers ok false and neither reloads the table nor refreshes the list', async () => {
    const error = Object.assign(new Error('Unknown project. Rescan and try again.'), {
      code: 'PROJECT_NOT_FOUND',
      status: 404,
    });
    const fakes = makeFakes({ patchError: error });

    const result = await showAgainPath(TARGET, fakes);

    assert.equal(result.ok, false);
    assert.equal(result.error, error);
    assert.deepEqual(fakes.calls, [['patch', TARGET]]);
  });

  test('a failed list re-read after a successful patch still answers ok true, with the error, and the table was reloaded', async () => {
    const error = Object.assign(new Error('Request failed with status 500'), { code: 'INTERNAL_ERROR' });
    const fakes = makeFakes({ refreshError: error });

    const result = await showAgainPath(TARGET, fakes);

    assert.equal(result.ok, true);
    assert.equal(result.error, error);
    // notify ran before the refresh failed, because the write cannot be undone
    // by a failed re-read.
    assert.deepEqual(fakes.calls, [['patch', TARGET], ['notify'], ['refresh']]);
  });

  test('a missing notify callback is tolerated', async () => {
    const calls = [];
    const result = await showAgainPath(TARGET, {
      patch: async () => {
        calls.push('patch');
      },
      refresh: async () => {
        calls.push('refresh');
      },
    });

    assert.deepEqual(result, { ok: true, error: null });
    assert.deepEqual(calls, ['patch', 'refresh']);
  });
});
