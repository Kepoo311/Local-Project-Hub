import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SUCCESS_TTL_MS,
  addToast,
  dismissToast,
  failureMessage,
  pruneToasts,
  reduceToasts,
  toastAction,
} from '../src/lib/toasts.js';

// DESIGN.md > Keadaan: `Toast sukses hilang setelah 4 detik. Toast error tetap
// ada sampai ditutup.` The machine is pure: every function takes `now` so the
// four seconds can be tested without waiting for them.
// Paths are synthetic: no test may name a real folder of the user.

const success = (id, now) => ({ id, kind: 'success', message: 'Saved.', now });

test('a success toast expires after exactly four seconds', () => {
  const toasts = addToast([], success('s1', 1000));

  assert.equal(SUCCESS_TTL_MS, 4000);
  assert.equal(pruneToasts(toasts, 1000 + 3999).length, 1);
  assert.equal(pruneToasts(toasts, 1000 + 4000).length, 0);
});

test('an error toast is still there an hour later', () => {
  const toasts = addToast([], { id: 'e1', kind: 'error', message: 'Scan failed.', now: 1000 });

  assert.equal(pruneToasts(toasts, 1000 + 60 * 60 * 1000).length, 1);
});

test('dismissing removes that toast and leaves the others alone', () => {
  const toasts = addToast(addToast([], success('s1', 0)), { id: 'e1', kind: 'error', message: 'Boom.', now: 0 });

  assert.deepEqual(dismissToast(toasts, 's1').map((toast) => toast.id), ['e1']);
});

test('dismissing an id that is not there changes nothing', () => {
  const toasts = addToast([], success('s1', 0));

  assert.equal(dismissToast(toasts, 'nope').length, 1);
});

test('adding a toast never edits the list it was given', () => {
  const before = addToast([], success('s1', 0));
  const after = addToast(before, success('s2', 0));

  assert.equal(before.length, 1);
  assert.equal(after.length, 2);
});

test('a failure without a code or message still reads as a sentence', () => {
  // A network failure has no envelope from TECH_SPEC §8.2, so the toast must
  // not render `undefined: undefined`.
  assert.equal(failureMessage({ code: 'GIT_TIMEOUT', message: 'Git did not answer.' }), 'GIT_TIMEOUT: Git did not answer.');
  assert.equal(failureMessage(new Error('')), 'REQUEST_FAILED: Something went wrong. Please try again.');
  assert.equal(failureMessage(null), 'REQUEST_FAILED: Something went wrong. Please try again.');
});

test('the reducer applies dismiss and prune and ignores anything else', () => {
  const toasts = addToast(addToast([], success('s1', 0)), { id: 'e1', kind: 'error', message: 'Boom.', now: 0 });

  assert.deepEqual(reduceToasts(toasts, { type: 'dismiss', id: 'e1' }).map((toast) => toast.id), ['s1']);
  assert.deepEqual(reduceToasts(toasts, { type: 'prune', now: 10_000 }).map((toast) => toast.id), ['e1']);
  assert.equal(reduceToasts(toasts, { type: 'other' }).length, 2);
});

// DESIGN.md > Keadaan: `Hide` and `Remove from List` show a toast with an `Undo`
// button, and a success toast still expires after four seconds either way.
const withAction = (id, now) => ({
  ...success(id, now),
  action: { label: 'Undo', onSelect: () => {} },
});

test('a success toast with an action still expires after four seconds', () => {
  const toasts = addToast([], withAction('s1', 1000));

  assert.equal(pruneToasts(toasts, 1000 + 3999).length, 1);
  assert.equal(pruneToasts(toasts, 1000 + 4000).length, 0);
});

test('the action action removes the toast and leaves the others alone', () => {
  const toasts = addToast(addToast([], withAction('s1', 0)), { id: 'e1', kind: 'error', message: 'Boom.', now: 0 });

  assert.deepEqual(reduceToasts(toasts, { type: 'action', id: 's1' }).map((toast) => toast.id), ['e1']);
  assert.equal(reduceToasts(toasts, { type: 'action', id: 'nope' }).length, 2);
});

test('toastAction returns the action of that toast and null when there is none', () => {
  const toasts = addToast(addToast([], withAction('s1', 0)), { id: 'e1', kind: 'error', message: 'Boom.', now: 0 });

  assert.equal(typeof toastAction(toasts, 's1')?.onSelect, 'function');
  assert.equal(toastAction(toasts, 's1')?.label, 'Undo');
  assert.equal(toastAction(toasts, 'e1'), null);
  assert.equal(toastAction(toasts, 'nope'), null);
});
