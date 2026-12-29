import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CONVERT_TO_GIT_HINT,
  DRAWER_MAX_WIDTH,
  DRAWER_MIN_WIDTH,
  DESKTOP_MIN_WIDTH,
  MAX_NOTE_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  NOTE_SAVE_DELAY_MS,
  canConvertToGit,
  hasUnsavedNote,
  isDrawerWidth,
  noteDraft,
  panelKind,
  removeTag,
  tagDraft,
  tagsAtLimit,
  updatedLabel,
} from '../src/lib/localDetail.js';

// The Local detail panel (DESIGN.md > Panel detail: Local) is React, but its
// rules are plain functions so they can be tested without a DOM: the tags and
// note editors are reused by the Git panel in phase 3 and must reject the same
// values the server rejects (TECH_SPEC §4.2, §8.2).

function local(overrides = {}) {
  return {
    path: 'C:\\proj\\tugas',
    name: 'tugas',
    type: 'local',
    source: 'scan',
    stack: 'PHP',
    lastActivity: '2026-01-31T08:00:00.000Z',
    pinned: false,
    tags: [],
    note: '',
    git: null,
    local: { status: 'In Progress', fileCount: 12, fileCountCapped: false },
    error: null,
    ...overrides,
  };
}

describe('limits', () => {
  test('match TECH_SPEC §4.2 and the 600 ms autosave from DESIGN.md', () => {
    assert.equal(MAX_TAGS, 10);
    assert.equal(MAX_TAG_LENGTH, 24);
    assert.equal(MAX_NOTE_LENGTH, 2000);
    assert.equal(NOTE_SAVE_DELAY_MS, 600);
  });
});

describe('tagDraft', () => {
  test('trims and lowercases the new tag and appends it', () => {
    const result = tagDraft(['kuliah'], '  PHP  ');

    assert.equal(result.error, null);
    assert.deepEqual(result.tags, ['kuliah', 'php']);
  });

  test('accepts a missing tag list as an empty one', () => {
    assert.deepEqual(tagDraft(undefined, 'Php').tags, ['php']);
    assert.deepEqual(tagDraft(null, 'Php').tags, ['php']);
  });

  test('rejects an empty or blank tag and leaves the list unchanged', () => {
    const tags = ['kuliah'];

    for (const input of ['', '   ', null, undefined, 42]) {
      const result = tagDraft(tags, input);

      assert.equal(typeof result.error, 'string');
      assert.ok(result.error.length > 0);
      assert.deepEqual(result.tags, tags);
    }
  });

  test('rejects a duplicate, ignoring letter case', () => {
    const tags = ['kuliah'];

    for (const input of ['kuliah', 'Kuliah', '  KULIAH ']) {
      const result = tagDraft(tags, input);

      assert.match(result.error, /already/i);
      assert.deepEqual(result.tags, tags);
    }
  });

  test('rejects a tag longer than 24 characters and accepts exactly 24', () => {
    const tags = [];

    const tooLong = tagDraft(tags, 'x'.repeat(25));
    assert.match(tooLong.error, /24/);
    assert.deepEqual(tooLong.tags, tags);

    const exact = tagDraft(tags, 'x'.repeat(24));
    assert.equal(exact.error, null);
    assert.deepEqual(exact.tags, ['x'.repeat(24)]);
  });

  test('accepts the tenth tag and rejects the eleventh', () => {
    const nine = Array.from({ length: 9 }, (_, index) => `tag-${index}`);

    const tenth = tagDraft(nine, 'tag-9');
    assert.equal(tenth.error, null);
    assert.equal(tenth.tags.length, 10);

    const eleventh = tagDraft(tenth.tags, 'tag-10');
    assert.match(eleventh.error, /10/);
    assert.deepEqual(eleventh.tags, tenth.tags);
    assert.equal(eleventh.tags.length, 10);
  });

  test('the returned list is a new array so a failed add cannot mutate the saved tags', () => {
    const tags = ['kuliah'];
    const result = tagDraft(tags, '');

    assert.notEqual(result.tags, tags);
  });
});

describe('tagsAtLimit', () => {
  test('is true from the tenth tag on, total on missing input', () => {
    assert.equal(tagsAtLimit([]), false);
    assert.equal(tagsAtLimit(Array.from({ length: 9 }, (_, index) => `t${index}`)), false);
    assert.equal(tagsAtLimit(Array.from({ length: 10 }, (_, index) => `t${index}`)), true);
    assert.equal(tagsAtLimit(undefined), false);
    assert.equal(tagsAtLimit(null), false);
  });
});

describe('removeTag', () => {
  test('removes the named tag and ignores letter case', () => {
    assert.deepEqual(removeTag(['kuliah', 'php', 'tugas'], 'php'), ['kuliah', 'tugas']);
    assert.deepEqual(removeTag(['Kuliah', 'php'], 'kuliah'), ['php']);
  });

  test('returns an equal list when the tag is not there', () => {
    assert.deepEqual(removeTag(['kuliah'], 'nope'), ['kuliah']);
    assert.deepEqual(removeTag(undefined, 'kuliah'), []);
    assert.deepEqual(removeTag(null, 'kuliah'), []);
  });

  test('returns a new array, never the one passed in', () => {
    const tags = ['kuliah'];
    const next = removeTag(tags, 'nope');

    assert.notEqual(next, tags);
    assert.deepEqual(tags, ['kuliah']);
  });
});

