import { Download, FolderOpen, GitBranch, RefreshCw, Trash2, X } from 'lucide-react';

import { fileCountLabel, projectBadges, tagVariant } from '../lib/badges.js';
import { CONVERT_TO_GIT_HINT, canConvertToGit, panelKind, updatedLabel } from '../lib/localDetail.js';
import { convertingLabel } from '../lib/convertToGit.js';
import { gitActionLabel, gitActionRunning } from '../lib/gitActions.js';
import {
  CHANGES_LIST_CLASS,
  MAX_PATH_CHARS,
  changesErrorText,
  codeBoxClass,
  diffParts,
  truncateMiddle,
} from '../lib/gitChanges.js';
import { errorCause } from '../lib/tableState.js';
import { relativeTime } from '../lib/time.js';
import LocalStatusSelect from './LocalStatusSelect.jsx';
import NoteEditor from './NoteEditor.jsx';
import StatusBadge from './StatusBadge.jsx';
import TagsEditor from './TagsEditor.jsx';

// DESIGN.md > Panel detail: Local: `1. Nama, path, dan badge stack`. The stack
// is null for a folder without a marker, and an empty badge would read as a
// broken one, so the dash says "nothing detected" instead.
function StackBadge({ stack }) {
  if (typeof stack !== 'string' || stack.trim() === '') {
    return <span className="text-body-sm text-muted">—</span>;
  }

  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-local/30 bg-local-tint px-2 py-0.5 text-label-sm text-local">
      <FolderOpen size={14} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{stack}</span>
    </span>
  );
}

// DESIGN.md > Panel detail: Local: the summary box with the file count and the
// last change. `fileCountLabel` answers `2,000+ files` at the walk cap, which
// is the only count that is a lower bound.
function LocalSummary({ project, now }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-label-sm text-muted">Summary</h3>
      <div className="rounded-md border border-border-default bg-canvas px-3 py-2">
        <p className="font-mono text-mono-sm text-on-surface tabular-nums">{fileCountLabel(project.local)}</p>
        <p className="text-body-sm text-muted tabular-nums">{updatedLabel(project, now)}</p>
      </div>
    </section>
  );
}

// DESIGN.md > Panel detail: Git: HEAD Commit. A failed read has no commit to
// report, so the caller skips this section; `No commits yet` under the error
// box would claim the repo is simply empty, which is a different state.
function GitHeadCommit({ project, now }) {
  const commit = project.git?.lastCommit;

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-label-sm text-muted">HEAD Commit</h3>
      <div className="rounded-md border border-border-default bg-canvas px-3 py-2">
        {commit ? (
          <>
            <p className="font-mono text-mono-sm text-link">{commit.hash.slice(0, 7)}</p>
            <p className="text-body-md text-on-surface">{commit.message}</p>
            <p className="text-body-sm text-muted">
              Committed {relativeTime(commit.date, now) ?? 'at an unknown time'} by {commit.author}
            </p>
          </>
        ) : (
          <p className="text-body-sm text-muted">No commits yet</p>
        )}
      </div>
    </section>
  );
}

