import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  addManualProject,
  fetchAllProjects,
  fetchProject,
  getConfig,
  getGitChanges,
  getHealth,
  getProjects,
  initGitRepo,
  openProject,
  patchProjectMeta,
  pullProject,
  removeManualProject,
} from './api.js';
import ConfirmDialog from './components/ConfirmDialog.jsx';
import DetailDrawer from './components/DetailDrawer.jsx';
import DetailPanel from './components/DetailPanel.jsx';
import FilterTabs from './components/FilterTabs.jsx';
import FolderPicker from './components/FolderPicker.jsx';
import ProjectTable from './components/ProjectTable.jsx';
import SearchBox from './components/SearchBox.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import Toast from './components/Toast.jsx';
import TopBar from './components/TopBar.jsx';
import { tabCounts } from './lib/filtering.js';
import { pathKey, watchedRootCount } from './lib/folders.js';
import { DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH } from './lib/localDetail.js';
import { tableState, warningRows } from './lib/tableState.js';
import { relativeTime } from './lib/time.js';
import { addToast, failureMessage, reduceToasts, toastAction } from './lib/toasts.js';
import { gitActionToast } from './lib/gitActions.js';
import { applyFetchAllResults, fetchAllButtonState, fetchAllToast } from './lib/fetchAll.js';
import { changesSignature, needsChangesFetch } from './lib/gitChanges.js';
import { holdPresence } from './lib/presence.js';
import {
  convertConfirmMessage,
  convertDialogPath,
  convertDialogTitle,
  convertToastMessage,
} from './lib/convertToGit.js';
import {
  COPY_PATH_TOAST,
  hideToastMessage,
  manualRemovedToastMessage,
  removeFromListRequest,
  undoOptions,
} from './lib/rowMenu.js';

// DESIGN.md > Layout: 768–1023px is the only range where the detail panel is
// a drawer. The bounds come from src/lib/localDetail.js so the breakpoint has
// one definition. `matchMedia` is absent in some test/browser setups, so the
// hook falls back to `false` (the desktop column stays as it was).
const DRAWER_QUERY = `(min-width: ${DRAWER_MIN_WIDTH}px) and (max-width: ${DRAWER_MAX_WIDTH}px)`;

// Windows paths compare case-insensitively (AGENTS.md pitfall), so every
// comparison of two project paths goes through pathKey. A missing side is
// never a match.
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return pathKey(a) === pathKey(b);
}

function useDrawerWidth() {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DRAWER_QUERY).matches,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;

    const media = window.matchMedia(DRAWER_QUERY);
    const onChange = () => setMatches(media.matches);

    onChange();
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  return matches;
}

