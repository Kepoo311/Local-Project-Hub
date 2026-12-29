import { Plus, RefreshCw, Settings } from 'lucide-react';

import { version } from '../../package.json';

// The top bar (DESIGN.md > Components > Top bar): identity on the left, the
// search box in the middle, and the action cluster on the right. `+ Add Local`
// (secondary) opens the folder picker for one manual project, `Fetch All`
// (primary) fetches every known Git repo, and Settings is the icon button next
// to it. The Fetch All label and disabled rule come from src/lib/fetchAll.js so
// the wording and the conditions are unit-tested.
export default function TopBar({
  onOpenSettings,
  onAddLocal,
  onFetchAll,
  fetchAll = { disabled: true, label: 'Fetch All' },
  search,
}) {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-border-default bg-surface px-4 py-2">
      {/* The frame is an inset outline, not a border: a border would shrink the
          logo's 32px box to 30px, and DESIGN.md asks for a 32px logo with an edge. */}
      <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-canvas outline-1 -outline-offset-1 outline-border-default">
        <img src="/logo.png" alt="" className="size-full object-cover" />
      </span>

      <h1 className="text-title-md text-on-surface">Local Project &amp; Git Hub</h1>

      {/* The version is read from package.json so it can never drift from the build. */}
      <span className="rounded-full border border-border-default bg-canvas px-2 py-0.5 font-mono text-mono-sm text-muted tabular-nums">
        v{version}
      </span>

      {/* The search box owns the space between the name and the actions. */}
      <div className="ml-auto w-full max-w-md lg:ml-6">{search}</div>

      {/* Pushed to the right end, where DESIGN.md puts the action cluster. Both
          buttons stay disabled until the config has loaded: Add Local needs the
          config for its picker, and Settings edits a draft of that config. */}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onAddLocal}
          disabled={!onAddLocal}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={16} aria-hidden="true" />
          Add Local
        </button>

        <button
          type="button"
          onClick={onFetchAll}
          disabled={fetchAll.disabled || !onFetchAll}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={16} aria-hidden="true" />
          {fetchAll.label}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          disabled={!onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="flex size-8 shrink-0 items-center justify-center rounded-md border border-transparent text-muted transition-colors hover:border-border-default hover:bg-surface-hover hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Settings size={16} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
