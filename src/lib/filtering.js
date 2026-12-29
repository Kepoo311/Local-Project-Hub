// Pure filter, search and count logic for the tab strip and the search box
// (DESIGN.md > Tab filter, > Top bar). Kept free of React so it can be tested
// without rendering anything.

// The five tabs in the order DESIGN.md lists them. `label` is the exact text
// the tab shows before the count; the count is appended in `tabTitle`.
export const FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'git', label: 'Git Repos' },
  { id: 'dirty', label: 'Dirty Only' },
  { id: 'local', label: 'Local / Tugas' },
  { id: 'pinned', label: 'Pinned' },
];

// TECH_SPEC §6.2: Dirty Only is `changedCount > 0`, and only a Git project can
// carry changes. A failed read has no trustworthy count, so it never counts as
// dirty.
function isDirty(project) {
  return project.type === 'git' && !project.error && (project.git?.changedCount ?? 0) > 0;
}

const TAB_PREDICATES = {
  all: () => true,
  git: (project) => project.type === 'git',
  dirty: isDirty,
  local: (project) => project.type === 'local',
  pinned: (project) => project.pinned === true,
};

function predicateFor(tab) {
  // An unknown tab shows everything: hiding the whole table would look like a
  // failed scan rather than a bad filter id.
  return TAB_PREDICATES[tab] ?? TAB_PREDICATES.all;
}

// DESIGN.md > Tab filter: each tab shows its count in brackets.
export function tabTitle(tab, count) {
  const label = FILTER_TABS.find((entry) => entry.id === tab)?.label ?? FILTER_TABS[0].label;
  return `${label} (${count})`;
}

// Counts are taken over the whole list, not over the searched one, so the
// numbers in the brackets stay put while the query narrows the table.
export function tabCounts(projects) {
  const counts = {};
  for (const { id } of FILTER_TABS) {
    counts[id] = projects.filter(predicateFor(id)).length;
  }
  return counts;
}

// DESIGN.md > Top bar: the box filters name, tags and notes while typing. A
// substring match keeps typing responsive and matches the mockup's behaviour;
// the trimmed, lowercased query is compared against the lowercased fields.
function searchText(project) {
  return [project.name, ...(project.tags ?? []), project.note ?? '']
    .join('\n')
    .toLowerCase();
}

export function normalizeQuery(query) {
  return String(query ?? '').trim().toLowerCase();
}

export function filterProjects(projects, { tab = 'all', query = '' } = {}) {
  const matchesTab = predicateFor(tab);
  const needle = normalizeQuery(query);

  return projects.filter((project) => matchesTab(project) && (needle === '' || searchText(project).includes(needle)));
}

// The tab and the search box decide which message the table area shows when it
// has no rows. `null` means the page's own empty state is in charge.
export function resultState(projects, { tab = 'all', query = '' } = {}) {
  const visible = filterProjects(projects, { tab, query });

  if (visible.length > 0 || projects.length === 0) {
    return { visible, state: null };
  }

  // Nothing is dirty at all, so the tab is honestly empty rather than filtered
  // away by the query; `All repos are clean.` explains the whole tab.
  if (tab === 'dirty' && tabCounts(projects).dirty === 0) {
    return { visible, state: 'clean' };
  }

  return { visible, state: 'no-matches' };
}
