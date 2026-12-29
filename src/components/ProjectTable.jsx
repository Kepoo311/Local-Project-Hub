import { FolderOpen, GitBranch, Pin } from 'lucide-react';

import {
  fileCountLabel,
  projectBadges,
  tagClasses,
  tagVariant,
  visibleTags,
} from '../lib/badges.js';
import { pathKey } from '../lib/folders.js';
import { skeletonRows, errorCause } from '../lib/tableState.js';
import { relativeTime } from '../lib/time.js';
import LocalStatusSelect from './LocalStatusSelect.jsx';
import RowActions from './RowActions.jsx';
import StatusBadge from './StatusBadge.jsx';

function TagList({ tags, variant }) {
  const { shown, extra } = visibleTags(tags);

  if (shown.length === 0) return null;

  return (
    <>
      {shown.map((tag) => (
        <span
          key={tag}
          title={tag}
          className={`max-w-32 truncate rounded-sm px-1 py-0.5 text-label-xs ${tagClasses(variant)}`}
        >
          {tag}
        </span>
      ))}
      {extra > 0 && (
        <span className="text-label-xs text-muted" title={tags.slice(2).join(', ')}>
          +{extra}
        </span>
      )}
    </>
  );
}

// DESIGN.md > Baris project: an active pin is filled with `warning`, an inactive
// one is a `muted` outline. It is a real button so it can be tabbed to and
// pressed with Enter/Space; the global `:focus-visible` ring in index.css
// supplies the 2px `link` focus outline (DESIGN.md > Aksesibilitas). The click
// must not select the row, since a control inside a row is not a row click.
function PinButton({ project, onTogglePin }) {
  const label = project.pinned ? `Unpin ${project.name}` : `Pin ${project.name}`;

  return (
    <button
      type="button"
      aria-pressed={project.pinned}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onTogglePin?.(project);
      }}
      className={`inline-flex size-4 shrink-0 items-center justify-center rounded-sm transition-colors ${
        project.pinned ? 'text-warning' : 'text-muted hover:text-on-surface'
      }`}
    >
      <Pin size={14} fill={project.pinned ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  );
}

function BranchCell({ project }) {
  if (project.type === 'local') {
    // DESIGN.md > Baris project: a Local project shows `badge-local` with its
    // stack where a Git project shows its branch. `stack` is null when the
    // folder has no marker, and the badge still has to say something.
    return (
      <div className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-local/30 bg-local-tint px-2 py-0.5 text-label-sm text-local">
          <FolderOpen size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{project.stack ?? 'Local'}</span>
        </span>
        {/* The file count is a fact about the folder rather than a badge, so it
            rides under the stack. It reads `2,000+` when the walk stopped at
            the cap, which is the only case where the number is a lower bound. */}
        <span className="font-mono text-mono-sm text-muted tabular-nums">{fileCountLabel(project.local)}</span>
      </div>
    );
  }

  // DESIGN.md only names Detached; a read that failed has no branch to show.
  const label = project.git?.detached ? 'Detached' : (project.git?.branch ?? '—');

  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-canvas px-2 py-0.5 font-mono text-mono-sm text-on-surface">
      <GitBranch size={14} className="text-muted" aria-hidden="true" />
      {label}
    </span>
  );
}

function ActivityCell({ project }) {
  const time = relativeTime(project.lastActivity);

  // A repo with no commits has no date to show, and "just now" would be a lie.
  // A failed read is not an empty repo either, so it keeps the dash.
  const noCommits = !project.error && project.git && project.git.hasCommits === false;
  const text = noCommits ? 'No commits yet' : (time ?? '—');

  return <span className="font-mono text-mono-sm tabular-nums">{text}</span>;
}