// The tab strip, the search box and the folder picker all live in App because
// the table, the counts, the detail panel and the empty states read the same
// result: which of DESIGN.md > Keadaan the table area is in is decided once by
// `tableState` and rendered from that one `mode`.
export default function App() {
  const [health, setHealth] = useState({ status: 'loading', value: null, error: null });
  // `warnings` carries the config's missing-root notices, which Settings shows
  // next to the folder instead of refusing to save it (TECH_SPEC §4.1).
  const [config, setConfig] = useState({ status: 'loading', value: null, warnings: [], error: null });
  const [projects, setProjects] = useState({ status: 'loading', items: [], warnings: [], scannedAt: null, error: null });
  const [selectedPath, setSelectedPath] = useState(null);
  const [activeTab, setActiveTab] = useState('all');
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  // A separate flag from `pickerOpen`: the watch picker saves a root, the
  // project picker adds one manual folder through POST /api/projects/local.
  const [manualPickerOpen, setManualPickerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // DESIGN.md > Keadaan: a success toast goes on its own after four seconds, an
  // error stays until dismissed. The queue and its rules live in
  // src/lib/toasts.js so both halves are unit-tested.
  const [toasts, setToasts] = useState([]);
  const toastId = useRef(0);

  // Fetch and Pull (ticket 01) can run at the same time on different repos, one
  // operation per repo (TECH_SPEC §6.1), so the in-flight list is keyed by path.
  // Both the row menu and the detail panel read it to disable and relabel.
  const [gitRunning, setGitRunning] = useState([]);
  // The Local project waiting for the Convert to Git Repo confirmation dialog
  // (ticket 04). Cancelling clears it without calling anything.
  const [convertTarget, setConvertTarget] = useState(null);
  // Fetch All (ticket 03) is one request across every Git repo, so its in-flight
  // flag is separate from the per-repo list; the top bar button reads it to
  // disable itself and switch to `Fetching…`.
  const [fetchAllRunning, setFetchAllRunning] = useState(false);

  // The Changed Files list of the selected repo (ticket 02). It is fetched on
  // selection rather than with the scan, so GET /api/projects stays cheap; the
  // key is the pathKey of the project and the value is
  // `{ status, signature, files, error }`. The signature is what the row's git
  // facts said when the request started, which is how a stale answer is
  // dropped when the row or the selection changes while it is in flight.
  const [changesByPath, setChangesByPath] = useState({});

  const setRepoRunning = useCallback((projectPath, action) => {
    setGitRunning((current) => {
      const key = pathKey(projectPath);
      const rest = current.filter((entry) => pathKey(entry.path) !== key);
      return action ? [...rest, { path: projectPath, action }] : rest;
    });
  }, []);

  const pushToast = useCallback((kind, message, options = {}) => {
    toastId.current += 1;
    setToasts((current) =>
      addToast(current, {
        id: `toast-${toastId.current}`,
        kind,
        message,
        now: Date.now(),
        // `action` is the Undo button (DESIGN.md > Keadaan); `undoLabel` names
        // what it undoes for the button's accessible label.
        ...(options.action ? { action: options.action, undoLabel: options.undoLabel } : {}),
      }),
    );
  }, []);

  // `onToastAction` reads the queue from a ref, because its callback must stay
  // stable for the Toast interval while still seeing the latest toasts.
  const toastsRef = useRef([]);
  useEffect(() => {
    toastsRef.current = toasts;
  }, [toasts]);

  // The queue only changes through the tested reducer, so a `prune` from the
  // Toast interval and a `dismiss` from its button mean the same thing here.
  // An `action` click runs the toast's callback first, then removes the toast;
  // a failing undo becomes an error toast instead of vanishing silently.
  const onToastAction = useCallback(
    (action) => {
      if (action?.type === 'action') {
        const entry = toastAction(toastsRef.current, action.id);
        try {
          entry?.onSelect?.();
        } catch (error) {
          pushToast('error', failureMessage(error));
        }
      }
      setToasts((current) => reduceToasts(current, action));
    },
    [pushToast],
  );

  useEffect(() => {
    let cancelled = false;

    getHealth()
      .then((value) => {
        if (!cancelled) setHealth({ status: 'ready', value, error: null });
      })
      .catch((error) => {
        if (!cancelled) setHealth({ status: 'error', value: null, error });
      });

    // The config decides whether there is anything to scan: with no roots the
    // page shows the empty first screen instead of an empty table.
    getConfig()
      .then((result) => {
        if (!cancelled) {
          setConfig({ status: 'ready', value: result.config, warnings: result.warnings ?? [], error: null });
        }
      })
      .catch((error) => {
        if (!cancelled) setConfig({ status: 'error', value: null, warnings: [], error });
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // `load` needs to know whether there is anything worth keeping, and reading
  // it from a ref avoids re-creating the callback on every scan.
  const rowsRef = useRef(false);
  useEffect(() => {
    rowsRef.current = projects.items.length > 0;
  }, [projects.items]);

  const load = useCallback(
    ({ refresh = false } = {}) => {
      // A refresh keeps the rows and only flips the text to `Scanning…`
      // (DESIGN.md > Keadaan); the first load has nothing to keep.
      setProjects((previous) => ({ ...previous, status: previous.items.length > 0 ? 'refreshing' : 'loading', error: null }));

      // The promise is returned so a caller that just changed the list (Add
      // Local, a removed manual project) can select a row once the table has
      // been rebuilt, without guessing when that is.
      return getProjects({ refresh })
        .then((result) => {
          setProjects({ status: 'ready', items: result.projects, warnings: result.warnings, scannedAt: result.scannedAt, error: null });
          // Selecting the first project keeps the detail panel filled without a
          // click, as DESIGN.md asks. A refresh keeps the current choice.
          setSelectedPath((current) =>
            result.projects.some((p) => samePath(p.path, current)) ? current : (result.projects[0]?.path ?? null),
          );
        })
        .catch((error) => {
          // A failed rescan keeps the rows that were already on screen: the last
          // good data is more useful than an empty table. The failure becomes a
          // toast that stays until dismissed, because no other spot on the page
          // would explain why the rows did not change.
          if (rowsRef.current) pushToast('error', failureMessage(error));
          setProjects((previous) => ({ ...previous, status: 'error', error }));
        });
    },
    [pushToast],
  );

  useEffect(() => {
    load();
  }, [load]);

  // A saved folder is watched straight away: the config in state is replaced and
  // the scan runs again. The server already dropped its cache on the save, so a
  // plain GET /api/projects is a real rescan, not a cached answer.
  const onFolderSaved = useCallback(
    (saved) => {
      // The toast confirms the save and names nothing it cannot know: the picker
      // reports the saved config, not the chosen path.
      pushToast('success', 'Folder added to the watch list.');
      setConfig({ status: 'ready', value: saved, warnings: [], error: null });
      setPickerOpen(false);
      load();
    },
    [load, pushToast],
  );

  // Settings saves the same complete config, so it closes on success and the
  // table is rebuilt from a fresh scan. Warnings are whatever the server
  // reported for the roots just written, which is how a missing folder is
  // surfaced rather than refused (TECH_SPEC §4.1).
  const onSettingsSaved = useCallback(
    (result) => {
      pushToast('success', 'Settings saved.');
      setConfig({ status: 'ready', value: result.config, warnings: result.warnings ?? [], error: null });
      setSettingsOpen(false);
      load();
    },
    [load, pushToast],
  );

  // Editor buttons call the launcher (TECH_SPEC §7). Nothing on screen changes
  // while the editor starts, so a success is silent; a failure (missing editor
  // program, unsafe .cmd arguments) becomes an error toast with the API code
  // and message (DESIGN.md > Keadaan).
  const onOpenEditor = useCallback(
    (project, editor) => {
      openProject({ path: project.path, editorId: editor.id }).catch((error) => {
        pushToast('error', failureMessage(error));
      });
    },
    [pushToast],
  );

  // Pin and Local status write one project's metadata (TECH_SPEC §8.3). The
  // server answers with the updated row and has already replaced it in the scan
  // cache (TECH_SPEC §5 performance), so only that row is swapped here — no
  // `load()` and no rescan. `{ project: null }` means the project is no longer
  // listed, so its row is dropped. The promise resolves `true`/`false` so a
  // caller like Hide only shows its success toast after the write landed.
  const patchMeta = useCallback(
    // `throwOnError` lets the note editor show `CODE: message` under the
    // textarea instead of a toast, so the message sits next to the draft it
    // refused; every other caller keeps the toast and the boolean answer.
    (projectPath, changes, { throwOnError = false } = {}) => {
      return patchProjectMeta({ path: projectPath, ...changes })
        .then((result) => {
          const updated = result?.project ?? null;

          setProjects((previous) => ({
            ...previous,
            items: previous.items
              .map((project) => (samePath(project.path, projectPath) ? updated : project))
              .filter(Boolean),
          }));
          return true;
        })
        .catch((error) => {
          if (throwOnError) throw error;
          pushToast('error', failureMessage(error));
          return false;
        });
    },
    [pushToast],
  );

  // Fetch and Pull for one repo (ticket 01). The server answers the updated
  // row and has already replaced it in its scan cache (TECH_SPEC §5
  // performance), so only that row is swapped here — no `load()` and no rescan.
  // The row menu and the detail panel both call this, and the in-flight list
  // disables both actions on that repo while one runs (TECH_SPEC §6.1); a
  // failure is the `CODE: message` toast that stays until dismissed.
  const runGitAction = useCallback(
    (project, action) => {
      if (action !== 'fetch' && action !== 'pull') return Promise.resolve(false);

      const request = action === 'pull' ? pullProject : fetchProject;
      setRepoRunning(project.path, action);

      return request({ path: project.path })
        .then((result) => {
          const updated = result?.project ?? null;
          if (updated) {
            setProjects((previous) => ({
              ...previous,
              items: previous.items.map((entry) => (samePath(entry.path, updated.path) ? updated : entry)),
            }));
          }

          const toast = gitActionToast(action, updated ?? project, result);
          pushToast(toast.kind, toast.message);
          return true;
        })
        .catch((error) => {
          pushToast('error', failureMessage(error));
          return false;
        })
        .finally(() => {
          setRepoRunning(project.path, null);
        });
    },
    [pushToast, setRepoRunning],
  );

  // Fetch All (ticket 03): POST /api/git/fetch-all fetches every known Git
  // repo and reports one item per repo. The server has already swapped each
  // successful row in its scan cache, so a plain GET /api/projects (no
  // refresh, same scannedAt) answers the fresh rows; only the succeeded rows
  // are replaced here, so a failed repo keeps the facts it had. The toast names
  // how many worked and which repos failed, and stays until dismissed.
  const projectsRef = useRef([]);
  useEffect(() => {
    projectsRef.current = projects.items;
  }, [projects.items]);

  // Convert to Git Repo (ticket 04). The button and the `…` item only open the
  // confirmation dialog; nothing is called until Confirm, and Cancel/Esc close
  // with no request. On success the row the server answers is swapped in place
  // (no rescan) and the toast says the project name; a failure is the
  // `CODE: message` toast that stays until dismissed.
  const runConvertToGit = useCallback(
    (project) => {
      if (!project) return Promise.resolve(false);

      setConvertTarget(null);
      setRepoRunning(project.path, 'convert');

      return initGitRepo({ path: project.path })
        .then((result) => {
          const updated = result?.project ?? null;
          if (updated) {
            setProjects((previous) => ({
              ...previous,
              items: previous.items.map((entry) => (samePath(entry.path, updated.path) ? updated : entry)),
            }));
          }

          pushToast('success', convertToastMessage(updated ?? project));
          return true;
        })
        .catch((error) => {
          pushToast('error', failureMessage(error));
          return false;
        })
        .finally(() => {
          setRepoRunning(project.path, null);
        });
    },
    [pushToast, setRepoRunning],
  );

  // The dialog's Confirm button and Cancel/Esc both go through the same
  // handlers, so no path can run git init behind the user's back.
  const openConvertDialog = useCallback((project) => {
    if (!project) return;
    setConvertTarget(project);
  }, []);

  const closeConvertDialog = useCallback(() => setConvertTarget(null), []);

  const runFetchAll = useCallback(() => {
    if (fetchAllRunning) return Promise.resolve(false);

    setFetchAllRunning(true);

    return fetchAllProjects()
      .then(async (response) => {
        const results = Array.isArray(response?.results) ? response.results : [];

        if (results.some((item) => item?.ok === true)) {
          try {
            const refreshed = await getProjects();
            setProjects((previous) => ({
              ...previous,
              items: applyFetchAllResults(previous.items, results, refreshed?.projects),
            }));
          } catch (error) {
            // The fetch-all already happened; the summary below still tells the
            // user what the server did, and the rows refresh can wait for a rescan.
            pushToast('error', failureMessage(error));
          }
        }

        const toast = fetchAllToast(results, projectsRef.current);
        pushToast(toast.kind, toast.message);
        return true;
      })
      .catch((error) => {
        pushToast('error', failureMessage(error));
        return false;
      })
      .finally(() => {
        setFetchAllRunning(false);
      });
  }, [fetchAllRunning, pushToast]);

  // If the selected project is no longer in the list (a metadata patch hid it
  // or removed it), the selection falls back to the first remaining row, the
  // same rule the first load uses, so the detail panel is never left pointing
  // at a project that is gone.
  useEffect(() => {
    setSelectedPath((current) =>
      projects.items.some((project) => samePath(project.path, current))
        ? current
        : (projects.items[0]?.path ?? null),
    );
  }, [projects.items]);

  const onTogglePin = useCallback(
    (project) => patchMeta(project.path, { pinned: !project.pinned }),
    [patchMeta],
  );

  const onLocalStatusChange = useCallback(
    (project, value) => patchMeta(project.path, { localStatus: value }),
    [patchMeta],
  );

  // Tags and Note are saved through the same PATCH /api/projects/meta as pin
  // and status (TECH_SPEC §8.3). `patchMeta` already swaps the row with the
  // server's answer, which is what lets the note editor show `Saved` without
  // a rescan.
  const onTagsChange = useCallback(
    (project, tags) => patchMeta(project.path, { tags }),
    [patchMeta],
  );

  const onNoteSave = useCallback(
    (project, note) => patchMeta(project.path, { note }, { throwOnError: true }),
    [patchMeta],
  );

  // DESIGN.md > Layout: at 768–1023px a row click opens the detail panel as a
  // drawer from the right. From 1024px up the column is always visible, so the
  // drawer never opens there; closing happens on X, Esc or the backdrop.
  const drawerWidth = useDrawerWidth();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const onSelect = useCallback(
    (projectPath) => {
      setSelectedPath(projectPath);
      if (drawerWidth) setDrawerOpen(true);
    },
    [drawerWidth],
  );

  // Leaving the drawer range (a wider window) closes the drawer, so it can
  // never linger over the table; a removed row drops it through the `open`
  // condition in the render below.
  useEffect(() => {
    if (!drawerWidth) setDrawerOpen(false);
  }, [drawerWidth]);

  // Copy Path uses the browser clipboard (TECH_SPEC §8.3). A missing API or a
  // refused permission is reported with the same envelope shape as an API
  // error, so the toast always reads `CODE: message`.
  const onCopyPath = useCallback(
    (project) => {
      const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;

      if (!clipboard?.writeText) {
        pushToast('error', failureMessage({ code: 'CLIPBOARD_FAILED', message: 'The clipboard is not available in this browser.' }));
        return;
      }

      clipboard.writeText(project.path).then(
        () => pushToast('success', COPY_PATH_TOAST),
        (error) => {
          pushToast(
            'error',
            failureMessage({
              code: 'CLIPBOARD_FAILED',
              message: error?.message || 'The path could not be copied to the clipboard.',
            }),
          );
        },
      );
    },
    [pushToast],
  );

  // Hide and Remove from List both write `hidden: true` and never ask for
  // confirmation, because the toast's Undo brings the row back (DESIGN.md >
  // Keadaan). The folder on disk is never touched. Undo writes `hidden: false`
  // and reloads, since the server re-reads that one project into its cache.
  const undoHide = useCallback(
    (project) => {
      patchMeta(project.path, { hidden: false }).then((ok) => {
        if (ok) load();
      });
    },
    [load, patchMeta],
  );

  const hideProject = useCallback(
    (project) => {
      patchMeta(project.path, { hidden: true }).then((ok) => {
        if (!ok) return;
        pushToast(
          'success',
          hideToastMessage(project),
          undoOptions({ project, verb: 'hiding', onUndo: () => undoHide(project) }),
        );
      });
    },
    [patchMeta, pushToast, undoHide],
  );

  // Undo of Remove from List on a manual project: POST /api/projects/local puts
  // the folder back in manualLocalProjects and the table is reloaded from the
  // server, so the row comes back with its metadata intact.
  const undoRemoveManual = useCallback(
    (project) => {
      addManualProject({ path: project.path })
        .then(() => load())
        .catch((error) => pushToast('error', failureMessage(error)));
    },
    [load, pushToast],
  );

  // `+ Add Local` → FolderPicker (project variant) → POST /api/projects/local.
  // The rejection is re-thrown so the picker shows `CODE: message` and stays
  // open; a toast here would duplicate the message and the picker is the place
  // the user is looking. On success the picker closes, the new row is selected
  // after the table has been rebuilt from the server's answer.
  const onAddManual = useCallback(
    (path) =>
      addManualProject({ path }).then(({ project }) => {
        setManualPickerOpen(false);
        pushToast('success', `"${project.name}" was added to the list.`);
        return load().then(() => setSelectedPath(project.path));
      }),
    [load, pushToast],
  );

  // Remove from List picks its endpoint from the project's source (TECH_SPEC
  // §8.3): a manual entry is deleted from manualLocalProjects, a scanned one is
  // hidden. Both share Hide's contract (DESIGN.md > Keadaan): no confirmation
  // dialog, and the toast carries an Undo and says the folder was not deleted.
  // For a manual entry Undo is POST /api/projects/local plus a reload, because
  // the entry left the metadata file. The folder on disk is never touched.
  const onRemoveFromList = useCallback(
    (project) => {
      if (removeFromListRequest(project) !== 'delete') {
        hideProject(project);
        return;
      }

      removeManualProject({ path: project.path })
        .then(() => {
          setProjects((previous) => ({
            ...previous,
            items: previous.items.filter((entry) => !samePath(entry.path, project.path)),
          }));
          pushToast(
            'success',
            manualRemovedToastMessage(project),
            undoOptions({ project, verb: 'removing', onUndo: () => undoRemoveManual(project) }),
          );
        })
        .catch((error) => {
          pushToast('error', failureMessage(error));
        });
    },
    [hideProject, pushToast, undoRemoveManual],
  );

  // Relative text has to age on its own, or `just now` would still read the
  // same ten minutes later. One tick a minute is enough for `14m ago`; the
  // detail panel gets the same `now` so both agree.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Presence (TECH_SPEC §9): every hub window holds one stream open so a server
  // started by the shortcut knows when the last window closed. Only the server
  // with --exit-on-idle reacts to it; dev and npm start ignore it.
  useEffect(() => holdPresence(), []);

  const selected = projects.items.find((project) => samePath(project.path, selectedPath)) ?? null;

  // Changed Files (ticket 02): fetched when the selected project changes and
  // again when that row's git facts change (changedCount or the last commit
  // hash, e.g. after a Pull) or after a rescan reported a new scannedAt. Only
  // the selected project is ever asked for, so switching rows costs one read.
  // The request only writes its entry while the entry still carries the
  // signature it asked for, which is what drops a late answer for a path or a
  // version that has already been replaced.
  const selectedKey = selected ? pathKey(selected.path) : null;
  const selectedSignature = changesSignature(selected, projects.scannedAt);
  const selectedChanges = selectedKey ? (changesByPath[selectedKey] ?? null) : null;

  useEffect(() => {
    if (!selected || !selectedKey || !selectedSignature) return;
    if (!needsChangesFetch(selectedChanges, selectedSignature)) return;

    const key = selectedKey;
    const signature = selectedSignature;
    const requestPath = selected.path;

    setChangesByPath((current) => ({
      ...current,
      [key]: { status: 'loading', signature, files: current[key]?.files ?? [], error: null },
    }));

    getGitChanges({ path: requestPath })
      .then((result) => {
        setChangesByPath((current) => {
          if (current[key]?.signature !== signature) return current;
          return { ...current, [key]: { status: 'ready', signature, files: result?.files ?? [], error: null } };
        });
      })
      .catch((error) => {
        setChangesByPath((current) => {
          if (current[key]?.signature !== signature) return current;
          return { ...current, [key]: { status: 'error', signature, files: [], error } };
        });
      });
  }, [selected, selectedKey, selectedSignature, selectedChanges]);

  // The tab and the query narrow the table without touching the list itself, so
  // the counts in the brackets keep describing the whole scan.
  const counts = tabCounts(projects.items);
  const lastScan = relativeTime(projects.scannedAt, now);
  // `null` while the config is still on its way: the first screen must not flash
  // `Choose a folder to watch.` before the answer is known.
  const hasRoots = config.status === 'ready' ? watchedRootCount(config.value) > 0 : null;
  const view = tableState({
    status: projects.status,
    items: projects.items,
    hasRoots,
    tab: activeTab,
    query,
    error: projects.error,
  });
  const { visible, scanning, mode } = view;
  // The scan reports a missing root and the config reports it too; one row per
  // path is enough to explain it (DESIGN.md > Keadaan).
  const warnings = useMemo(
    () => warningRows([...(config.warnings ?? []), ...(projects.warnings ?? [])]),
    [config.warnings, projects.warnings],
  );
  // Filtering or searching a single project keeps its detail panel useful.
  const shownSelected = visible.some((project) => samePath(project.path, selectedPath)) ? selected : null;
  const hiddenCount = projects.items.length - visible.length;
  // DESIGN.md > Top bar: `Fetch All` is disabled when no Git project is listed
  // (a Local folder is not a Git repo) or while a fetch-all is running.
  const gitCount = projects.items.filter((project) => project.type === 'git').length;
  const fetchAll = fetchAllButtonState({ gitCount, running: fetchAllRunning });

  return (
    <div className="flex h-dvh flex-col bg-canvas">
      <TopBar
        onOpenSettings={config.status === 'ready' ? () => setSettingsOpen(true) : undefined}
        onAddLocal={config.status === 'ready' ? () => setManualPickerOpen(true) : undefined}
        onFetchAll={runFetchAll}
        fetchAll={fetchAll}
        search={<SearchBox value={query} onChange={setQuery} />}
      />

      <FilterTabs
        counts={counts}
        active={activeTab}
        onSelect={setActiveTab}
        lastScan={lastScan}
        scanning={scanning}
        onRescan={() => load({ refresh: true })}
      />

      {/* 70/30 split from 1024px up (DESIGN.md > Layout). minmax(0,1fr) lets the
          table column shrink: a grid track's default min-content floor is the
          table's widest cell, which would push the detail panel off screen. */}
      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
        <section className="flex min-h-0 min-w-0 flex-col gap-2 p-4">
          {/* One warning row per unreadable root (DESIGN.md > Keadaan). The
              warning names the path so the user can find it in Settings; the
              scan still ran for every other root, which is why this sits above
              the table instead of replacing it. */}
          {warnings.map((warning) => (
            <p
              key={warning.path}
              className="shrink-0 rounded-md border border-warning/30 bg-warning-tint px-3 py-2 text-body-sm text-warning"
            >
              {warning.message} <span className="font-mono break-all">{warning.path}</span>
            </p>
          ))}

          {/* The scan failed and there are no rows to fall back on. With rows
              on screen the failure is a toast and the table stays useful. */}
          {mode === 'error' && view.failure && (
            <p className="shrink-0 rounded-md border border-danger/30 bg-danger-tint px-3 py-2 text-body-sm text-danger">
              {view.failure.code}: {view.failure.message}
            </p>
          )}

          {(mode === 'table' || mode === 'loading') && (
            <>
              <ProjectTable
                projects={visible}
                selectedPath={selectedPath}
                onSelect={onSelect}
                loading={mode === 'loading'}
                editors={config.status === 'ready' ? (config.value.editors ?? []) : []}
                onOpenEditor={onOpenEditor}
                onTogglePin={onTogglePin}
                onLocalStatusChange={onLocalStatusChange}
                onCopyPath={onCopyPath}
                onHide={hideProject}
                onRemoveFromList={onRemoveFromList}
                onGitAction={runGitAction}
                onConvertToGit={openConvertDialog}
                gitRunning={gitRunning}
              />
              {/* DESIGN.md > Layout: `Showing 9 of 14 projects` only when the
                  filter is actually hiding something. */}
              {mode === 'table' && hiddenCount > 0 && (
                <p className="shrink-0 text-body-sm text-muted tabular-nums">
                  Showing {visible.length} of {projects.items.length} projects
                </p>
              )}
            </>
          )}

          {mode === 'no-folder' && (
            // DESIGN.md > Keadaan > Belum ada folder. Choosing a folder saves it
            // and scans immediately, with no Settings visit and no restart.
            <div className="flex flex-col items-start gap-3 rounded-md border border-border-default bg-surface px-4 py-6">
              <p className="text-title-md text-on-surface">Choose a folder to watch.</p>
              <p className="text-body-sm text-muted">
                The hub lists the Git repos and folders inside it. Nothing is added until you pick one.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="h-8 rounded-md bg-primary px-3 text-label-md text-on-primary transition-colors hover:bg-primary-hover"
              >
                Choose Folder
              </button>
            </div>
          )}

          {mode === 'clean' && <p className="text-body-sm text-muted">All repos are clean.</p>}

          {mode === 'no-matches' && (
            // DESIGN.md > Keadaan > Tidak ada hasil: one click drops both the
            // query and the tab, the two things that can empty this table.
            <div className="flex items-center gap-3">
              <p className="text-body-sm text-muted">No matching projects.</p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setActiveTab('all');
                }}
                className="h-7 rounded-md border border-border-default px-2 text-label-sm text-on-surface transition-colors hover:bg-surface-hover"
              >
                Clear Filters
              </button>
            </div>
          )}

          {mode === 'empty' && <p className="text-body-sm text-muted">No projects found in the watched folders yet.</p>}
        </section>

        <DetailPanel
          project={shownSelected}
          now={now}
          gitChanges={selectedChanges}
          onLocalStatusChange={onLocalStatusChange}
          onTagsChange={onTagsChange}
          onNoteSave={onNoteSave}
          onRemoveFromList={onRemoveFromList}
          onGitAction={runGitAction}
          onConvertToGit={openConvertDialog}
          gitRunning={gitRunning}
        />
      </main>

      <DetailDrawer
        open={drawerWidth && drawerOpen && Boolean(shownSelected)}
        onClose={() => setDrawerOpen(false)}
        project={shownSelected}
        now={now}
        gitChanges={selectedChanges}
        onLocalStatusChange={onLocalStatusChange}
        onTagsChange={onTagsChange}
        onNoteSave={onNoteSave}
        onRemoveFromList={onRemoveFromList}
        onGitAction={runGitAction}
        onConvertToGit={openConvertDialog}
        gitRunning={gitRunning}
      />

      {/* DESIGN.md > Keadaan: Convert to Git Repo asks for confirmation first.
          The dialog names the folder and says only a repo is created, with no
          commit; Cancel and Esc close it without running anything. */}
      {convertTarget && (
        <ConfirmDialog
          open
          title={convertDialogTitle()}
          message={convertConfirmMessage(convertTarget)}
          detail={convertDialogPath(convertTarget)}
          confirmLabel="Convert"
          onConfirm={() => runConvertToGit(convertTarget)}
          onClose={closeConvertDialog}
        />
      )}

      {settingsOpen && config.status === 'ready' && (
        <SettingsModal
          config={config.value}
          warnings={config.warnings}
          onClose={() => setSettingsOpen(false)}
          onSaved={onSettingsSaved}
          onProjectsChanged={() => load()}
        />
      )}

      {pickerOpen && (
        <FolderPicker
          open
          variant="watch"
          config={config.value}
          onClose={() => setPickerOpen(false)}
          onSaved={onFolderSaved}
        />
      )}

      {manualPickerOpen && (
        <FolderPicker
          open
          variant="project"
          config={config.value}
          onClose={() => setManualPickerOpen(false)}
          onPick={onAddManual}
        />
      )}

      {/* Always mounted so the aria-live region exists before the first toast
          arrives, which is what makes a screen reader announce it. */}
      <Toast toasts={toasts} onDismiss={onToastAction} />

      <footer className="flex shrink-0 items-center gap-2 border-t border-border-default px-4 py-2 font-mono text-mono-sm">
        {health.status === 'loading' && <span className="text-muted">Checking the API…</span>}

        {health.status === 'ready' && (
          <>
            <span className="text-muted">API</span>
            <span className={health.value.ok ? 'text-success' : 'text-danger'}>
              {health.value.ok ? 'ok' : 'not ok'}
            </span>
            <span className="text-border-default">|</span>
            <span className="text-muted">{health.value.app}</span>
          </>
        )}

        {health.status === 'error' && (
          <span className="text-danger">
            {health.error.code}: {health.error.message}
          </span>
        )}
      </footer>
    </div>
  );
}
