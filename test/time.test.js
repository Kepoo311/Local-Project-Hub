import assert from 'node:assert/strict';
import { test } from 'node:test';

import { relativeTime } from '../src/lib/time.js';

// DESIGN.md writes times compactly: `14m ago`, `2h ago`, `3d ago`.
const NOW = Date.parse('2026-01-31T12:00:00.000Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test('minutes, hours and days are the only units shown', () => {
  assert.equal(relativeTime(ago(14 * MINUTE), NOW), '14m ago');
  assert.equal(relativeTime(ago(2 * HOUR), NOW), '2h ago');
  assert.equal(relativeTime(ago(3 * DAY), NOW), '3d ago');
  assert.equal(relativeTime(ago(40 * DAY), NOW), '40d ago');
});

test('anything under a minute reads just now, and a future date is not negative', () => {
  assert.equal(relativeTime(ago(0), NOW), 'just now');
  assert.equal(relativeTime(ago(59 * 1000), NOW), 'just now');
  // Clock skew between a commit and the browser must not produce "-1m ago".
  assert.equal(relativeTime(ago(-5 * MINUTE), NOW), 'just now');
});

test('a missing or unparsable date is null so the caller picks its own text', () => {
  assert.equal(relativeTime(null, NOW), null);
  assert.equal(relativeTime(undefined, NOW), null);
  assert.equal(relativeTime('not a date', NOW), null);
});