function ProjectRow({
  project,
  selected,
  onSelect,
  editors,
  onOpenEditor,
  onTogglePin,
  onLocalStatusChange,
  onCopyPath,
  onHide,
  onRemoveFromList,
  onGitAction,
  onConvertToGit,
  gitRunning,
}) {
  const badges = projectBadges(project);
  const cause = errorCause(project);

  return (
    <tr
      aria-selected={selected}
      onClick={() => onSelect(project.path)}
      className={`cursor-pointer border-b border-border-default transition-colors last:border-b-0 ${
        selected ? 'bg-surface-hover' : 'hover:bg-surface-hover'
      }`}
    >
      <td className="px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <PinButton project={project} onTogglePin={onTogglePin} />
          <div className="flex min-w-0 items-center gap-1">
            <span
              title={project.path}
              className={`truncate text-label-md ${selected ? 'text-link' : 'text-on-surface'}`}
            >
              {project.name}
            </span>
            <TagList tags={project.tags} variant={tagVariant(project)} />
          </div>
        </div>
      </td>

      <td className="px-3 py-2">
        <BranchCell project={project} />
      </td>

      <td className="px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {/* A Local project's status is a dropdown; a Git project keeps the
              badges the scan produced (DESIGN.md > Baris project, > Status). */}
          {project.type === 'local' && !project.error ? (
            <LocalStatusSelect project={project} onLocalStatusChange={onLocalStatusChange} stopRowClick />
          ) : (
            badges.map((badge) => (
              <StatusBadge key={badge.key} badge={badge} title={badge.key === 'error' ? cause?.message : undefined} />
            ))
          )}
        </div>
      </td>

      <td className="whitespace-nowrap px-3 py-2 text-muted">
        <ActivityCell project={project} />
      </td>

      <td className="px-3 py-2">
        <RowActions
          project={project}
          editors={editors}
          onOpenEditor={onOpenEditor}
          onCopyPath={onCopyPath}
          onHide={onHide}
          onRemoveFromList={onRemoveFromList}
          onGitAction={onGitAction}
          onConvertToGit={onConvertToGit}
          gitRunning={gitRunning}
        />
      </td>
    </tr>
  );
}

// A real <table> (DESIGN.md > Accessibility) whose header sticks to the top of
// its own scroll container, so the columns stay readable while rows scroll.
//
// `loading` draws the skeleton instead of rows (DESIGN.md > Keadaan: `Memuat
// pertama kali | 8 baris kerangka statis`). The header and column widths stay
// the same, so the table does not jump when the first rows arrive. The blocks
// are plain `surface-hover` shapes with no pulse, because DESIGN.md forbids
// blinking dots and looping animation.
function SkeletonRow() {
  return (
    <tr aria-hidden="true" className="border-b border-border-default last:border-b-0">
      <td className="px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="size-4 shrink-0 rounded-sm bg-surface-hover" />
          <span className="h-3.5 w-40 max-w-full rounded-sm bg-surface-hover" />
        </div>
      </td>
      <td className="px-3 py-2">
        <span className="block h-5 w-24 rounded-sm bg-surface-hover" />
      </td>
      <td className="px-3 py-2">
        <span className="block h-5 w-20 rounded-full bg-surface-hover" />
      </td>
      <td className="px-3 py-2">
        <span className="block h-3.5 w-14 rounded-sm bg-surface-hover" />
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center justify-end gap-1">
          {[0, 1, 2, 3].map((slot) => (
            <span key={slot} className="size-7 rounded-sm bg-surface-hover" />
          ))}
        </div>
      </td>
    </tr>
  );
}

export default function ProjectTable({
  projects,
  selectedPath,
  onSelect,
  loading = false,
  editors = [],
  onOpenEditor,
  onTogglePin,
  onLocalStatusChange,
  onCopyPath,
  onHide,
  onRemoveFromList,
  onGitAction,
  onConvertToGit,
  gitRunning,
}) {
  const rows = loading ? skeletonRows() : projects.map((project) => ({ key: project.path, project }));

  return (
    <div
      aria-busy={loading}
      className="min-h-0 min-w-0 flex-1 overflow-auto rounded-md border border-border-default bg-surface"
    >
      <table className="w-full table-fixed border-collapse text-left">
        <colgroup>
          <col className="w-[30%]" />
          <col className="w-[20%]" />
          <col />
          <col className="w-32" />
          <col className="w-36" />
        </colgroup>
        <thead className="sticky top-0 z-10">
          <tr className="border-b border-border-default bg-canvas">
            <th scope="col" className="px-3 py-2 text-label-sm text-muted">
              Project
            </th>
            <th scope="col" className="px-3 py-2 text-label-sm text-muted">
              Type / Branch
            </th>
            <th scope="col" className="px-3 py-2 text-label-sm text-muted">
              Status
            </th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 text-label-sm text-muted">
              Activity
            </th>
            <th scope="col" className="px-3 py-2 text-right text-label-sm text-muted">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) =>
            loading ? (
              <SkeletonRow key={row.key} />
            ) : (
              <ProjectRow
                key={row.key}
                project={row.project}
                selected={pathKey(row.project.path) === pathKey(selectedPath ?? '')}
                onSelect={onSelect}
                editors={editors}
                onOpenEditor={onOpenEditor}
                onTogglePin={onTogglePin}
                onLocalStatusChange={onLocalStatusChange}
                onCopyPath={onCopyPath}
                onHide={onHide}
                onRemoveFromList={onRemoveFromList}
                onGitAction={onGitAction}
                onConvertToGit={onConvertToGit}
                gitRunning={gitRunning}
              />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
