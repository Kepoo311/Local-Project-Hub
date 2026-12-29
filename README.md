# Local Project & Git Hub

<img src="public/logo.png" alt="Local Project & Git Hub logo" width="96" align="right" />

A single-user local Windows dashboard to monitor and open **Git repositories** and **non-Git project folders** from one table — their branch, dirty state, ahead/behind counts, last commit, and a launcher button for your editor, terminal, or file manager.

![Windows 10 / 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)
![Node.js >= 22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-5FA04E?logo=nodedotjs&logoColor=white)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![Tailwind CSS 4](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)

[Features](#features) · [Quick Start](#quick-start) · [Configuration](#configuration) · [Development](#development) · [Troubleshooting](#troubleshooting)

---

## Preview

![Main dashboard with a Git repository selected and its detail panel open](docs/screenshots/dashboard.png)

*The main table with a selected repository: branch chip, `Fetch` / `Pull`, `HEAD Commit`, `Changed Files`, `Tags`, and `Note`. Captured against the built-in sandbox.*

![Settings dialog showing the Workspace Paths and Custom Editors sections](docs/screenshots/settings.png)

*Settings: `Workspace Paths` (watched roots) and `Custom Editors` (row launcher buttons). Captured against the built-in sandbox.*

---

## Features

- **One table for everything** — Git repositories and plain folders side by side, with status badges (`Clean`, `Modified (N)`, `Ahead N`, `Behind N`, `No Remote`, `Error`), branch chips, stack type, and last activity.
- **Filter tabs and keyboard search** — `All`, `Git Repos`, `Dirty Only`, `Local / Tugas`, `Pinned`; press `/` to focus search and `Esc` to clear it.
- **Launch from the row** — one-click buttons for your configured editors (`VS Code`, `Terminal`, `Explorer` by default, plus any custom launcher); extra editors move into the `…` menu. Paths with spaces, `&`, or `%` are passed as single arguments, `;` is escaped for `wt`, and arguments cmd.exe cannot pass safely are rejected up front.
- **Safe Git actions** — `Fetch`, `Pull` (always `--ff-only`, so a diverged branch is refused instead of merged), `Fetch All` across every repo with a success/failure summary, and `Convert to Git Repo` for plain folders behind a confirmation dialog.
- **Changed Files at a glance** — the detail panel lists modified, added, deleted, renamed, and untracked files with per-file line counts.
- **Local metadata** — pin, tags, notes, and an `In Progress` / `Review` / `Done` / `Archive` status for non-Git projects, stored in a local JSON file.
- **No CMD window, no internet** — launched by a VBS script (or a Desktop shortcut) that runs the server hidden, opens Edge in `--app` mode, and stops the server when the last window closes.

---

## Tech Stack

| Layer | Choice |
| :--- | :--- |
| Runtime | Node.js `>=22.12`, ESM |
| Backend | Express 5, `simple-git` |
| Frontend | React 19, Vite 8, Tailwind CSS 4, `lucide-react`, self-hosted Inter / JetBrains Mono |
| Storage | Plain JSON files (`config.json`, `projects-meta.json`) — no database |
| Testing | Built-in `node:test` + `node:assert` (`npm test`) |
| Platform | Windows 10 / 11 (`launch-hub.vbs`, PowerShell shortcut script) |

---

## Quick Start

**Prerequisites:** Windows 10 or 11, Node.js `>=22.12`, and Git available on your `PATH`.

```bash
git clone https://github.com/Kepoo311/Local-Project-Hub.git
cd Local-Project-Hub
npm install
npm run build
```

`npm run build` creates `dist/`, which the server serves. Without it the page answers `UI is not built yet. Run "npm run build".`

### Create a Desktop shortcut (recommended)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1
```

This writes `Local Project Hub.lnk` to your Desktop, pointing at `wscript.exe` with `launch-hub.vbs` and the icon in `public\logo.ico`. Two optional parameters:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1 -Destination C:\temp\shortcut-test -Name "Hub Test"
```

- `-Destination` — folder for the `.lnk` file (default: your Desktop; created if missing).
- `-Name` — shortcut file name; `.lnk` is appended if you leave it off.

The shortcut resolves the app folder from the script's own location, so run the script again if you move or copy the folder.

### Or run without a shortcut

Double-click `launch-hub.vbs` in the app folder.

<details>
<summary><strong>What happens on launch?</strong></summary>

1. `launch-hub.vbs` reads `port` from `config.json` next to the script (falls back to `4173`).
2. It checks `GET http://127.0.0.1:<port>/api/health`. If the hub is already answering, no second server is started — you just get another window.
3. Otherwise it starts `node server\index.js --exit-on-idle` with no console window and writes stdout/stderr to `hub.log` in the app folder.
4. It waits up to 20 seconds for `/api/health`. On timeout it shows `The server did not start within 20 seconds. See hub.log in the app folder for details.` and exits with code 1.
5. It opens `http://localhost:<port>` in Microsoft Edge in `--app` mode (no tabs, no address bar). If `msedge.exe` is not found, the default browser is used.

Closing the **last** hub window stops the server started this way: the page holds one `GET /api/presence` stream while it is open, and with `--exit-on-idle` the server exits about 8 seconds after the last stream disconnects. Servers started with `npm start` or `npm run dev` do not receive that flag and keep running.

</details>

---

## Configuration

No folders are watched by default — you choose them in the UI:

- First run: the empty state shows **`Choose a folder to watch.`** with a **`Choose Folder`** button. The chosen folder is saved and scanned immediately.
- To add a single project: **`+ Add Local`** in the top bar.
- To add, remove, or change how a folder is watched (Git repos vs. non-Git folders): **Settings** (gear icon) → **`Workspace Paths`** → **`Add Folder`**.

Removing a folder from the list only stops scanning; nothing on disk is deleted or modified.

### Data files

All three live in the app folder and are gitignored:

| File | Contents | Committed? |
| :--- | :--- | :--- |
| `config.json` | Port, watched roots, scan depth, ignored folders, custom editors | No |
| `projects-meta.json` | Pins, tags, notes, Local status, manual projects, hidden projects | No |
| `hub.log` | Server output from the last `launch-hub.vbs` launch | No |

`config.json` is created from `config.example.json` on first start (with empty roots); `projects-meta.json` is created when first needed. `--sandbox` reads data from `sandbox/.data/` instead, and the `HUB_DATA_DIR` environment variable points at any other data folder (it wins over `--sandbox`).

### Port

The port comes from the `port` field in `config.json` (default `4173`, valid range `1024`–`65535`). To change it: stop the server, edit `"port"` in `config.json`, then start the app again — `launch-hub.vbs` reads the same value. An out-of-range value refuses to start with `config.json: port must be an integer between 1024 and 65535`.

### Custom editors

**Settings** → **`Custom Editors`** → **`Add Editor`** adds a row with `Label`, `Command / Executable Path`, and `Arguments`. `Arguments` must contain `{path}`; the project path is substituted per argument token, so paths with spaces or `&` stay intact. Rows can be toggled, edited, or deleted, and changes apply after `Save Changes`. Up to three enabled editors appear as buttons on each row; the rest go into the `…` menu.

### Ignored folders and hidden projects

**Settings** → **`Ignored Folders`** manages folder names skipped during scanning (defaults: `node_modules`, `.venv`, `venv`, `vendor`, `dist`, `build`, `__pycache__`). The same section lists **`Hidden Projects`** — projects removed with `Hide` — with a **`Show Again`** button to bring one back. Neither action touches files on disk; hidden projects stay out of the table until you show them again.

### Stopping the server

<details>
<summary><strong>How to stop the background server</strong></summary>

Closing the last window of a shortcut-launched app already stops it (see *Quick Start*). For a server started with `npm start` or `npm run dev`, or to stop one forcefully, open **Command Prompt** and find the process listening on the port:

```bat
netstat -ano | findstr :4173
```

```text
  TCP    127.0.0.1:4173         0.0.0.0:0              LISTENING       12345
```

The last number is the server PID. Stop it with:

```bat
taskkill /PID 12345 /F
```

`TIME_WAIT` rows are closed connections and need no action. If you changed the port, use that number in `findstr` (for example `findstr :5000`).

</details>

---

## Development

| Command | What it does |
| :--- | :--- |
| `npm install` | Install dependencies. |
| `npm run sandbox` | Recreate `sandbox/` with demo data: Git repos (`sandbox/git/`), local folders (`sandbox/lokal/`), local bare remotes (`sandbox/_remotes/`), and dev data (`sandbox/.data/`). Add `-- --with-roots` to pre-fill `gitRoots`/`localRoots`. |
| `npm run dev` | Run the sandbox API (`node --watch server/index.js --sandbox`, `127.0.0.1:4174`) and Vite (`:5173`) together. Open `http://localhost:5173`; Vite proxies `/api` to `4174`. Uses `sandbox/.data/`, never your real `config.json`. |
| `npm test` | Run the `node:test` suites against temporary folders. |
| `npm run build` | Build the frontend into `dist/`. |
| `npm start` | Serve the built app on `http://localhost:4173` using the real data folder. |

Notes:

- Vite uses port `5173` with `strictPort`, so `npm run dev` fails if that port is taken. In that case run the sandbox API alone: `node server/index.js --sandbox` (`127.0.0.1:4174`).
- `npm run sandbox` deletes and recreates `sandbox/`; it never touches root `config.json` or `projects-meta.json`.
- `--sandbox` keeps its own port (`4174`) and data folder, so dev can run alongside the daily app on `4173`.

### Project structure

```text
Local-Project-Hub/
├── server/            Express API: scanner, Git service, JSON store, launcher, presence stream
├── src/               React UI (components/, lib/, App.jsx, api.js)
├── test/              node:test suites for scanner, routes, and UI logic
├── scripts/           make-sandbox.js, create-shortcut.ps1
├── public/            logo.png, logo.ico
├── docs/screenshots/  README screenshots (captured against sandbox data)
├── design-ref/        UI design mockups (HTML + PNG)
├── launch-hub.vbs     Windows launcher (no CMD window)
├── config.example.json
├── TECH_SPEC.md       API, data, and behaviour contract
├── vite.config.js
└── package.json
```

---

## Troubleshooting

<details>
<summary><code>Cannot listen on http://127.0.0.1:4173. The port is already in use by another program.</code></summary>

Another program (or a leftover server) owns the port. Find and stop it with `netstat -ano | findstr :4173` followed by `taskkill /PID <pid> /F`, or change `port` in `config.json` and start again. The shortcut shows its timeout message after 20 seconds when this happens.
</details>

<details>
<summary><code>config.json is not valid JSON. Fix or delete the file, then restart. Looked for it in &lt;folder&gt;.</code></summary>

A hand-edited `config.json` (or `projects-meta.json`) failed to parse. The broken file is **never overwritten** — fix the syntax (usually a missing comma or quote), or delete it and start again to recreate it from `config.example.json` with empty roots.
</details>

<details>
<summary><code>UI is not built yet. Run "npm run build".</code></summary>

`dist/` is missing or stale. Run `npm run build`, then reload the page.
</details>

<details>
<summary>Editor button shows <code>Editor program not found. Check its path in Settings.</code></summary>

The editor's `command` is not on `PATH` and is not an existing absolute path. Open **Settings** → **`Custom Editors`**, edit that row, and set `Command / Executable Path` to the full path of the `.exe` (for example `C:\Users\<user>\AppData\Local\Programs\Microsoft VS Code\Code.exe`), then `Save Changes`. Also make sure `Arguments` still contains `{path}` — saving refuses rows without it.
</details>

<details>
<summary><code>This editor's arguments cannot be passed through cmd.exe because …</code> (<code>EDITOR_ARGS_UNSAFE</code>)</summary>

The editor is a `.cmd`/`.bat` file and its arguments contain a double quote or a `%NAME%` variable reference, which cmd.exe would expand or split. Point `Command / Executable Path` at the real `.exe` instead.
</details>

<details>
<summary>Fetch or Pull fails</summary>

Errors appear as a toast and stay until dismissed.

- `GIT_AUTH_FAILED` — the remote rejected your credentials. The app never shows a password prompt; fix the remote auth in a terminal or Git credential manager, then retry.
- `GIT_TIMEOUT` — a write operation (Fetch/Pull) produced no output within 60 seconds; reads time out after 15 seconds.
- `GIT_BUSY` — that repository is already running another write operation. Wait for it to finish.
- `NOT_FAST_FORWARD` — local and remote have diverged, so `pull --ff-only` refuses without touching files. Reconcile in a terminal.
- `ALREADY_GIT` — `Convert to Git Repo` was run on a folder that already has a `.git` entry.
</details>

---

## Related Documentation & License

- [`TECH_SPEC.md`](TECH_SPEC.md) — API endpoints, JSON schemas, error codes, and launch behaviour (the source of truth for how the hub works).

No license file is included in this repository.
