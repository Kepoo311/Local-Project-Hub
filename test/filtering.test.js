import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FILTER_TABS, filterProjects, resultState, tabCounts, tabTitle } from '../src/lib/filtering.js';

// The expected values below come from DESIGN.md > Tab filter (five tabs, a count
// in brackets, `Dirty Only` = TECH_SPEC §6.2 `changedCount > 0`) and from the
// search rule in DESIGN.md > Top bar (name, tags or note, filtered while typing).
// Paths are synthetic: no test may name a real folder of the user.

const git = (name, { changedCount = 0, pinned = false, tags = [], note = '', error = null } = {}) => ({
  path: `C:\\Projects\\${name}`,
  name,
  type: 'git',
  source: 'scan',
  stack: null,
  lastActivity: null,
  pinned,
  tags,
  note,
  git: { branch: 'main', detached: false, hasCommits: true, hasRemote: true, hasUpstream: true, changedCount, ahead: 0, behind: 0, lastCommit: null },
  local: null,
  error,
});

const local = (name, { pinned = false, tags = [], note = '', stack = 'PHP' } = {}) => ({
  path: `C:\\Projects\\${name}`,
  name,
  type: 'local',
  source: 'scan',
  stack,
  lastActivity: null,
  pinned,
  tags,
  note,
  git: null,
  local: { status: 'In Progress', fileCount: 12, fileCountCapped: false },
  error: null,
});

const PROJECTS = [
  git('api-gateway', { changedCount: 3, pinned: true, tags: ['backend'], note: 'Auth service' }),
  git('web-store', { changedCount: 0 }),
  git('docs-site', { changedCount: 1, tags: ['dokumen'] }),
  local('SIAKADU', { pinned: true, tags: ['backend'], note: 'Thesis chapter 2' }),
  local('TA-Notes', { note: 'Research for the thesis' }),
  local('Laporan'),
];

const ids = (projects) => projects.map((project) => project.name);

describe('tab counts', () => {
  test('counts every tab over the whole list', () => {
    assert.deepEqual(tabCounts(PROJECTS), { all: 6, git: 3, dirty: 2, local: 3, pinned: 2 });
  });

  test('an empty list has zero for every tab', () => {
    assert.deepEqual(tabCounts([]), { all: 0, git: 0, dirty: 0, local: 0, pinned: 0 });
  });

  test('the tab label carries the count in brackets', () => {
    assert.equal(tabTitle('all', 14), 'All (14)');
    assert.equal(tabTitle('local', 5), 'Local / Tugas (5)');
    assert.equal(tabTitle('pinned', 0), 'Pinned (0)');
  });

  test('the five tabs are in the DESIGN.md order with its exact labels', () => {
    assert.deepEqual(
      FILTER_TABS.map((tab) => tab.id),
      ['all', 'git', 'dirty', 'local', 'pinned'],
    );
    assert.deepEqual(
      FILTER_TABS.map((tab) => tab.label),
      ['All', 'Git Repos', 'Dirty Only', 'Local / Tugas', 'Pinned'],
    );
  });
});

describe('tab predicates', () => {
  test('All keeps every project', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'all' })), ids(PROJECTS));
  });

  test('Git Repos keeps only projects with a git block', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'git' })), ['api-gateway', 'web-store', 'docs-site']);
  });

  test('Local / Tugas keeps only projects without git', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'local' })), ['SIAKADU', 'TA-Notes', 'Laporan']);
  });

  test('Dirty Only means changedCount > 0, not ahead, behind or an error', () => {
    const dirty = [
      git('modified', { changedCount: 4 }),
      git('clean', { changedCount: 0 }),
      { ...git('behind', { changedCount: 0 }), git: { ...git('behind').git, behind: 3 } },
      { ...git('broken', { changedCount: 0 }), error: { code: 'GIT_FAILED', message: 'not a repo' } },
      local('plain'),
    ];

    assert.deepEqual(ids(filterProjects(dirty, { tab: 'dirty' })), ['modified']);
  });

  test('Pinned keeps the projects marked pinned, Git and Local alike', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'pinned' })), ['api-gateway', 'SIAKADU']);
  });

  test('an unknown tab falls back to All rather than hiding the table', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'nope' })), ids(PROJECTS));
  });
});

describe('search', () => {
  test('matches the project name case-insensitively', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'siakadu' })), ['SIAKADU']);
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'GATEWAY' })), ['api-gateway']);
  });

  test('matches a tag', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'backend' })), ['api-gateway', 'SIAKADU']);
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'Dokumen' })), ['docs-site']);
  });

  test('matches a note', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'thesis' })), ['SIAKADU', 'TA-Notes']);
  });

  test('a partial word is enough, like the mockup', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: 'thes' })), ['SIAKADU', 'TA-Notes']);
  });

  test('the query is trimmed, and a blank query matches everything', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: '  siakadu  ' })), ['SIAKADU']);
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: '   ' })), ids(PROJECTS));
    assert.deepEqual(ids(filterProjects(PROJECTS, { query: '' })), ids(PROJECTS));
  });

  test('search and tab combine with AND', () => {
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'local', query: 'thesis' })), ['SIAKADU', 'TA-Notes']);
    assert.deepEqual(ids(filterProjects(PROJECTS, { tab: 'git', query: 'thesis' })), []);
  });

  test('a project with no tags or note still matches on its name', () => {
    const sparse = [{ ...local('Laporan'), tags: undefined, note: undefined }];
    assert.deepEqual(ids(filterProjects(sparse, { query: 'laporan' })), ['Laporan']);
  });

  test('no match is an empty list, not an error', () => {
    assert.deepEqual(filterProjects(PROJECTS, { query: 'zzz' }), []);
  });
});

describe('result states', () => {
  test('a normal result needs no special message', () => {
    const { visible, state } = resultState(PROJECTS, { tab: 'all', query: '' });
    assert.equal(visible.length, 6);
    assert.equal(state, null);
  });

  test('a search that matches nothing asks for Clear Filters', () => {
    assert.equal(resultState(PROJECTS, { tab: 'all', query: 'zzz' }).state, 'no-matches');
    assert.equal(resultState(PROJECTS, { tab: 'git', query: 'thesis' }).state, 'no-matches');
  });

  test('an empty Dirty Only tab says all repos are clean', () => {
    const clean = PROJECTS.map((project) => (project.git ? { ...project, git: { ...project.git, changedCount: 0 } } : project));
    assert.equal(resultState(clean, { tab: 'dirty', query: '' }).state, 'clean');
  });

  test('Dirty Only stays clean even when a search is typed, because nothing is dirty', () => {
    const clean = PROJECTS.map((project) => (project.git ? { ...project, git: { ...project.git, changedCount: 0 } } : project));
    assert.equal(resultState(clean, { tab: 'dirty', query: 'zzz' }).state, 'clean');
  });

  test('Dirty Only with dirty repos and a search that hides them is no match', () => {
    assert.equal(resultState(PROJECTS, { tab: 'dirty', query: 'thesis' }).state, 'no-matches');
  });

  test('no projects at all is left to the page empty state', () => {
    assert.equal(resultState([], { tab: 'all', query: '' }).state, null);
    assert.equal(resultState([], { tab: 'pinned', query: '' }).state, null);
  });
});
