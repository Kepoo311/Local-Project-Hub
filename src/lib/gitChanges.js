// Pure rules for the Changed Files section of the Git detail panel
// (DESIGN.md > Panel detail: Git, ticket 02). The section is React, but every
// colour, number format, truncation rule and refetch decision lives here so it
// can be tested with node:test and no DOM (AGENTS.md).
import { pathKey } from './folders.js';

// DESIGN.md > Panel detail: Git: `Kode M dan R kuning, A hijau, D dan U merah,
// ?? netral.` The variant names are the Tailwind tokens the section renders.
export const CODE_VARIANTS = {
  M: 'warning',
  R: 'warning',
  A: 'success',
  D: 'danger',
  U: 'danger',
  '??': 'neutral',
};

// DESIGN.md > Warna: every status colour comes with its `-tint` background
// and a border of the same colour at 30%. The neutral pair is the surface and
// border token the design-ref uses for `??`.
const CODE_BOX_CLASSES = {
  warning: 'bg-warning-tint text-warning border-warning/30',
  success: 'bg-success-tint text-success border-success/30',
  danger: 'bg-danger-tint text-danger border-danger/30',
  neutral: 'bg-surface-hover text-muted border-border-default',
};

// DESIGN.md > Panel detail: Git: `Daftar setinggi maksimal 256px`. The class is
// a Tailwind utility that resolves to max-height: 16rem (256px).
export const CHANGES_LIST_CLASS = 'max-h-64 overflow-y-auto';

// A path is middle-truncated at this budget so the file name stays readable
// (DESIGN.md > Panel detail: Git). 44 characters fits the panel column at
// 768px and the 400px drawer without wrapping.
export const MAX_PATH_CHARS = 44;

// The colour token for a status code; an unexpected code is neutral so a
// future git state never breaks the list.
export function codeVariant(code) {
  return CODE_VARIANTS[code] ?? 'neutral';
}

// The full class list for the code box of one entry.
export function codeBoxClass(code) {
  return CODE_BOX_CLASSES[codeVariant(code)];
}

function isCount(value) {
  return Number.isFinite(value);
}

// DESIGN.md > Panel detail: Git: `+42 -8`. A file without numbers — untracked,
// binary, or read from a repo with no commits yet — prints `untracked`. The
// two coloured halves live in diffParts below, which DetailPanel renders.
export function diffParts(entry) {
  const additions = entry?.additions;
  const deletions = entry?.deletions;

  if (!isCount(additions) || !isCount(deletions)) {
    return [{ kind: 'untracked', text: 'untracked' }];
  }

  return [
    { kind: 'added', text: `+${additions}` },
    { kind: 'removed', text: `-${deletions}` },
  ];
}

// Keeps the beginning of a path and always the last `suffix` characters (the
// file name), joined by an ellipsis in the middle. The result never exceeds
// `max` characters unless `max` is too small to hold the ellipsis and a suffix.
export function truncateMiddle(value, max = MAX_PATH_CHARS) {
  if (typeof value !== 'string') return '';
  if (!Number.isInteger(max) || max <= 1) return '';
  if (value.length <= max) return value;

  const ellipsis = '…';
  // The last segment (the file name) is what has to stay readable, so it gets
  // at least half the budget before the head does.
  const lastSlash = value.lastIndexOf('/');
  const fileNameLength = lastSlash === -1 ? 0 : value.length - lastSlash - 1;
  const suffixBudget = Math.min(
    Math.max(fileNameLength, Math.ceil((max - 1) / 2)),
    max - 1,
  );
  const prefixBudget = max - 1 - suffixBudget;

  const head = value.slice(0, prefixBudget);
  const tail = value.slice(value.length - suffixBudget);

  return `${head}${ellipsis}${tail}`;
}

// The single line a failed fetch shows inside the section (DESIGN.md >
// Keadaan: an error inside the Changed Files list, not a toast). It reads the
// same `CODE: message` as a toast via src/lib/toasts.js's failureMessage, but
// is repeated as a plain helper so this module can be tested alone.
export function changesErrorText(error) {
  const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'REQUEST_FAILED';
  const text =
    typeof error?.message === 'string' && error.message !== ''
      ? error.message
      : 'Something went wrong. Please try again.';

  return `${code}: ${text}`;
}

// Anything about a row that can change the file list: the changed file count,
// the last commit hash, and the scan itself (a refresh or a Pull replaces the
// row or the whole list). Pinning, tags, notes and a local status never appear
// here, so a metadata patch does not trigger a refetch.
export function changesSignature(project, scannedAt = null) {
  if (!project || project.type === 'local') return null;
  if (project.error) return null;
  if (!project.git) return null;

  const git = project.git;
  const commitHash = git.lastCommit?.hash ?? null;

  return [
    pathKey(project.path),
    git.changedCount ?? '',
    git.hasCommits ? '1' : '0',
    commitHash ?? '',
    scannedAt ?? '',
  ].join('|');
}

// The list for one path is refetched when there is a signature and the state
// holds nothing for it (another project was selected) or holds an older
// signature (the row's git facts changed). A matching signature that is
// loading, ready or failed is kept as it is.
export function needsChangesFetch(state, signature) {
  if (!signature) return false;
  if (!state) return true;

  return state.signature !== signature;
}
