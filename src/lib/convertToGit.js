// Pure rules for Convert to Git Repo (DESIGN.md > Baris project and > Panel
// detail: Local, TECH_SPEC §8.3, ticket 04). The confirmation dialog, the
// button and the toast are React, but every word they print lives here so it
// can be tested with node:test and no DOM (AGENTS.md). The detail panel
// button and the row menu item read the same strings, so the two can never
// disagree about what the action does. The request itself is src/api.js's
// initGitRepo, which follows the one-place rule for API calls.

// The action label (DESIGN.md > Panel detail: Local) and the running text
// (DESIGN.md > Keadaan: `Tombol nonaktif dan label berubah, misalnya
// Fetching…`).
export const CONVERT_LABELS = {
  idle: 'Convert to Git Repo',
  running: 'Converting…',
};

export function convertingLabel(running = false) {
  return running ? CONVERT_LABELS.running : CONVERT_LABELS.idle;
}

// The project name for toast text, with the folder name as the fallback so a
// project without a name never renders `"undefined"` (same rule as rowMenu.js).
function projectDisplayName(project) {
  return project?.name || project?.path?.split(/[\\/]/).filter(Boolean).pop() || 'Project';
}

// DESIGN.md > Keadaan: a success toast disappears after 4 seconds (the toast
// queue already does that), an error stays until dismissed.
export function convertToastMessage(project) {
  return `"${projectDisplayName(project)}" is now a Git repository.`;
}

export function convertDialogTitle() {
  return CONVERT_LABELS.idle;
}

// The folder the user is about to turn into a repository. A missing path shows
// nothing rather than `undefined`.
export function convertDialogPath(project) {
  return typeof project?.path === 'string' ? project.path : '';
}

// What the dialog says the action will do: only a repository, no commit and no
// `.gitignore` (TECH_SPEC §8.3, ticket 04 notes). It names the folder's `.git`
// so the user can see what appears on disk.
export function convertConfirmMessage(project) {
  const name = projectDisplayName(project);

  return (
    `This runs git init in the folder below and creates a Git repository (a .git folder) for "${name}". ` +
    'No commit is made and no .gitignore is added; the files inside stay as they are.'
  );
}
