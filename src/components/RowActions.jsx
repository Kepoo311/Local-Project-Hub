import { useEffect, useId, useRef, useState } from 'react';
import { Code, Ellipsis, FolderOpen, SquareTerminal } from 'lucide-react';

import {
  editorIconKey,
  editorMonogram,
  moreActionsLabel,
  openEditorLabel,
  splitRowEditors,
} from '../lib/rowActions.js';
import { rowMenuItems } from '../lib/rowMenu.js';

// DESIGN.md > Ikon: vscode -> Code, terminal -> SquareTerminal, explorer ->
// FolderOpen. The helper hands back a key so the mapping is testable without
// React; this is where the key becomes a component.
const ICONS = {
  code: Code,
  terminal: SquareTerminal,
  explorer: FolderOpen,
};

function EditorGlyph({ editor }) {
  const key = editorIconKey(editor.id);

  if (key) {
    const Icon = ICONS[key];
    return <Icon size={16} aria-hidden="true" />;
  }

  // DESIGN.md > Baris project: any other editor shows the first two letters of
  // its name in JetBrains Mono, so custom launchers stay distinguishable.
  return (
    <span aria-hidden="true" className="font-mono text-label-xs leading-none">
      {editorMonogram(editor.name)}
    </span>
  );
}

function RowIconButton({ label, onClick, children }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // The row itself is a selection target, so a click inside an action must
      // not also select the row (DESIGN.md > Baris project).
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
      className="inline-flex size-7 items-center justify-center rounded-sm text-muted transition-colors hover:bg-canvas hover:text-on-surface"
    >
      {children}
    </button>
  );
}

// The `…` menu from DESIGN.md > Baris project: the overflow editors from
// `splitRowEditors` first, then the Fetch / Pull / Copy Path / Hide (or Remove
// from List) items `rowMenuItems` decides for this project. Every enabled item
// closes the menu after running; a disabled Git action stays in place with its
// `Fetching…` / `Pulling…` label so the row keeps explaining why it is blocked.
function OverflowMenu({ project, items, menuItems, onOpenEditor }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const disabled = items.length === 0 && menuItems.length === 0;
  const label = moreActionsLabel(project.name);

  useEffect(() => {
    if (!open) return undefined;

    function onPointerDown(event) {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    }

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  // The menu can empty while it is open (editors reloaded), and an empty menu
  // would leave focus stranded; closing keeps the trigger as the focus target.
  useEffect(() => {
    if (open && disabled) setOpen(false);
  }, [open, disabled]);

  // Focus moves to the first item once the menu is actually in the DOM. An
  // effect is used instead of requestAnimationFrame because the menu mounts
  // on the render after setOpen, which a frame callback can beat.
  useEffect(() => {
    if (!open || disabled) return;
    menuRef.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
  }, [open, disabled]);

  function closeMenu({ focusTrigger = false } = {}) {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }

  function openMenu() {
    if (disabled) return;
    setOpen(true);
  }

  // Enter and Space already open the menu through the button's click handler;
  // Esc only has to close one that is already open (DESIGN.md > Aksesibilitas).
  function onTriggerKeyDown(event) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      closeMenu({ focusTrigger: true });
    }
  }

  function onMenuKeyDown(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeMenu({ focusTrigger: true });
      return;
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    event.preventDefault();
    // Disabled items cannot take focus, so the arrow keys skip them.
    const menuItems = [...(menuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') ?? [])];
    if (menuItems.length === 0) return;

    const current = menuItems.indexOf(document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    menuItems[(current + step + menuItems.length) % menuItems.length]?.focus();
  }

  const itemClass =
    'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-label-sm text-on-surface transition-colors hover:bg-canvas focus:bg-canvas';

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={disabled ? `${label} — no actions available yet` : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className="inline-flex size-7 items-center justify-center rounded-sm text-muted transition-colors hover:bg-canvas hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <Ellipsis size={16} aria-hidden="true" />
      </button>

      {open && !disabled && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          // DESIGN.md > Elevation: a menu is `surface` with the same 1px edge,
          // no shadow.
          className="absolute right-0 z-30 mt-1 min-w-40 rounded-md border border-border-default bg-surface p-1"
        >
          {items.map((editor) => (
            <button
              key={editor.id}
              type="button"
              role="menuitem"
              onClick={() => {
                closeMenu();
                onOpenEditor?.(project, editor);
              }}
              className={itemClass}
            >
              <EditorGlyph editor={editor} />
              {editor.name}
            </button>
          ))}

          {menuItems.map((item) => (
            <button
              key={item.key ?? item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled === true}
              onClick={() => {
                if (item.disabled) return;
                closeMenu();
                item.onSelect?.();
              }}
              className={`${itemClass} disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// The Actions cell of one project row (DESIGN.md > Baris project). `editors`
// is the config's editor list: disabled ones never become a button. The menu
// items come only from `rowMenuItems`, so the menu, its disabled states and the
// endpoints it calls are decided in one place (src/lib/rowMenu.js).
export default function RowActions({
  project,
  editors,
  onOpenEditor,
  onCopyPath,
  onHide,
  onRemoveFromList,
  onGitAction,
  onConvertToGit,
  gitRunning,
}) {
  const { visible, overflow } = splitRowEditors(editors);
  const handlers = {
    fetch: () => onGitAction?.(project, 'fetch'),
    pull: () => onGitAction?.(project, 'pull'),
    'copy-path': onCopyPath,
    'convert-to-git': onConvertToGit,
    hide: onHide,
    'remove-from-list': onRemoveFromList,
  };
  const menuItems = rowMenuItems(project, gitRunning).map((item) => ({
    key: item.key,
    label: item.label,
    disabled: item.disabled,
    onSelect: () => handlers[item.key]?.(project),
  }));

  return (
    // The cell stops the click here so neither an action nor the menu can
    // select the row, which is the row's own click target.
    <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
      {visible.map((editor) => (
        <RowIconButton
          key={editor.id}
          label={openEditorLabel(project.name, editor.name)}
          onClick={() => onOpenEditor?.(project, editor)}
        >
          <EditorGlyph editor={editor} />
        </RowIconButton>
      ))}

      <OverflowMenu project={project} items={overflow} menuItems={menuItems} onOpenEditor={onOpenEditor} />
    </div>
  );
}
