import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Folder, X } from 'lucide-react';

import { getDirs, putConfig } from '../api.js';
import { addRootToConfig, buildTrail, watchedKinds } from '../lib/folders.js';

function KindToggle({ checked, onChange, label, description }) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <span className="flex flex-col">
        <span className="text-label-md text-on-surface">{label}</span>
        <span className="text-body-sm text-muted">{description}</span>
      </span>
    </label>
  );
}

// The folder picker from DESIGN.md > Components > Pemilih folder. The browser
// cannot hand back a real path from its own folder dialog, so this walks the
// tree through GET /api/fs/dirs and lets the user paste a path instead
// (TECH_SPEC §5.1).
//
// `variant` decides what the confirm button does: `watch` saves the choice to
// config.json and rescans; `project` hands the path to `onPick`, which may
// return a promise (adding one manual project is a different endpoint).
//
// `onChoose` turns `watch` into a choice-only mode for Settings: the folder and
// the two kinds go back to the caller's draft, and config.json is written later
// by Save Changes (TECH_SPEC §5.1), so cancelling Settings really cancels.
export default function FolderPicker({
  open = true,
  variant = 'watch',
  config = null,
  onClose,
  onSaved,
  onPick,
  onChoose,
}) {
  const [folder, setFolder] = useState({ path: null, parent: null, dirs: [], status: 'loading', error: null });
  const [pathInput, setPathInput] = useState('');
  const [kinds, setKinds] = useState({ git: true, local: true });
  const [save, setSave] = useState({ status: 'idle', error: null });

  const dialogRef = useRef(null);
  const pathInputRef = useRef(null);
  const listRef = useRef(null);
  // The element that opened the modal, so focus can go back to it on close
  // (DESIGN.md > Aksesibilitas).
  const triggerRef = useRef(null);

  const load = useCallback((target) => {
    setFolder((previous) => ({ ...previous, status: 'loading', error: null }));

    getDirs({ path: target })
      .then((result) => {
        setFolder({ ...result, status: 'ready', error: null });
        setPathInput(result.path ?? '');
      })
      .catch((error) => {
        // A folder that cannot be opened keeps the trail where it was and shows
        // the message inside the list, so the user can retype the path.
        setFolder((previous) => ({ ...previous, status: 'error', error }));
      });
  }, []);

  useEffect(() => {
    if (!open) return undefined;

    triggerRef.current = document.activeElement;
    load(null);
    pathInputRef.current?.focus();

    return () => {
      // Focus must land back on the control that opened the modal, not on body.
      if (triggerRef.current instanceof HTMLElement) triggerRef.current.focus();
    };
  }, [open, load]);

  const watched = useMemo(() => watchedKinds(config, folder.path), [config, folder.path]);
  const trail = useMemo(() => buildTrail(folder.path), [folder.path]);

  // Focus is locked inside the dialog: Tab and Shift+Tab wrap instead of
  // escaping to the page behind it (DESIGN.md > Aksesibilitas).
  const trapFocus = useCallback((event) => {
    if (event.key !== 'Tab') return;

    const focusable = dialogRef.current?.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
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

  if (!open) return null;

  function navigate(target) {
    setSave({ status: 'idle', error: null });
    load(target);
  }

  function goUp() {
    if (!folder.path) return;

    // A drive root has no parent; Backspace there does nothing rather than
    // looping on itself.
    if (folder.parent) navigate(folder.parent);
  }

  function onDialogKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose?.();
      return;
    }

    trapFocus(event);
  }

  function onPathInputKeyDown(event) {
    if (event.key !== 'Enter') return;

    event.preventDefault();
    if (pathInput.trim()) navigate(pathInput.trim());
  }

  function onListKeyDown(event) {
    if (event.key === 'Backspace') {
      event.preventDefault();
      goUp();
      return;
    }

    if (event.key === 'Enter' && folder.path) {
      // Enter inside the list confirms the folder being viewed, which is the
      // keyboard equivalent of clicking the confirm button.
      event.preventDefault();
      confirm();
    }
  }

  async function confirm() {
    if (!folder.path) return;

    // The project variant hands the path to the caller (App), which posts it to
    // /api/projects/local and closes the picker on success. While that promise
    // is pending the button is disabled and reads `Adding…`; a rejection stays
    // here so the picker shows `CODE: message` and stays open.
    if (variant === 'project') {
      if (typeof onPick !== 'function') return;

      setSave({ status: 'saving', error: null });

      try {
        await onPick?.(folder.path);
        // On success the caller unmounts the picker; marking it saved would be
        // a state update after that, so only a plain await is done here.
      } catch (error) {
        setSave({ status: 'error', error });
      }
      return;
    }

    if (!kinds.git && !kinds.local) {
      setSave({ status: 'error', error: new Error('Choose what to look for: Git repos, non-Git folders, or both.') });
      return;
    }

    if (onChoose) {
      onChoose({ path: folder.path, kinds });
      return;
    }

    setSave({ status: 'saving', error: null });

    try {
      const result = await putConfig(addRootToConfig(config, folder.path, kinds));

      setSave({ status: 'saved', error: null });
      onSaved?.(result.config);
    } catch (error) {
      // A refused config keeps the modal open so the user can see why.
      setSave({ status: 'error', error });
    }
  }

  const confirmLabel =
    variant === 'project'
      ? save.status === 'saving'
        ? 'Adding…'
        : 'Add This Project'
      : save.status === 'saving'
        ? 'Saving…'
        : 'Watch This Folder';
  const canConfirm = Boolean(folder.path) && save.status !== 'saving';

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-canvas/75 p-8 pt-16">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-title"
        onKeyDown={onDialogKeyDown}
        className="flex w-[896px] max-w-full flex-col gap-4 rounded-lg border border-border-default bg-surface p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="folder-picker-title" className="text-title-lg text-on-surface">
              {variant === 'project' ? 'Add a project folder' : 'Choose a folder to watch'}
            </h2>
            <p className="text-body-sm text-muted">
              Folders are read on this computer only. Files are never listed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-on-surface"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* A path can be pasted directly: walking from a drive is slow when the
            user already knows where the folder is (TECH_SPEC §5.1). */}
        <input
          ref={pathInputRef}
          type="text"
          value={pathInput}
          onChange={(event) => setPathInput(event.target.value)}
          onKeyDown={onPathInputKeyDown}
          placeholder="C:\Projects"
          aria-label="Folder path"
          spellCheck={false}
          className="h-8 w-full rounded-md border border-border-default bg-canvas px-3 font-mono text-mono-md text-on-surface placeholder:text-muted"
        />

        <nav aria-label="Location" className="flex flex-wrap items-center gap-1 text-body-sm">
          <button
            type="button"
            onClick={() => navigate(null)}
            className="rounded-sm px-1 text-link transition-colors hover:bg-surface-hover"
          >
            Drives
          </button>
          {trail.map((step, index) => (
            <span key={step.path} className="flex items-center gap-1">
              <ChevronRight size={12} aria-hidden="true" className="text-muted" />
              {index === trail.length - 1 ? (
                <span className="px-1 font-mono text-mono-sm text-on-surface">{step.label}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate(step.path)}
                  className="rounded-sm px-1 font-mono text-mono-sm text-link transition-colors hover:bg-surface-hover"
                >
                  {step.label}
                </button>
              )}
            </span>
          ))}
        </nav>

        {/* 320px of folders on canvas (DESIGN.md). Backspace goes up a level from
            anywhere in this list; Enter confirms the folder being viewed. */}
        <div
          ref={listRef}
          tabIndex={0}
          onKeyDown={onListKeyDown}
          aria-label="Subfolders"
          className="flex h-80 flex-col overflow-y-auto rounded-md border border-border-default bg-canvas"
        >
          {folder.status === 'loading' && <p className="p-3 text-body-sm text-muted">Reading folders…</p>}

          {folder.status === 'error' && (
            <p className="p-3 text-body-sm text-danger">
              {folder.error?.code === 'PATH_NOT_READABLE'
                ? `This folder cannot be read. Check the permissions for ${pathInput || folder.path}.`
                : (folder.error?.message ?? 'This folder cannot be opened.')}
            </p>
          )}

          {folder.status === 'ready' && folder.dirs.length === 0 && (
            <p className="p-3 text-body-sm text-muted">No subfolders here.</p>
          )}

          {folder.status === 'ready' &&
            folder.dirs.map((dir) => {
              const already = watchedKinds(config, dir.path);

              return (
                <div key={dir.path} className="flex items-center justify-between gap-2 border-b border-border-default last:border-b-0">
                  <button
                    type="button"
                    onClick={() => navigate(dir.path)}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-body-md text-on-surface transition-colors hover:bg-surface-hover"
                  >
                    <Folder size={16} aria-hidden="true" className="shrink-0 text-muted" />
                    <span className="truncate">{dir.name}</span>
                  </button>
                  {already && <span className="shrink-0 px-3 text-label-sm text-success">Already watched</span>}
                </div>
              );
            })}
        </div>

        {variant === 'watch' && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-label-sm text-muted">What to look for</legend>
            <KindToggle
              checked={kinds.git}
              onChange={(value) => setKinds((previous) => ({ ...previous, git: value }))}
              label="Git repos inside"
              description="Folders that contain a .git, up to the scan depth."
            />
            <KindToggle
              checked={kinds.local}
              onChange={(value) => setKinds((previous) => ({ ...previous, local: value }))}
              label="Non-Git folders"
              description="The folders directly inside, without Git."
            />
          </fieldset>
        )}

        {watched && (
          <p className="text-label-sm text-success">Already watched: this folder is in your config already.</p>
        )}

        {save.status === 'error' && (
          <p className="rounded-md border border-danger/30 bg-danger-tint px-3 py-2 text-body-sm text-danger">
            {save.error.code}: {save.error.message}
          </p>
        )}

        <div className="flex items-center justify-between gap-4 border-t border-border-default pt-4">
          <p className="min-w-0 flex-1 truncate font-mono text-mono-sm text-muted" title={folder.path ?? ''}>
            {folder.path ?? 'No folder selected yet.'}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirm}
              disabled={!canConfirm}
              className="h-8 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
