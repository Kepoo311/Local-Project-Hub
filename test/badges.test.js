import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fileCountLabel, projectBadges, tagClasses, tagVariant, visibleTags } from '../src/lib/badges.js';

// The rows below are TECH_SPEC §6.2 verbatim, with the DESIGN.md component that
// renders each badge. The server sends facts; this is the one place that turns
// them into labels (TECH_SPEC §4.4).
function git(overrides = {}) {
  return {
    branch: 'main',
    detached: false,
    hasCommits: true,
    hasRemote: true,
    hasUpstream: true,
    changedCount: 0,
    ahead: 0,
    behind: 0,
    lastCommit: { hash: 'a4f9c12', author: 'Nama', message: 'fix login', date: '2026-01-31T08:00:00.000Z' },
    ...overrides,
  };
}

function project(overrides = {}) {
  return {
    path: 'C:\\proj',
    name: 'proj',
    type: 'git',
    source: 'scan',
    stack: null,
    lastActivity: null,
    pinned: false,
    tags: [],
    note: '',
    git: git(),
    local: null,
    error: null,
    ...overrides,
  };
}

const labels = (badges) => badges.map((b) => b.label);

test('a clean repo in sync shows Clean and nothing else', () => {
  const badges = projectBadges(project());

  assert.deepEqual(labels(badges), ['Clean']);
  assert.equal(badges[0].variant, 'clean');
});

test('changes show Modified (N) instead of Clean', () => {
  assert.deepEqual(labels(projectBadges(project({ git: git({ changedCount: 4 }) }))), ['Modified (4)']);
});

test('ahead and behind are added next to Modified, and Clean is hidden with them', () => {
  const badges = projectBadges(project({ git: git({ changedCount: 2, ahead: 3, behind: 1 }) }));

  assert.deepEqual(labels(badges), ['Modified (2)', 'Ahead 3', 'Behind 1']);
  assert.deepEqual(
    badges.map((b) => b.variant),
    ['modified', 'ahead', 'behind'],
  );
});

test('a clean repo that is ahead shows Ahead N only, without Clean', () => {
  assert.deepEqual(labels(projectBadges(project({ git: git({ ahead: 1 }) }))), ['Ahead 1']);
});

test('a repo with no remote shows No Remote next to Clean', () => {
  // §6.2 hides Clean only for ahead/behind, so a clean repo without a remote
  // keeps both badges.
  const badges = projectBadges(project({ git: git({ hasRemote: false, hasUpstream: false }) }));

  assert.deepEqual(labels(badges), ['Clean', 'No Remote']);
  assert.equal(badges[1].variant, 'neutral');
});

test('a modified repo with no remote shows both Modified and No Remote', () => {
  const badges = projectBadges(
    project({ git: git({ changedCount: 1, hasRemote: false, hasUpstream: false }) }),
  );

  assert.deepEqual(labels(badges), ['Modified (1)', 'No Remote']);
});

test('a project that failed to read shows Error alone', () => {
  const badges = projectBadges(
    project({ error: { code: 'GIT_FAILED', message: 'boom' }, git: git({ changedCount: 3 }) }),
  );

  assert.deepEqual(labels(badges), ['Error']);
  assert.equal(badges[0].variant, 'error');
});

test('a repo without commits and without a remote still gets a status', () => {
  // No commits means the working tree has untracked files, which is a change.
  const badges = projectBadges(
    project({
      git: git({ hasCommits: false, hasRemote: false, hasUpstream: false, changedCount: 1, lastCommit: null }),
    }),
  );

  assert.deepEqual(labels(badges), ['Modified (1)', 'No Remote']);
});

test('a local project never gets a Git badge', () => {
  const badges = projectBadges(project({ type: 'local', git: null, local: { status: 'Done', fileCount: 3, fileCountCapped: false } }));

  assert.deepEqual(
    badges.map((badge) => badge.key),
    ['local-status'],
  );
});

