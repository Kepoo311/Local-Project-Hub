// Pure logic behind the row action buttons (DESIGN.md > Baris project): which
// editors get a button, which go into the `…` menu, and the labels and short
// marks used for editors without a dedicated icon. No React here so the split
// can be unit-tested with node:test.

// DESIGN.md > Baris project: the actions follow the editors enabled in
// Settings, at most three buttons, the rest goes into the `…` menu.
export const MAX_ROW_EDITORS = 3;

// Editors with a dedicated lucide icon from DESIGN.md > Ikon. The value is a
// key the component maps to a lucide component; the helper only names it so a
// test can assert the mapping without importing React.
const ICON_BY_EDITOR = {
  vscode: 'code',
  terminal: 'terminal',
  explorer: 'explorer',
};

// An entry is shown when it is not explicitly disabled. `enabled` is optional
// on the way in (configService defaults a missing flag to true on save), so
// anything other than `false` counts as on.
export function enabledEditors(editors) {
  if (!Array.isArray(editors)) return [];

  return editors.filter((editor) => editor && editor.enabled !== false && typeof editor.id === 'string');
}

// Splits the enabled editors into the buttons on the row and the overflow.
export function splitRowEditors(editors, max = MAX_ROW_EDITORS) {
  const enabled = enabledEditors(editors);

  return {
    visible: enabled.slice(0, max),
    overflow: enabled.slice(max),
  };
}

// DESIGN.md > Baris project: vscode/terminal/explorer use icons, any other
// editor shows the first two letters of its name in mono so it is easy to tell
// them apart. Returns null for editors with an icon.
export function editorIconKey(editorId) {
  return Object.hasOwn(ICON_BY_EDITOR, editorId) ? ICON_BY_EDITOR[editorId] : null;
}

// The two-letter mark for an editor without a dedicated icon. `??` falls back
// to `?` for a name with no usable characters, because a button with no text
// at all would be invisible.
export function editorMonogram(name) {
  const letters = String(name ?? '')
    .trim()
    .slice(0, 2)
    .toUpperCase();

  return letters === '' ? '?' : letters;
}

// DESIGN.md > Baris project: `Open SIAKADU in VS Code` — the same text is the
// aria-label and the tooltip, so the two can never drift apart.
export function openEditorLabel(projectName, editorName) {
  return `Open ${projectName} in ${editorName}`;
}

export function moreActionsLabel(projectName) {
  return `More actions for ${projectName}`;
}