// DESIGN.md > Panel detail: Git: `Changed Files` with its count right under
// HEAD Commit. The list is capped at 256px and scrolls on its own; each row is
// a coloured code box, a middle-truncated path, and `+42 -8` or `untracked`.
//
// The three states the ticket names: a clean repo reads `No changed files.`, a
// failed fetch puts one error line inside the section (never a toast, because
// the list is the only place this failure belongs), and a project that failed
// its git read renders no section at all — the caller skips it, since the
// error box above already explains that row.
function ChangedFiles({ changes }) {
  const files = Array.isArray(changes?.files) ? changes.files : [];
  const count = files.length;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-label-sm text-muted">Changed Files</h3>
        {changes?.status !== 'error' && (count > 0 || changes?.status === 'ready') && (
          <span className="rounded-full bg-surface-hover px-2 py-0.5 font-mono text-mono-sm text-muted tabular-nums">
            {count}
          </span>
        )}
      </div>

      {changes?.status === 'error' ? (
        <p className="break-words rounded-md border border-danger/30 bg-danger-tint px-3 py-2 text-body-sm text-danger">
          {changesErrorText(changes.error)}
        </p>
      ) : count === 0 ? (
        // Only a finished, empty answer claims the repo is clean; while the
        // first read is still in flight there is nothing honest to show yet.
        changes?.status === 'ready' && <p className="text-body-sm text-muted">No changed files.</p>
      ) : (
        <ul
          aria-label="Changed files"
          className={`divide-y divide-border-default rounded-md border border-border-default bg-canvas ${CHANGES_LIST_CLASS}`}
        >
          {files.map((file) => (
            <li
              key={`${file.code}:${file.path}`}
              className="flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-surface-hover"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`inline-flex h-5 w-6 shrink-0 items-center justify-center rounded-sm border font-mono text-mono-sm ${codeBoxClass(file.code)}`}
                >
                  {file.code}
                </span>
                <span className="truncate font-mono text-mono-sm text-on-surface" title={file.path}>
                  {truncateMiddle(file.path, MAX_PATH_CHARS)}
                </span>
              </div>
              <span className="flex shrink-0 items-center gap-1 font-mono text-mono-sm tabular-nums">
                {diffParts(file).map((part) => (
                  <span
                    key={part.kind}
                    className={
                      part.kind === 'added'
                        ? 'text-success'
                        : part.kind === 'removed'
                          ? 'text-danger'
                          : 'text-muted'
                    }
                  >
                    {part.text}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// DESIGN.md > Panel detail: Git: `Di bawahnya chip branch, lalu tombol Pull
// dan Fetch.` The branch chip is the same `branch-chip` style as the row and
// sits on its own line; the two buttons follow underneath with the DESIGN.md >
// Ikon glyphs (`Download` for Pull, `RefreshCw` for Fetch). While one runs both
// are disabled and the running one reads `Fetching…` / `Pulling…` (DESIGN.md >
// Keadaan); the state comes from src/lib/gitActions.js so the row menu and the
// panel cannot disagree.
function GitBranchActions({ project, onGitAction, gitRunning }) {
  const branch = project.git?.branch;
  const state = gitActionRunning(gitRunning, project.path);
  const running = state.running ?? null;

  const buttonClass =
    'flex h-8 items-center gap-1.5 rounded-md border border-border-default bg-secondary px-3 text-label-sm text-on-surface transition-colors hover:bg-secondary-hover disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <div className="flex flex-col items-start gap-2">
      <span className="inline-flex items-center gap-1 rounded-sm border border-border-default bg-canvas px-2 py-1 font-mono text-mono-sm text-on-surface">
        <GitBranch size={14} className="text-link" aria-hidden="true" />
        {branch ?? 'Detached'}
      </span>

      <div className="flex items-center gap-2">
        {/* DESIGN.md lists Pull first, then Fetch, left to right. */}
        <button
          type="button"
          disabled={state.pull}
          onClick={() => onGitAction?.(project, 'pull')}
          className={buttonClass}
        >
          <Download size={14} className="text-muted" aria-hidden="true" />
          {gitActionLabel('pull', running)}
        </button>
        <button
          type="button"
          disabled={state.fetch}
          onClick={() => onGitAction?.(project, 'fetch')}
          className={buttonClass}
        >
          <RefreshCw size={14} className="text-muted" aria-hidden="true" />
          {gitActionLabel('fetch', running)}
        </button>
      </div>
    </div>
  );
}

// The content of the detail panel, shared by the desktop column and the
// 768–1023px drawer (DESIGN.md > Layout). `onClose` is only passed by the
// drawer, which needs a visible way out; the desktop column never shows one.
//
// Tags and Note are rendered for both project kinds (DESIGN.md > Panel detail:
// "Tag dan catatan juga tersedia untuk project Git"), and the two kinds keep
// their own sections apart: a Local project never renders HEAD Commit and a
// Git project never renders the Local summary box.
export function DetailContent({
  project,
  now,
  gitChanges,
  onLocalStatusChange,
  onTagsChange,
  onNoteSave,
  onRemoveFromList,
  onGitAction,
  onConvertToGit,
  gitRunning,
  onClose,
}) {
  if (!project) {
    return (
      <p className="text-body-sm text-muted">Select a project to see its details.</p>
    );
  }

  const kind = panelKind(project);
  const badges = projectBadges(project);
  // DESIGN.md > Keadaan: a project that failed to read shows the `Error` badge
  // and its cause here, so the row and the panel agree on one explanation.
  const cause = errorCause(project);
  const convertible = canConvertToGit(project);
  // While a convert is running the button is disabled and reads `Converting…`
  // (DESIGN.md > Keadaan), the same state the row menu gets from rowMenuItems.
  const converting = gitActionRunning(gitRunning, project.path).running === 'convert';

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="min-w-0 truncate text-title-md text-on-surface" title={project.name}>
            {project.name}
          </h2>
          <div className="flex shrink-0 items-center gap-1">
            <div className="flex flex-wrap justify-end gap-1">
              {kind === 'local' && !cause ? (
                <StackBadge stack={project.stack} />
              ) : (
                badges.map((badge) => <StatusBadge key={badge.key} badge={badge} />)
              )}
            </div>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close details"
                title="Close details"
                className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-hover hover:text-on-surface"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <p className="truncate font-mono text-mono-sm text-muted" title={project.path}>
          {project.path}
        </p>
      </div>

      {cause && (
        <div className="rounded-md border border-danger/30 bg-danger-tint px-3 py-2">
          <p className="text-label-sm text-danger">{cause.code}</p>
          <p className="break-words text-body-sm text-danger">{cause.message}</p>
        </div>
      )}

      {kind === 'local' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <LocalStatusSelect project={project} onLocalStatusChange={onLocalStatusChange} />
            {/* DESIGN.md > Panel detail: Local: the `Convert to Git Repo` button.
                It is active for a folder with no `.git` and opens the
                confirmation dialog (ticket 04); a folder that already has a
                repo keeps the disabled hint. While the conversion runs the
                button is disabled and reads `Converting…` (DESIGN.md > Keadaan). */}
            <button
              type="button"
              disabled={!convertible || converting}
              onClick={() => onConvertToGit?.(project)}
              title={convertible ? CONVERT_TO_GIT_HINT : 'This folder already has a Git repository.'}
              className="flex h-8 items-center gap-1 rounded-md border border-border-default bg-secondary px-3 text-label-md text-on-surface transition-colors hover:bg-secondary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <GitBranch size={14} aria-hidden="true" />
              {converting ? convertingLabel(true) : 'Convert to Git Repo'}
            </button>
          </div>

          <LocalSummary project={project} now={now} />
        </>
      )}

      {kind === 'git' && project.git && !cause && (
        <GitBranchActions project={project} onGitAction={onGitAction} gitRunning={gitRunning} />
      )}

      {kind === 'git' && project.git && !cause && <GitHeadCommit project={project} now={now} />}

      {kind === 'git' && project.git && !cause && <ChangedFiles changes={gitChanges} />}

      <section className="flex flex-col gap-2">
        <h3 className="text-label-sm text-muted">Tags</h3>
        <TagsEditor
          tags={project.tags ?? []}
          variant={tagVariant(project)}
          onSave={(nextTags) => onTagsChange?.(project, nextTags)}
        />
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-label-sm text-muted">Note</h3>
        {/* Keyed on the path so a project switch remounts the editor and its
            cleanup flushes the pending save for the project being left. */}
        <NoteEditor
          key={project.path}
          note={project.note ?? ''}
          onSave={(nextNote) => onNoteSave?.(project, nextNote)}
        />
      </section>

      {(kind === 'local' || project.source === 'manual') && (
        // DESIGN.md > Panel detail: Local: `Remove from List` at the very
        // bottom. `mt-auto` keeps it there when the panel has room to spare.
        // A manual Git project gets it too: DELETE is the only way it leaves
        // manualLocalProjects (TECH_SPEC §8.3). App picks DELETE for a manual
        // entry and `hidden: true` with an Undo toast for a scanned one; the
        // folder on disk is never touched.
        <div className="mt-auto border-t border-border-default pt-4">
          <button
            type="button"
            onClick={() => onRemoveFromList?.(project)}
            className="flex h-8 w-full items-center justify-center gap-1 rounded-md border border-border-default bg-surface px-3 text-label-md text-danger transition-colors hover:bg-danger-tint"
          >
            <Trash2 size={14} aria-hidden="true" />
            Remove from List
          </button>
        </div>
      )}
    </>
  );
}

// The desktop column of the detail panel, always visible from 1024px up
// (DESIGN.md > Layout). Below that the panel is hidden and the 768–1023px
// range uses DetailDrawer instead.
export default function DetailPanel({ project, now, onClose, ...rest }) {
  return (
    <aside className="hidden min-h-0 min-w-0 flex-col gap-4 overflow-y-auto border-l border-border-default bg-surface p-4 lg:flex">
      <DetailContent project={project} now={now} onClose={onClose} {...rest} />
    </aside>
  );
}