test('a local project shows its status as a badge-shaped chip, not a Git badge', () => {
  // DESIGN.md > Baris project: the Status column holds a dropdown-shaped chip
  // for a Local project, and its colour follows the status. The stack is the
  // Type / Branch column's job, so it never appears here.
  const badges = projectBadges(
    project({
      type: 'local',
      git: null,
      stack: 'PHP',
      local: { status: 'In Progress', fileCount: 12, fileCountCapped: false },
    }),
  );

  assert.deepEqual(badges, [{ key: 'local-status', label: 'In Progress', variant: 'modified' }]);
});

test('each Local status maps to the colour DESIGN.md gives it', () => {
  const variantFor = (status) =>
    projectBadges(project({ type: 'local', git: null, local: { status, fileCount: 0, fileCountCapped: false } }))[0].variant;

  assert.equal(variantFor('In Progress'), 'modified');
  assert.equal(variantFor('Review'), 'ahead');
  assert.equal(variantFor('Done'), 'clean');
  assert.equal(variantFor('Archive'), 'neutral');
});

test('a local project with an unknown status falls back to In Progress', () => {
  const badges = projectBadges(
    project({ type: 'local', git: null, local: { status: 'Selesai', fileCount: 0, fileCountCapped: false } }),
  );

  assert.equal(badges[0].label, 'In Progress');
});

test('a local project that could not be read shows Error, not a status', () => {
  const badges = projectBadges(
    project({
      type: 'local',
      git: null,
      stack: 'Python',
      local: { status: 'In Progress', fileCount: 0, fileCountCapped: false },
      error: { code: 'PATH_NOT_READABLE', message: 'nope' },
    }),
  );

  assert.deepEqual(badges, [{ key: 'error', label: 'Error', variant: 'error' }]);
});

test('the file count reads 2,000+ only when the walk hit the cap', () => {
  // DESIGN.md asks for `2,000+`; the comma is the only formatting, since the
  // number never grows past 2,000 in practice.
  assert.equal(fileCountLabel({ fileCount: 1999, fileCountCapped: false }), '1,999 files');
  assert.equal(fileCountLabel({ fileCount: 2000, fileCountCapped: false }), '2,000 files');
  assert.equal(fileCountLabel({ fileCount: 2000, fileCountCapped: true }), '2,000+ files');
  assert.equal(fileCountLabel({ fileCount: 1, fileCountCapped: false }), '1 file');
  assert.equal(fileCountLabel(null), '—');
});

test('a Git project tag is neutral and a Local project tag is purple', () => {
  // DESIGN.md > Baris project: the colour is the project's, not the tag's, so
  // the same word is a different chip depending on where it lives.
  assert.equal(tagVariant({ type: 'git' }), 'git');
  assert.equal(tagVariant({ type: 'local' }), 'local');
  // A project with no type cannot be coloured wrongly; neutral is the safe one.
  assert.equal(tagVariant(null), 'git');
});

test('at most two tags show, and the rest become a +N', () => {
  assert.deepEqual(visibleTags([]), { shown: [], extra: 0 });
  assert.deepEqual(visibleTags(null), { shown: [], extra: 0 });
  assert.deepEqual(visibleTags(['satu']), { shown: ['satu'], extra: 0 });
  assert.deepEqual(visibleTags(['satu', 'dua']), { shown: ['satu', 'dua'], extra: 0 });
  // Two chips and a +2, never three chips (DESIGN.md > Baris project).
  assert.deepEqual(visibleTags(['satu', 'dua', 'tiga', 'empat']), { shown: ['satu', 'dua'], extra: 2 });
});

test('tagClasses is one map for the row chips and the panel chips', () => {
  // The row and the tags editor used to keep their own copies; they now share
  // this one, so the two spellings must stay the DESIGN.md class pairs.
  assert.equal(tagClasses('git'), 'border border-border-default bg-surface text-muted');
  assert.equal(tagClasses('local'), 'bg-local-tint text-local');
  // An unknown variant falls back to the neutral Git chip instead of none.
  assert.equal(tagClasses('nope'), tagClasses('git'));
  assert.equal(tagClasses(undefined), tagClasses('git'));
});
