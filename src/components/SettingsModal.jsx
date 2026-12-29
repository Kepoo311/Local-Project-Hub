import { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Folder, Pencil, Plus, Settings, SquareTerminal, Trash2, X } from 'lucide-react';

import { getHiddenProjects, patchProjectMeta, putConfig } from '../api.js';
import {
  addEditorRow,
  applyEditors,
  editorErrors,
  editorRows,
  editorsChanged,
  removeEditorRow,
  toggleEditorRow,
  truncateMiddle,
  updateEditorRow,
} from '../lib/editors.js';
import { pathKey } from '../lib/folders.js';
import { showAgainPath } from '../lib/hiddenProjects.js';
import {
  addIgnoredFolder,
  applyIgnoredFolders,
  ignoredChanged,
  ignoredFoldersList,
  removeIgnoredFolder,
  validateIgnoredEntry,
} from '../lib/ignoredFolders.js';
import { addRow, applyRows, removeRow, rootsChanged, setRowKinds, workspaceRows } from '../lib/workspaceRoots.js';
import FolderPicker from './FolderPicker.jsx';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const NO_KIND_ERROR = 'Choose what to look for: Git repos, Non-Git folders, or both.';

// The Settings sections. Ignored Folders carries the Hidden Projects block with
// it (DESIGN.md > Settings), so the nav renders exactly these three entries.
const SECTIONS = [
  { key: 'paths', label: 'Workspace Paths', Icon: Folder },
  { key: 'editors', label: 'Custom Editors', Icon: SquareTerminal },
  { key: 'ignored', label: 'Ignored Folders', Icon: Ban },
];

const INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-md border border-border-default bg-canvas px-2 text-body-md text-on-surface placeholder:text-muted focus:border-link focus:outline-none';

function hasErrors(errors) {
  return Object.values(errors).some(Boolean);
}

// One dirty check for the three Settings sections that share a draft. The
// footer, Save Changes and the discard confirmation all read it, so they can
// never disagree about whether there is anything to lose.
function isDraftDirty(draft, config) {
  return rootsChanged(draft, config) || editorsChanged(draft, config) || ignoredChanged(draft, config);
}

// DESIGN.md > Settings: an error sits under the field that caused it, never
// only in the footer, so the message and the input can be read together.
function FieldError({ id, message }) {
  if (!message) return null;

  return (
    <p id={id} className="text-body-sm text-danger">
      {message}
    </p>
  );
}

function KindCheck({ checked, onChange, label, path }) {
  return (
    <label className="flex cursor-pointer items-center gap-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-label={`${label} in ${path}`}
        className="size-4 shrink-0 accent-primary"
      />
      <span className="text-label-md text-on-surface">{label}</span>
    </label>
  );
}

// One monitored folder (DESIGN.md > Settings > Workspace Paths): the path, the two
// kinds of project it contributes, and a delete button. A row with neither kind
// ticked would contribute nothing, so it says so under itself and Save is blocked
// until the user picks one.
function WorkspaceRow({ row, warning, onChange, onRemove }) {
  return (
    <li className="flex flex-col gap-2 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Folder size={16} aria-hidden="true" className="shrink-0 text-muted" />
          <span className="truncate font-mono text-mono-sm text-on-surface" title={row.path}>
            {row.path}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onRemove(row.path)}
          aria-label={`Remove ${row.path}`}
          title="Remove from the list"
          className="flex size-7 shrink-0 items-center justify-center rounded-sm text-danger transition-colors hover:bg-danger-tint"
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-4 pl-6">
        <KindCheck
          checked={row.git}
          onChange={(value) => onChange({ ...row, git: value })}
          label="Git repos"
          path={row.path}
        />
        <KindCheck
          checked={row.local}
          onChange={(value) => onChange({ ...row, local: value })}
          label="Non-Git folders"
          path={row.path}
        />
      </div>

      {!row.git && !row.local && <p className="pl-6 text-body-sm text-danger">{NO_KIND_ERROR}</p>}

      {warning && (
        <p className="pl-6 text-body-sm text-warning">
          {warning.message} <span className="break-all font-mono">{warning.path}</span>
        </p>
      )}
    </li>
  );
}

