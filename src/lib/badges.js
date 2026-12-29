// TECH_SPEC §4.2, verbatim: the Local statuses in the order DESIGN.md lists
// them. The dropdown in the Status column offers exactly these four.
export const LOCAL_STATUSES = ['In Progress', 'Review', 'Done', 'Archive'];
export const DEFAULT_LOCAL_STATUS = 'In Progress';

// DESIGN.md > Status: the Local dropdown, as a badge-shaped chip. The colours
// reuse the Git status palette on purpose: the document gives each Local status
// the same colour as a Git state (In Progress = warning, Review = link,
// Done = success, Archive = neutral), so one variant map covers both.
const LOCAL_STATUS_VARIANTS = {
  'In Progress': 'modified',
  Review: 'ahead',
  Done: 'clean',
  Archive: 'neutral',
};

// The badge classes from DESIGN.md > Components > Status. Kept in one map so a
// new variant can only be added by naming its colours here, never inline.
// StatusBadge renders a badge from it and the Local dropdown borrows the same
// classes, so the two never drift apart.
const BADGE_VARIANTS = {
  clean: 'border-success/30 bg-success-tint text-success',
  modified: 'border-warning/30 bg-warning-tint text-warning',
  behind: 'border-danger/30 bg-danger-tint text-danger',
  ahead: 'border-link/30 bg-link-tint text-link',
  neutral: 'border-border-default bg-surface-hover text-muted',
  // DESIGN.md uses the danger palette for a failed read, since it is the one
  // status the user has to act on.
  error: 'border-danger/30 bg-danger-tint text-danger',
};

// An unknown variant falls back to neutral instead of leaving a chip with no
// colour at all. `hasOwn` because a value like `toString` would otherwise find
// a function on the prototype and render no class at all.
export function badgeClasses(variant) {
  return Object.hasOwn(BADGE_VARIANTS, variant) ? BADGE_VARIANTS[variant] : BADGE_VARIANTS.neutral;
}

// The Local status a project shows, with the §4.2 default for a missing or
// unrecognized value (a hand-edited file or an older scan).
export function localStatusValue(project) {
  const status = project?.local?.status;
  return LOCAL_STATUSES.includes(status) ? status : DEFAULT_LOCAL_STATUS;
}

export function localStatusVariant(status) {
  return Object.hasOwn(LOCAL_STATUS_VARIANTS, status) ? LOCAL_STATUS_VARIANTS[status] : LOCAL_STATUS_VARIANTS[DEFAULT_LOCAL_STATUS];
}

// The class string the dropdown wears for a status, so the chip changes colour
// with the selection the same way a badge does.
export function localStatusBadgeClasses(status) {
  return badgeClasses(localStatusVariant(status));
}

// TECH_SPEC §6.2, one badge per condition, in the order DESIGN.md shows them:
// working tree first, then how far the branch is from its upstream.
// `variant` maps to the badge classes in DESIGN.md > Components > Status.
export function projectBadges(project) {
  if (project?.error) {
    return [{ key: 'error', label: 'Error', variant: 'error' }];
  }

  // Local projects have no git block. Their Status column is a dropdown-shaped
  // chip (DESIGN.md > Baris project) whose colour follows `local.status`; the
  // stack lives in the Type / Branch column instead.
  if (!project?.git) {
    if (project?.type !== 'local') return [];

    const status = localStatusValue(project);

    return [{ key: 'local-status', label: status, variant: localStatusVariant(status) }];
  }

  const { changedCount, ahead, behind, hasRemote } = project.git;
  const badges = [];

  if (changedCount > 0) {
    badges.push({ key: 'modified', label: `Modified (${changedCount})`, variant: 'modified' });
  }

  if (ahead > 0) {
    badges.push({ key: 'ahead', label: `Ahead ${ahead}`, variant: 'ahead' });
  }

  if (behind > 0) {
    badges.push({ key: 'behind', label: `Behind ${behind}`, variant: 'behind' });
  }

  // Clean only says "nothing is modified and nothing is pending"; ahead/behind
  // already say that more precisely, so it is dropped next to them.
  if (changedCount === 0 && ahead === 0 && behind === 0) {
    badges.push({ key: 'clean', label: 'Clean', variant: 'clean' });
  }

  if (!hasRemote) {
    badges.push({ key: 'no-remote', label: 'No Remote', variant: 'neutral' });
  }

  return badges;
}

// DESIGN.md > Baris project: a row shows at most two tags and then `+N`. The
// overflow count is a number, not a chip, so the row width stays predictable.
export function visibleTags(tags) {
  const list = Array.isArray(tags) ? tags : [];
  const shown = list.slice(0, 2);

  return { shown, extra: list.length - shown.length };
}

// DESIGN.md > Components: `tag-git` is neutral and `tag-local` is purple. The
// colour follows the project's type, so the same tag reads differently on a
// Git repo and on a folder — the type is what the user is scanning for.
export function tagVariant(project) {
  return project?.type === 'local' ? 'local' : 'git';
}

// The chip classes for a tag variant (DESIGN.md > Components). Shared by the
// row's compact tags and the panel's removable chips, so the two never drift
// apart. An unknown variant falls back to the neutral Git chip.
const TAG_VARIANTS = {
  git: 'border border-border-default bg-surface text-muted',
  local: 'bg-local-tint text-local',
};

export function tagClasses(variant) {
  return Object.hasOwn(TAG_VARIANTS, variant) ? TAG_VARIANTS[variant] : TAG_VARIANTS.git;
}

// The file count as the row and the detail panel show it. `2,000+` is the one
// case DESIGN.md calls out: the walk stopped at the cap, so the number is a
// lower bound and must not read as an exact count.
export function fileCountLabel(local) {
  if (!local || !Number.isInteger(local.fileCount)) return '—';

  const count = local.fileCount.toLocaleString('en-US');

  return `${count}${local.fileCountCapped ? '+' : ''} file${local.fileCount === 1 && !local.fileCountCapped ? '' : 's'}`;
}