describe('noteDraft', () => {
  test('accepts a note of exactly 2000 characters', () => {
    const value = 'n'.repeat(2000);
    const result = noteDraft('', value);

    assert.equal(result.error, null);
    assert.equal(result.note, value);
  });

  test('rejects a note of 2001 characters so the editor never sends a value the server refuses', () => {
    const value = 'n'.repeat(2001);
    const result = noteDraft('', value);

    assert.match(result.error, /2000/);
    assert.equal(result.note, value);
  });

  test('respects a custom limit', () => {
    assert.equal(noteDraft('', 'abcd', 4).error, null);
    assert.match(noteDraft('', 'abcde', 4).error, /4/);
  });

  test('a missing or non-string value falls back to the saved note', () => {
    assert.equal(noteDraft('lama', undefined).note, 'lama');
    assert.equal(noteDraft('lama', null).note, 'lama');
    assert.equal(noteDraft(undefined, undefined).note, '');
    assert.equal(noteDraft(null, 42).note, '');
  });

  test('an empty note is valid, because the note can be cleared', () => {
    assert.equal(noteDraft('lama', '').error, null);
    assert.equal(noteDraft('lama', '').note, '');
  });
});

describe('hasUnsavedNote', () => {
  test('compares the saved and the drafted text', () => {
    assert.equal(hasUnsavedNote('', ''), false);
    assert.equal(hasUnsavedNote('lama', 'lama'), false);
    assert.equal(hasUnsavedNote('lama', 'baru'), true);
    assert.equal(hasUnsavedNote('lama', ''), true);
  });

  test('treats a missing value as an empty note', () => {
    assert.equal(hasUnsavedNote(undefined, ''), false);
    assert.equal(hasUnsavedNote(null, ''), false);
    assert.equal(hasUnsavedNote(undefined, 'baru'), true);
    assert.equal(hasUnsavedNote('lama', undefined), true);
  });
});

describe('canConvertToGit', () => {
  test('is true for a Local folder without a git block', () => {
    assert.equal(canConvertToGit(local()), true);
    assert.equal(canConvertToGit(local({ source: 'manual' })), true);
  });

  test('is false for a Git repo, a failed read, or a missing project', () => {
    assert.equal(canConvertToGit(local({ type: 'git', git: { branch: 'main' } })), false);
    assert.equal(canConvertToGit(local({ error: { code: 'PATH_NOT_FOUND', message: 'gone' } })), false);
    assert.equal(canConvertToGit(local({ type: 'git' })), false);
    assert.equal(canConvertToGit(null), false);
    assert.equal(canConvertToGit(undefined), false);
  });

  test('the tooltip describes the action instead of deferring it to a later phase', () => {
    assert.equal(CONVERT_TO_GIT_HINT.includes('later phase'), false);
    assert.match(CONVERT_TO_GIT_HINT, /git/i);
  });
});

describe('panelKind', () => {
  test('a Local project is local, a Git project is git, whatever else is missing', () => {
    assert.equal(panelKind(local()), 'local');
    assert.equal(panelKind(local({ git: { branch: 'main' } })), 'local');
    assert.equal(panelKind(local({ type: 'git', git: { branch: 'main' } })), 'git');
    assert.equal(panelKind(local({ type: 'git', git: null })), 'git');
    assert.equal(panelKind(null), null);
    assert.equal(panelKind(undefined), null);
  });
});

describe('updatedLabel', () => {
  const now = Date.parse('2026-01-31T10:00:00.000Z');

  test('reads Updated <relative time>', () => {
    assert.equal(updatedLabel(local({ lastActivity: '2026-01-31T08:00:00.000Z' }), now), 'Updated 2h ago');
    assert.equal(updatedLabel(local({ lastActivity: '2026-01-31T09:59:40.000Z' }), now), 'Updated just now');
  });

  test('a missing or unparsable date never becomes just now', () => {
    assert.equal(updatedLabel(local({ lastActivity: null }), now), 'Updated at an unknown time');
    assert.equal(updatedLabel(local({ lastActivity: 'not-a-date' }), now), 'Updated at an unknown time');
    assert.equal(updatedLabel(null, now), 'Updated at an unknown time');
  });
});

describe('isDrawerWidth', () => {
  test('the drawer is used from 768px up to 1023px', () => {
    assert.equal(isDrawerWidth(DRAWER_MIN_WIDTH), true);
    assert.equal(isDrawerWidth(900), true);
    assert.equal(isDrawerWidth(DRAWER_MAX_WIDTH), true);
    assert.equal(isDrawerWidth(767), false);
    assert.equal(isDrawerWidth(DESKTOP_MIN_WIDTH), false);
    assert.equal(isDrawerWidth(1280), false);
  });

  test('matches the DESIGN.md breakpoints and is total on garbage', () => {
    assert.equal(DRAWER_MIN_WIDTH, 768);
    assert.equal(DRAWER_MAX_WIDTH, 1023);
    assert.equal(DESKTOP_MIN_WIDTH, 1024);
    assert.equal(isDrawerWidth(undefined), false);
    assert.equal(isDrawerWidth(null), false);
    assert.equal(isDrawerWidth('900'), false);
  });
});