// One launcher row (DESIGN.md > Settings > Custom Editors): toggle, name,
// command in a mono box, args, edit and delete. Errors are derived from the
// row itself, so they show as soon as the row is invalid and the Save Changes
// button in the footer stays disabled until it is fixed.
//
// The row is a grid in both modes so an error always lands under the field it
// belongs to, whether the row is being read or edited.
function EditorRow({ uid, row, errors, editing, values, onChange, onEdit, onCancel, onDone, onToggle, onRemove }) {
  const label = row.name.trim() === '' ? 'this editor' : row.name;
  const errorId = (field) => `editor-${uid}-${field}-error`;

  return (
    <li className="col-span-full grid grid-cols-subgrid items-start gap-3 px-3 py-2">
      <button
        type="button"
        role="switch"
        aria-checked={row.enabled}
        aria-label={`Toggle ${label} launcher`}
        onClick={() => onToggle(!row.enabled)}
        className={`mt-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-border-default transition-colors ${
          row.enabled ? 'bg-primary' : 'bg-surface-hover'
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block size-3.5 rounded-full transition-transform ${
            row.enabled ? 'translate-x-4 bg-on-primary' : 'translate-x-0.5 bg-muted'
          }`}
        />
      </button>

      {editing ? (
        <>
          <div className="flex min-w-0 flex-col gap-1">
            <input
              type="text"
              value={values.name}
              onChange={(event) => onChange({ name: event.target.value })}
              aria-label="Label"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? errorId('name') : undefined}
              spellCheck={false}
              className={INPUT_CLASS}
            />
            <FieldError id={errorId('name')} message={errors.name} />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <input
              type="text"
              value={values.command}
              onChange={(event) => onChange({ command: event.target.value })}
              aria-label="Command / Executable Path"
              aria-invalid={Boolean(errors.command)}
              aria-describedby={errors.command ? errorId('command') : undefined}
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono text-mono-sm`}
            />
            <FieldError id={errorId('command')} message={errors.command} />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <input
              type="text"
              value={values.args}
              onChange={(event) => onChange({ args: event.target.value })}
              aria-label="Arguments"
              aria-invalid={Boolean(errors.args)}
              aria-describedby={errors.args ? errorId('args') : undefined}
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono text-mono-sm`}
            />
            <FieldError id={errorId('args')} message={errors.args} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onDone}
              aria-label={`Save ${label}`}
              title="Keep this edit in the draft"
              className="flex h-7 items-center gap-1 rounded-sm bg-primary px-2 text-label-sm text-on-primary transition-colors hover:bg-primary-hover"
            >
              <Check size={14} aria-hidden="true" />
              Save
            </button>
            <button
              type="button"
              onClick={onCancel}
              aria-label={`Cancel editing ${label}`}
              title="Discard this edit"
              className="flex h-7 items-center gap-1 rounded-sm border border-border-default bg-secondary px-2 text-label-sm text-on-surface transition-colors hover:bg-secondary-hover"
            >
              <X size={14} aria-hidden="true" />
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-1 pt-1">
            <span className={`truncate text-label-md ${row.enabled ? 'text-on-surface' : 'text-muted'}`} title={row.name}>
              {row.name}
            </span>
            <FieldError id={errorId('name')} message={errors.name} />
          </div>
          <div className="flex min-w-0 flex-col gap-1 pt-0.5">
            <code
              title={row.command}
              className={`block w-fit max-w-full truncate rounded-sm border border-border-default bg-surface px-1.5 py-0.5 font-mono text-mono-sm ${
                row.enabled ? 'text-link' : 'text-muted'
              }`}
            >
              {/* 20 characters fits the mono box at the 896px modal width
                  (DESIGN.md: long paths cut in the middle, full value in the
                  title); the CSS truncate is only a backstop on narrower
                  windows, where the mid-ellipsis is already in place. */}
              {truncateMiddle(row.command, 20)}
            </code>
            <FieldError id={errorId('command')} message={errors.command} />
          </div>
          <div className="flex min-w-0 flex-col gap-1 pt-1">
            <span className="truncate font-mono text-mono-sm text-muted" title={row.args}>
              {row.args}
            </span>
            <FieldError id={errorId('args')} message={errors.args} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onEdit}
              aria-label={`Edit ${label}`}
              title="Edit this launcher"
              className="flex size-7 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-hover hover:text-on-surface"
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Delete ${label}`}
              title="Remove after Save Changes"
              className="flex size-7 items-center justify-center rounded-sm text-danger transition-colors hover:bg-danger-tint"
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
    </li>
  );
}

// Hidden Projects (DESIGN.md > Settings). Show Again writes straight through
// PATCH /api/projects/meta, so it is NOT part of the draft: Cancel cannot undo
// it and it never marks the modal dirty. The list is re-read from the server
// after each write, so the block shows exactly what GET /api/projects/hidden
// answers next; the table is then reloaded by the parent from the row the
// PATCH answered with. The sequence itself lives in src/lib/hiddenProjects.js.
function HiddenProjects({ onProjectsChanged }) {
  const [hidden, setHidden] = useState({ status: 'loading', paths: [], error: null });
  const [pendingPath, setPendingPath] = useState(null);
  const [action, setAction] = useState({ path: null, error: null });
  const mountedRef = useRef(true);

  const refresh = useCallback(
    () =>
      getHiddenProjects().then((result) => {
        if (!mountedRef.current) return;
        setHidden({ status: 'ready', paths: Array.isArray(result?.paths) ? result.paths : [], error: null });
      }),
    [],
  );

  useEffect(() => {
    mountedRef.current = true;

    refresh().catch((error) => {
      if (!mountedRef.current) return;
      setHidden({ status: 'error', paths: [], error });
    });

    return () => {
      mountedRef.current = false;
    };
  }, [refresh]);

  async function showAgain(target) {
    if (pendingPath !== null) return;

    setPendingPath(target);
    setAction({ path: null, error: null });

    // The write, the table reload and the list re-read happen in
    // src/lib/hiddenProjects.js so the order and failure cases are tested
    // there; this component only turns the answer into state.
    const result = await showAgainPath(target, {
      patch: (targetPath) => patchProjectMeta({ path: targetPath, hidden: false }),
      notify: () => onProjectsChanged?.(),
      refresh,
    });

    if (!mountedRef.current) return;

    setAction(
      result.error
        ? { path: result.ok ? null : target, error: result.error }
        : { path: null, error: null },
    );
    setPendingPath(null);
  }

  if (hidden.status === 'loading') {
    return <p className="text-body-sm text-muted">Loading hidden projects…</p>;
  }

  if (hidden.status === 'error') {
    return (
      <p role="alert" className="text-body-sm text-danger">
        Could not load hidden projects. {hidden.error.code}: {hidden.error.message}
      </p>
    );
  }

  return (
    <>
      {hidden.paths.length === 0 ? (
        <p className="rounded-md border border-border-default bg-canvas px-3 py-4 text-body-sm text-muted">
          No hidden projects. Projects you hide from the row menu appear here.
        </p>
      ) : (
        <ul className="divide-y divide-border-default rounded-md border border-border-default bg-canvas">
          {hidden.paths.map((hiddenPath) => (
            <li key={pathKey(hiddenPath)} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 truncate font-mono text-mono-sm text-on-surface" title={hiddenPath}>
                {hiddenPath}
              </span>
              <button
                type="button"
                onClick={() => showAgain(hiddenPath)}
                disabled={pendingPath !== null}
                aria-label={`Show again ${hiddenPath}`}
                title="Show this project in the table again"
                className="h-7 shrink-0 rounded-sm border border-border-default bg-secondary px-2 text-label-sm text-on-surface transition-colors hover:bg-secondary-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pendingPath === hiddenPath ? 'Showing…' : 'Show Again'}
              </button>
            </li>
          ))}
        </ul>
      )}

      {action.error && (
        <p role="alert" className="text-body-sm text-danger">
          {action.path ? (
            <>
              Could not show <span className="break-all font-mono">{action.path}</span>. {action.error.code}:{' '}
              {action.error.message}
            </>
          ) : (
            <>
              Could not refresh the hidden projects list. {action.error.code}: {action.error.message}
            </>
          )}
        </p>
      )}
    </>
  );
}

// Settings modal (DESIGN.md > Settings). Workspace Paths, Custom Editors and
// Ignored Folders share ONE draft, so switching sections never drops edits and
// one Save Changes writes all three. Hidden Projects is the one block that
// applies immediately and is not part of the draft.
//
// The modal edits a DRAFT config and writes it only when Save Changes is
// pressed, because PUT /api/config takes the whole object (TECH_SPEC §8.3) and
// a half-edited config must never reach disk. Removing a folder or an editor is
// a list edit only: nothing here touches the folder, its files, its
// projects-meta entry or a program (§5.1, AGENTS.md).
export default function SettingsModal({ config, warnings = [], onClose, onSaved, onProjectsChanged }) {
  const [rows, setRows] = useState(() => workspaceRows(config));
  const [editors, setEditors] = useState(() => editorRows(config));
  const [ignored, setIgnored] = useState(() => ignoredFoldersList(config));
  // The name being typed in the Add form and the message from the last refused
  // Add, so an empty or path entry stays on screen with its error underneath.
  const [ignoredInput, setIgnoredInput] = useState('');
  const [ignoredError, setIgnoredError] = useState(null);
  const [section, setSection] = useState('paths');
  const [save, setSave] = useState({ status: 'idle', error: null });
  const [confirming, setConfirming] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The row being edited inline, by index, and the values in its inputs. The
  // values are part of the draft as soon as they change, so the footer's dirty
  // check and the Save Changes button see them.
  const [editing, setEditing] = useState(null);
  const [editingValues, setEditingValues] = useState({ name: '', command: '', args: '' });
  // True while the row in `editing` was just added by the form and has never
  // been committed to the draft: cancelling it removes it instead of keeping
  // an empty launcher behind.
  const [freshEdit, setFreshEdit] = useState(false);
  const [form, setForm] = useState({ name: '', command: '', args: '' });

  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const keepEditingRef = useRef(null);
  // The control that opened the modal, so focus returns to it on close
  // (DESIGN.md > Aksesibilitas).
  const triggerRef = useRef(null);

  const effectiveEditors = editing === null ? editors : updateEditorRow(editors, editing, editingValues);
  const errorsByRow = editorErrors(effectiveEditors);
  const draft = applyIgnoredFolders(applyEditors(applyRows(config, rows), effectiveEditors), ignored);
  const invalid =
    rows.some((row) => !row.git && !row.local) ||
    errorsByRow.some((errors) => hasErrors(errors)) ||
    ignored.some((name) => validateIgnoredEntry(name) !== null);
  // One dirty check for the footer and the discard confirmation, computed from
  // the same draft so the two can never disagree.
  const dirty = isDraftDirty(draft, config);
  const saving = save.status === 'saving';

  useEffect(() => {
    triggerRef.current = document.activeElement;
    closeRef.current?.focus();

    return () => {
      if (triggerRef.current instanceof HTMLElement) triggerRef.current.focus();
    };
  }, []);

  useEffect(() => {
    if (confirming) keepEditingRef.current?.focus();
  }, [confirming]);

  // Cancel, Esc and the close button all go through here, so the confirmation
  // can never be skipped by one of the three. It reads the already computed
  // draft instead of rebuilding it.
  const requestClose = useCallback(() => {
    if (dirty) {
      setConfirming(true);
      return;
    }

    onClose?.();
  }, [dirty, onClose]);

  const trapFocus = useCallback((event) => {
    if (event.key !== 'Tab') return;

    const focusable = dialogRef.current?.querySelectorAll(FOCUSABLE);
    if (!focusable?.length) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  function onDialogKeyDown(event) {
    // The folder picker is a sibling of this dialog, so its Esc never reaches
    // here; this only ever handles the Settings dialog itself.
    if (event.key === 'Escape') {
      event.preventDefault();
      if (confirming) setConfirming(false);
      else requestClose();
      return;
    }

    trapFocus(event);
  }

  function edit(change) {
    setSave({ status: 'idle', error: null });
    setRows(change);
  }

  function editEditors(change) {
    setSave({ status: 'idle', error: null });
    setEditors(change);
  }

  function editIgnored(change) {
    setSave({ status: 'idle', error: null });
    setIgnored(change);
  }

  // The Add form only appends to the draft; a refused name keeps the input and
  // its error on screen so the message can be read next to what was typed.
  function submitIgnored(event) {
    event.preventDefault();

    const result = addIgnoredFolder(ignored, ignoredInput);
    setIgnoredError(result.error);

    if (result.error) return;

    editIgnored(result.list);
    setIgnoredInput('');
  }

  // The picker hands back the folder and its two kinds; the save happens on
  // Save Changes like every other edit in this modal (TECH_SPEC §5.1).
  function addFolder({ path, kinds }) {
    edit((previous) => addRow(previous, path, kinds));
    setPickerOpen(false);
  }

  function startEditing(index) {
    const row = editors[index];
    if (!row) return;

    // Moving to another row must not drop the inline values of the row being
    // edited: they are folded into the draft first, the same as Done would do.
    if (editing !== null && editing !== index) {
      editEditors(updateEditorRow(editors, editing, editingValues));
    }

    setEditing(index);
    setEditingValues({ name: row.name, command: row.command, args: row.args });
    setFreshEdit(false);
  }

  // Done folds the inline values into the draft. Validation is live, so the
  // footer's Save Changes stays disabled until every row is valid.
  function finishEditing() {
    if (editing === null) return;

    editEditors(updateEditorRow(editors, editing, editingValues));
    setEditing(null);
    setFreshEdit(false);
  }

  // A row that was never committed has nothing to go back to, so cancelling it
  // removes it; an existing row goes back to the values already in the draft.
  function cancelEditing() {
    if (editing === null) return;

    if (freshEdit) {
      editEditors(removeEditorRow(editors, editing));
    }

    setEditing(null);
    setFreshEdit(false);
  }

  // Typing in an inline field only changes the draft, never config.json; the
  // Save Changes button stays disabled while a row is invalid because the
  // errors are derived from these same values.
  function changeEditing(patch) {
    setSave({ status: 'idle', error: null });
    setEditingValues((previous) => ({ ...previous, ...patch }));
  }

  function addEditor(event) {
    event.preventDefault();

    const index = editors.length;
    editEditors(addEditorRow(editors, form));
    setEditing(index);
    setEditingValues({ name: form.name, command: form.command, args: form.args });
    setFreshEdit(true);
    setForm({ name: '', command: '', args: '' });
  }

  function removeEditor(index) {
    editEditors(removeEditorRow(editors, index));
    if (editing === index) {
      setEditing(null);
      setFreshEdit(false);
    } else if (editing !== null && editing > index) setEditing(editing - 1);
  }

  async function saveDraft() {
    if (invalid || saving) return;

    setSave({ status: 'saving', error: null });

    try {
      // The draft is the whole config, so a save can never drop port, maxDepth,
      // ignoredFolders or roots the user did not touch.
      const result = await putConfig(draft);
      onSaved?.(result);
    } catch (error) {
      // A refused save keeps the modal and the draft, so the message can be read
      // and the fix made without retyping everything.
      setSave({ status: 'error', error });
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-canvas/75 p-8">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          onKeyDown={onDialogKeyDown}
          className="flex max-h-full w-[896px] max-w-full flex-col overflow-hidden rounded-lg border border-border-default bg-surface"
        >
          <header className="flex shrink-0 items-center justify-between gap-4 border-b border-border-default px-6 py-3">
            <div className="flex items-center gap-2">
              <Settings size={16} aria-hidden="true" className="text-muted" />
              <h2 id="settings-title" className="text-title-lg text-on-surface">
                Settings
              </h2>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={requestClose}
              aria-label="Close settings"
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-on-surface"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>

          {/* 25% nav and 75% content (DESIGN.md > Settings). minmax(0,…) lets the
              long mono paths truncate instead of widening the modal. */}
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <nav aria-label="Settings sections" className="min-h-0 overflow-y-auto border-r border-border-default p-2">
              <ul className="flex flex-col gap-1">
                {SECTIONS.map(({ key, label, Icon }) => {
                  const active = section === key;

                  return (
                    <li key={key}>
                      <button
                        type="button"
                        aria-current={active ? 'true' : undefined}
                        onClick={() => setSection(key)}
                        className={`flex w-full items-center gap-2 rounded-sm border-l-2 px-3 py-2 text-left text-label-md transition-colors ${
                          active
                            ? 'border-link bg-surface-hover text-on-surface'
                            : 'border-transparent text-muted hover:bg-surface-hover hover:text-on-surface'
                        }`}
                      >
                        <Icon size={16} aria-hidden="true" className={active ? 'text-link' : undefined} />
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>

            {section === 'paths' ? (
              <section
                aria-labelledby="workspace-paths-title"
                className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6"
              >
                <div className="flex flex-col gap-1">
                  <h3 id="workspace-paths-title" className="text-title-md text-on-surface">
                    Workspace Paths
                  </h3>
                  <p className="text-body-md text-muted">
                    Folders the hub scans for Git repos and non-Git projects. Removing one here only stops the scan;
                    nothing on disk is deleted.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <p className="text-label-sm text-muted tabular-nums">
                    {rows.length} folder{rows.length === 1 ? '' : 's'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="flex h-8 items-center gap-1 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover"
                  >
                    <Plus size={14} aria-hidden="true" />
                    Add Folder
                  </button>
                </div>

                {rows.length === 0 ? (
                  <p className="rounded-md border border-border-default bg-canvas px-3 py-4 text-body-sm text-muted">
                    No folders are watched yet. Add one to start the scan.
                  </p>
                ) : (
                  <ul className="divide-y divide-border-default rounded-md border border-border-default bg-canvas">
                    {rows.map((row) => (
                      <WorkspaceRow
                        key={pathKey(row.path)}
                        row={row}
                        warning={warnings.find((entry) => pathKey(entry.path) === pathKey(row.path))}
                        onChange={(next) => edit((previous) => setRowKinds(previous, row.path, next))}
                        onRemove={(path) => edit((previous) => removeRow(previous, path))}
                      />
                    ))}
                  </ul>
                )}
              </section>
            ) : section === 'ignored' ? (
              <section
                aria-labelledby="ignored-folders-title"
                className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6"
              >
                <div className="flex flex-col gap-1">
                  <h3 id="ignored-folders-title" className="text-title-md text-on-surface">
                    Ignored Folders
                  </h3>
                  <p className="text-body-md text-muted">
                    Folder names skipped while scanning. Matching ignores letter case, and nothing on disk is
                    deleted.
                  </p>
                </div>

                {ignored.length === 0 ? (
                  <p className="rounded-md border border-border-default bg-canvas px-3 py-4 text-body-sm text-muted">
                    No ignored folders. Add a name below to skip it while scanning.
                  </p>
                ) : (
                  <ul className="divide-y divide-border-default rounded-md border border-border-default bg-canvas">
                    {ignored.map((name, index) => {
                      // A hand-edited config.json can hold a name the server
                      // would refuse on save; showing the message next to it
                      // explains why Save Changes is disabled.
                      const entryError = validateIgnoredEntry(name);

                      return (
                        // The index keeps the key unique if a hand-edited file
                        // holds `Dist` and `dist` together.
                        <li
                          key={`${name.toLowerCase()}-${index}`}
                          className="flex items-start justify-between gap-2 px-3 py-2"
                        >
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="truncate font-mono text-mono-sm text-on-surface" title={name}>
                              {name}
                            </span>
                            {entryError && <p className="text-body-sm text-danger">{entryError}</p>}
                          </div>
                          <button
                            type="button"
                            onClick={() => editIgnored(removeIgnoredFolder(ignored, name))}
                            aria-label={`Remove ${name}`}
                            title="Remove after Save Changes"
                            className="flex size-7 shrink-0 items-center justify-center rounded-sm text-danger transition-colors hover:bg-danger-tint"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {/* Adding a name only edits the draft: nothing is written until
                    Save Changes, and the error sits under the input that caused
                    it (DESIGN.md > Settings). */}
                <form onSubmit={submitIgnored} noValidate className="flex flex-col gap-2">
                  <div className="flex items-start gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <label htmlFor="ignored-folder-name" className="text-label-sm text-muted">
                        Folder Name
                      </label>
                      <input
                        id="ignored-folder-name"
                        type="text"
                        value={ignoredInput}
                        onChange={(event) => {
                          setIgnoredInput(event.target.value);
                          setIgnoredError(null);
                        }}
                        placeholder="e.g. dist"
                        spellCheck={false}
                        aria-invalid={Boolean(ignoredError)}
                        aria-describedby={ignoredError ? 'ignored-folder-name-error' : undefined}
                        className={`${INPUT_CLASS} font-mono text-mono-sm`}
                      />
                      <FieldError id="ignored-folder-name-error" message={ignoredError} />
                    </div>
                    <button
                      type="submit"
                      className="mt-5 flex h-8 shrink-0 items-center gap-1 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover"
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add
                    </button>
                  </div>
                </form>

                <div className="flex flex-col gap-2 border-t border-border-default pt-4">
                  <div className="flex flex-col gap-1">
                    <h4 className="text-title-md text-on-surface">Hidden Projects</h4>
                    <p className="text-body-md text-muted">
                      Projects hidden from the table. Show Again applies right away; it is not part of the draft.
                    </p>
                  </div>

                  <HiddenProjects onProjectsChanged={onProjectsChanged} />
                </div>
              </section>
            ) : (
              <section
                aria-labelledby="custom-editors-title"
                className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6"
              >
                <div className="flex flex-col gap-1">
                  <h3 id="custom-editors-title" className="text-title-md text-on-surface">
                    Custom Editors
                  </h3>
                  <p className="text-body-md text-muted">
                    Add, edit, toggle, or remove custom editor, terminal, and file manager launchers shown in project
                    quick actions.
                  </p>
                </div>

                {effectiveEditors.length === 0 ? (
                  <p className="rounded-md border border-border-default bg-canvas px-3 py-4 text-body-sm text-muted">
                    No launchers configured yet. Add one below to open projects in another program.
                  </p>
                ) : (
                  <ul className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,0.9fr)_auto] divide-y divide-border-default rounded-md border border-border-default bg-canvas">
                    {effectiveEditors.map((row, index) => (
                      <EditorRow
                        key={row.id ?? `new-${index}`}
                        uid={row.id ?? `new-${index}`}
                        row={row}
                        errors={errorsByRow[index] ?? {}}
                        editing={editing === index}
                        values={editing === index ? editingValues : { name: row.name, command: row.command, args: row.args }}
                        onChange={changeEditing}
                        onEdit={() => startEditing(index)}
                        onCancel={cancelEditing}
                        onDone={finishEditing}
                        onToggle={(value) => editEditors(toggleEditorRow(editors, index, value))}
                        onRemove={() => removeEditor(index)}
                      />
                    ))}
                  </ul>
                )}

                {/* The Add form only appends to the draft: nothing is written
                    until Save Changes, and a new row is sent without an id so
                    the server derives it (TECH_SPEC §4.1). */}
                <form
                  onSubmit={addEditor}
                  className="flex flex-col gap-3 rounded-md border border-border-default bg-canvas p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-label-md text-on-surface">Add Custom Launcher</h4>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <label htmlFor="editor-label" className="text-label-sm text-muted">
                        Label
                      </label>
                      <input
                        id="editor-label"
                        type="text"
                        value={form.name}
                        onChange={(event) => setForm((previous) => ({ ...previous, name: event.target.value }))}
                        placeholder="e.g. Zed Editor"
                        spellCheck={false}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1">
                      <label htmlFor="editor-command" className="text-label-sm text-muted">
                        Command / Executable Path
                      </label>
                      <input
                        id="editor-command"
                        type="text"
                        value={form.command}
                        onChange={(event) => setForm((previous) => ({ ...previous, command: event.target.value }))}
                        placeholder="e.g. zed"
                        spellCheck={false}
                        className={`${INPUT_CLASS} font-mono text-mono-sm`}
                      />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1">
                      <label htmlFor="editor-args" className="text-label-sm text-muted">
                        Arguments
                      </label>
                      <input
                        id="editor-args"
                        type="text"
                        value={form.args}
                        onChange={(event) => setForm((previous) => ({ ...previous, args: event.target.value }))}
                        placeholder="{path}"
                        spellCheck={false}
                        className={`${INPUT_CLASS} font-mono text-mono-sm`}
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover"
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add Editor
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>

          {confirming ? (
            <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border-default px-6 py-3">
              <p role="alert" className="text-body-sm text-warning">
                Discard unsaved changes?
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  ref={keepEditingRef}
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="h-8 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  onClick={() => onClose?.()}
                  className="h-8 rounded-md border border-danger/30 bg-danger-tint px-3 text-label-md text-danger transition-colors hover:bg-surface-hover"
                >
                  Discard Changes
                </button>
              </div>
            </footer>
          ) : (
            <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border-default px-6 py-3">
              <div className="min-w-0">
                {save.status === 'error' ? (
                  <p role="alert" className="text-body-sm text-danger">
                    {save.error.code}: {save.error.message}
                  </p>
                ) : (
                  dirty && <p className="text-body-sm text-muted">Changes apply after Save Changes.</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={requestClose}
                  className="h-8 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveDraft}
                  disabled={!dirty || invalid || saving}
                  className="h-8 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </footer>
          )}
        </div>
      </div>

      {/* Sibling of the dialog, not a child: the picker keeps its own focus lock
          and Esc handling without the Settings dialog also reacting to them. */}
      {pickerOpen && (
        <FolderPicker
          open
          variant="watch"
          config={draft}
          onChoose={addFolder}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </>
  );
}
