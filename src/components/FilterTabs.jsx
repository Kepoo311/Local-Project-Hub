import { RefreshCw } from 'lucide-react';

import { FILTER_TABS, tabTitle } from '../lib/filtering.js';

// DESIGN.md > Tab filter: five tabs with their count in brackets, the active one
// underlined in `link`, and `Last scan` plus a rescan icon button on the right.
//
// Plain buttons with aria-pressed rather than role="tab": real tab semantics owe
// the user arrow-key navigation between tabs, and this strip filters one table
// in place. A button per filter is honest and reachable with Tab alone.
export default function FilterTabs({ counts, active, onSelect, lastScan, scanning, onRescan }) {
  return (
    <nav
      aria-label="Project filters"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-border-default bg-surface px-4"
    >
      <div className="flex min-w-0 items-center gap-1">
        {FILTER_TABS.map(({ id }) => {
          const isActive = id === active;

          return (
            <button
              key={id}
              type="button"
              aria-pressed={isActive}
              onClick={() => onSelect(id)}
              // The 2px underline is the active state; the transparent border on
              // the others keeps every tab the same height so the row never jumps.
              className={`whitespace-nowrap border-b-2 px-3 py-2 text-label-md transition-colors ${
                isActive ? 'border-link text-on-surface' : 'border-transparent text-muted hover:text-on-surface'
              }`}
            >
              {tabTitle(id, counts[id] ?? 0)}
            </button>
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-2 py-2">
        {/* A rescan keeps the old rows on screen (DESIGN.md > Keadaan), so the
            only thing that changes is this text. */}
        <span className="font-mono text-mono-sm text-muted tabular-nums">
          {scanning ? 'Scanning…' : `Last scan: ${lastScan ?? 'never'}`}
        </span>
        <button
          type="button"
          onClick={onRescan}
          disabled={scanning}
          aria-label="Scan again"
          title="Scan again"
          className="flex size-7 items-center justify-center rounded-sm border border-transparent text-muted transition-colors hover:border-border-default hover:bg-surface-hover hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
