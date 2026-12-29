import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  DEFAULT_LOCAL_STATUS,
  LOCAL_STATUSES,
  badgeClasses,
  localStatusBadgeClasses,
  localStatusValue,
  localStatusVariant,
} from '../src/lib/badges.js';

// DESIGN.md > Status: the Local dropdown is a badge-shaped chip with four
// statuses, each with the colour the document gives it.
describe('LOCAL_STATUSES', () => {
  test('lists the four statuses in DESIGN.md order', () => {
    assert.deepEqual(LOCAL_STATUSES, ['In Progress', 'Review', 'Done', 'Archive']);
    assert.equal(DEFAULT_LOCAL_STATUS, 'In Progress');
  });
});

describe('localStatusVariant', () => {
  test('maps each status to the DESIGN.md colour variant', () => {
    assert.equal(localStatusVariant('In Progress'), 'modified');
    assert.equal(localStatusVariant('Review'), 'ahead');
    assert.equal(localStatusVariant('Done'), 'clean');
    assert.equal(localStatusVariant('Archive'), 'neutral');
  });

  test('an unknown or missing status falls back to In Progress', () => {
    assert.equal(localStatusVariant('Selesai'), 'modified');
    assert.equal(localStatusVariant(undefined), 'modified');
    assert.equal(localStatusVariant('toString'), 'modified');
  });
});

describe('localStatusValue', () => {
  test('reads the status the dropdown should show for a Local project', () => {
    assert.equal(localStatusValue({ local: { status: 'Done' } }), 'Done');
    assert.equal(localStatusValue({ local: { status: 'Review' } }), 'Review');
  });

  test('a missing or unknown status shows the default, which is also a valid option', () => {
    assert.equal(localStatusValue({ local: null }), 'In Progress');
    assert.equal(localStatusValue({}), 'In Progress');
    assert.equal(localStatusValue(null), 'In Progress');
    assert.equal(localStatusValue({ local: { status: 'Selesai' } }), 'In Progress');
  });
});

describe('badgeClasses', () => {
  test('every Local status variant resolves to the same classes StatusBadge uses', () => {
    assert.equal(badgeClasses('modified'), 'border-warning/30 bg-warning-tint text-warning');
    assert.equal(badgeClasses('ahead'), 'border-link/30 bg-link-tint text-link');
    assert.equal(badgeClasses('clean'), 'border-success/30 bg-success-tint text-success');
    assert.equal(badgeClasses('neutral'), 'border-border-default bg-surface-hover text-muted');
  });

  test('an unknown variant falls back to neutral instead of producing a classless chip', () => {
    assert.equal(badgeClasses('nope'), badgeClasses('neutral'));
    assert.equal(badgeClasses(undefined), badgeClasses('neutral'));
  });

  test('localStatusBadgeClasses follows the status colour', () => {
    assert.equal(localStatusBadgeClasses('Review'), badgeClasses('ahead'));
    assert.equal(localStatusBadgeClasses('Done'), badgeClasses('clean'));
    assert.equal(localStatusBadgeClasses('Selesai'), badgeClasses('modified'));
  });
});
