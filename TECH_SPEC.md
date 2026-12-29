# TECH_SPEC: Local Project & Git Hub

Kontrak teknis v1. Perubahan desain dari rancangan awal dirangkum di §11.

## 1. Arsitektur

```text
launch-hub.vbs ──> node server/index.js (127.0.0.1:4173)
                        ├── /api/*  ──> scanner / gitService / metaService / launcher
                        │                    └── store ──> config.json, projects-meta.json
                        └── /*      ──> dist/ (React)
Edge --app=http://localhost:4173
```

Satu proses Node, tanpa database, dan tanpa internet kecuali untuk fetch/pull.

## 2. Stack

Node.js 22.12 atau lebih baru.

| Paket | Major | Jenis |
| :--- | :--- | :--- |
| `express` | 5 | dependency |
| `simple-git` | 4 | dependency |
| `react`, `react-dom` | 19 | devDependency |
| `vite` | 8 | devDependency |
| `@vitejs/plugin-react` | 6 | devDependency |
| `tailwindcss`, `@tailwindcss/vite` | 4 | devDependency |
| `lucide-react` | 1 | devDependency |
| `@fontsource/inter`, `@fontsource/jetbrains-mono` | 5 | devDependency |
| `concurrently` | 10 | devDependency |

Test memakai `node:test` bawaan. Font dipaketkan lokal agar tetap tampil saat offline.

```json
{
  "type": "module",
  "engines": { "node": ">=22.12" },
  "scripts": {
    "dev": "concurrently -k \"npm:dev:server\" \"npm:dev:web\"",
    "dev:server": "node --watch server/index.js --sandbox",
    "dev:web": "vite",
    "build": "vite build",
    "start": "node server/index.js",
    "sandbox": "node scripts/make-sandbox.js",
    "test": "node --test"
  }
}
```

Tailwind v4 memakai `@import "tailwindcss"` dan blok `@theme` di CSS, tanpa `tailwind.config.js`. Vite mem-proxy `/api` ke `http://127.0.0.1:4174` dengan `changeOrigin: true`, supaya header Host lolos pemeriksaan §8.1.

`--sandbox` membuat server memakai data di `sandbox/.data` dan port 4174. Jadi mode pengembangan tidak menyentuh data asli dan bisa berjalan bersamaan dengan aplikasi harian.

## 3. Struktur

```text
local-project-hub/
├── README.md  DESIGN.md  TECH_SPEC.md
├── package.json  vite.config.js  index.html  launch-hub.vbs
├── config.example.json
├── config.json             # tidak di-commit
├── projects-meta.json      # tidak di-commit
├── design-ref/             # referensi tampilan, bukan kode aplikasi
├── docs/screenshots/       # tangkapan layar untuk README
├── public/                 # logo.png, logo.ico
├── sandbox/                # project contoh, tidak di-commit
├── scripts/
│   └── make-sandbox.js
├── server/
│   ├── index.js            # app, middleware, route
│   ├── store.js            # baca/validasi/tulis JSON atomik
│   ├── paths.js            # normalizePath, pathKey
│   ├── folders.js          # isi folder untuk FolderPicker
│   ├── scanner.js          # penemuan project dan cache
│   ├── gitService.js
│   ├── metaService.js      # metadata, stack, mtime, jumlah file
│   └── launcher.js         # menjalankan editor
├── src/
│   ├── main.jsx  App.jsx  api.js  index.css
│   └── components/
│       ├── TopBar.jsx  ProjectTable.jsx  StatusBadge.jsx
│       └── DetailDrawer.jsx  SettingsModal.jsx  FolderPicker.jsx
└── test/
```

Lokasi `config.json` dan `projects-meta.json` adalah root repo, `sandbox/.data` dengan `--sandbox`, atau `HUB_DATA_DIR` bila di-set.

## 4. Data

### 4.1 `config.json`

```json
{
  "port": 4173,
  "gitRoots": [],
  "localRoots": [],
  "maxDepth": 2,
  "ignoredFolders": ["node_modules", ".venv", "venv", "vendor", "dist", "build", "__pycache__"],
  "editors": [
    {
      "id": "vscode",
      "name": "VS Code",
      "command": "code",
      "args": "{path}",
      "enabled": true
    },
    { "id": "terminal", "name": "Terminal", "command": "wt", "args": "-d {path}", "enabled": true },
    { "id": "explorer", "name": "Explorer", "command": "explorer", "args": "{path}", "enabled": true }
  ]
}
```

`gitRoots` dan `localRoots` kosong saat pertama dipasang dan hanya diisi oleh pilihan pengguna di web (§5.1). Tidak ada folder bawaan atau tebakan otomatis.

| Field | Validasi |
| :--- | :--- |
| `port` | Integer 1024–65535. Perubahan berlaku setelah restart |
| `gitRoots`, `localRoots` | Array path absolut. Path yang tidak ada boleh disimpan dan dilaporkan sebagai peringatan |
| `maxDepth` | Integer 1–5, hanya untuk `gitRoots` |
| `ignoredFolders` | Array nama folder, tidak peka huruf besar/kecil |
| `editors[].id` | Unik, `^[a-z0-9-]{1,40}$`, dibuat server dari `name` untuk entri baru |
| `editors[].name`, `command` | Tidak kosong |
| `editors[].args` | String yang memuat `{path}` |

`config.example.json` memakai struktur yang sama dengan command `code`, tanpa path pribadi. Bila launcher gagal menemukan `code` (§7), pengguna mengganti `command` editor itu dengan path lengkap `Code.exe` lewat Settings.

### 4.2 `projects-meta.json`

```json
{
  "manualLocalProjects": ["C:\\Projects\\Tugas-Akhir"],
  "hiddenPaths": [],
  "items": {
    "C:\\Projects\\Contoh": {
      "pinned": false,
      "mode": "local",
      "localStatus": "Done",
      "tags": ["kuliah", "php"],
      "note": "Sudah dikumpul"
    }
  }
}
```

- Semua field item opsional. Default: `pinned: false`, `tags: []`, `note: ""`, `localStatus: "In Progress"`.
- `mode: "local"` memaksa folder tampil sebagai Local walau punya `.git`. Convert to Git menghapus field ini.
- `localStatus`: `In Progress`, `Review`, `Done`, atau `Archive`.
- `tags`: huruf kecil, unik, maksimal 10 tag dengan panjang masing-masing 24 karakter. `note`: maksimal 2.000 karakter.
- Metadata tidak dihapus saat foldernya hilang, karena drive bisa saja sedang tidak terpasang.

### 4.3 Baca dan tulis

- Tulis ke `<nama>.tmp`, lalu `rename`. Antrekan penulisan per file agar perubahan bersamaan tidak saling menimpa.
- File belum ada: buat dari default. JSON tidak valid: jangan timpa, balas error `CONFIG_INVALID` yang menyebut nama file.
- `normalizePath` memakai `path.resolve` dan membuang garis miring di akhir. `pathKey` adalah hasilnya dalam huruf kecil, untuk perbandingan saja. Path yang disimpan dan ditampilkan mempertahankan huruf aslinya.

### 4.4 Objek Project

```js
{
  path: "C:\\Projects\\ContohApp",
  name: "ContohApp",
  type: "git",                 // "git" | "local"
  source: "scan",              // "scan" | "manual"
  stack: "PHP",                // string | null
  lastActivity: "2026-01-31T08:00:00.000Z", // ISO | null
  pinned: false, tags: [], note: "",
  git: {                       // null untuk local
    branch: "main",            // null saat detached
    detached: false,
    hasCommits: true,
    hasRemote: true,
    hasUpstream: true,
    changedCount: 3,
    ahead: 0, behind: 2,
    lastCommit: { hash: "a4f9c12", author: "Nama", message: "fix login", date: "..." } // atau null
  },
  local: null,                 // { status, fileCount, fileCountCapped } untuk local
  error: null                  // { code, message } bila project gagal dibaca
}
```

Server mengirim fakta. Frontend yang menyusun badge (§6.2).

## 5. Scanner

**Git (`gitRoots`)**
1. Root adalah kedalaman 0. Telusuri sampai `maxDepth`, root ikut diperiksa.
2. Folder dengan entri `.git` (folder atau file) adalah repo. Catat dan jangan masuk lebih dalam.
3. Lewati `ignoredFolders`, folder berawalan titik, symlink, dan junction.

**Local (`localRoots`)**
1. Hanya anak langsung dari root.
2. Lewati repo Git, folder yang menjadi induk repo hasil scan Git, dan aturan lewati yang sama.
3. Tambahkan `manualLocalProjects`. Bila folder manual punya `.git`, tampilkan sebagai Git.

**Gabungan**
- Duplikat disatukan lewat `pathKey`. Git menang atas Local, kecuali `mode: "local"`.
- Folder di `hiddenPaths` tidak dikirim.
- Root yang hilang atau tidak bisa dibaca masuk ke `warnings`. Scan tetap berjalan.

**Deteksi stack** memeriksa root folder saja, dan yang pertama cocok menang:

| Urutan | Penanda | Label |
| :--- | :--- | :--- |
| 1 | `composer.json` | PHP |
| 2 | `package.json` | Node / JS |
| 3 | `requirements.txt`, `pyproject.toml` | Python |
| 4 | `*.php` | PHP |
| 5 | `*.py` | Python |
| 6 | `index.html` | Static Web |
| 7 | `*.docx`, `*.pdf`, `*.xlsx` | Dokumen |

`composer.json` didahulukan karena project Laravel juga punya `package.json`.

**mtime dan jumlah file (Local)** ditelusuri maksimal 3 tingkat dan 2.000 file, dengan aturan lewati yang sama. Bila batas tercapai, `fileCountCapped` bernilai `true` dan UI menulis `2,000+`. mtime diambil dari file, bukan folder.

**Performa**
- Pembacaan Git maksimal 6 repo bersamaan.
- Hasil di-cache di memori. `GET /api/projects` memakai cache, `refresh=true` memindai ulang. Permintaan bersamaan memakai scan yang sedang berjalan.
- Aksi pada satu project hanya memperbarui project itu di cache. Perubahan root, kedalaman, atau ignore membuang seluruh cache.

### 5.1 Memilih folder di web

Browser tidak memberi path lengkap dari dialog folder bawaannya, jadi `FolderPicker` menelusuri folder lewat `GET /api/fs/dirs`. Pengguna juga bisa menempel path langsung.

1. Tanpa `path`, API mengembalikan daftar drive dan folder home. Dengan `path`, API mengembalikan subfoldernya, urut nama.
2. Yang dikirim hanya nama dan path folder. File tidak ditampilkan. Folder berawalan titik, symlink, dan junction dilewati. Folder tanpa izin baca dibalas `PATH_NOT_READABLE`.
3. Setelah memilih, pengguna menentukan isi yang dicari. Keduanya aktif secara default:

| Pilihan di UI | Disimpan ke |
| :--- | :--- |
| Git repos inside | `gitRoots` |
| Non-Git folders | `localRoots` |

4. Simpan lewat `PUT /api/config`, lalu pindai ulang. Dari Settings, penyimpanan terjadi saat `Save Changes`. Dari layar awal yang kosong, langsung setelah folder dipilih. Folder yang sudah terdaftar tidak ditambahkan dua kali.
5. Melepas folder hanya menghapusnya dari config. Metadata project tetap disimpan.

`FolderPicker` yang sama dipakai untuk menambah satu project manual.

## 6. Git

### 6.1 Aturan eksekusi

- Saat server mulai, set `process.env.GIT_TERMINAL_PROMPT = "0"` dan `process.env.GCM_INTERACTIVE = "never"`. Jangan pakai `.env()` dari simple-git.
- Timeout tanpa output: 15 detik untuk status/log, 60 detik untuk fetch/pull.
- `git.log()` hanya dipanggil bila repo punya commit.
- Hanya satu operasi tulis per repo pada satu waktu. Permintaan kedua dibalas `GIT_BUSY`.
- `pull` memakai `--ff-only`, sehingga tidak pernah membuat merge commit atau konflik.
- `fetch-all` berjalan maksimal 4 bersamaan. Satu kegagalan tidak menghentikan yang lain.

### 6.2 Badge

| Kondisi | Badge |
| :--- | :--- |
| `error` ada | `Error` |
| `changedCount > 0` | `Modified (N)` |
| `changedCount = 0`, tanpa ahead/behind | `Clean` |
| `ahead > 0` | tambah `Ahead N` |
| `behind > 0` | tambah `Behind N` |
| tanpa remote | tambah `No Remote` |

`N` adalah jumlah file dari `git status`, termasuk untracked. Tab **Dirty Only** berarti `changedCount > 0`. Ahead/behind mengacu pada fetch terakhir.

Kolom branch berisi `Detached` saat detached HEAD. Repo tanpa commit menampilkan `No commits yet` di Last Activity.

## 7. Menjalankan editor

`launcher.js` menerima entri editor dan path project.

1. Pecah `args` menjadi token lebih dulu, dengan menghormati tanda kutip ganda. Baru ganti `{path}` di tiap token dengan `token.replaceAll("{path}", () => projectPath)`; bentuk fungsi mencegah `$` dalam path ditafsirkan sebagai pola. Dengan urutan ini, spasi dalam path tidak memecah argumen dan path tidak perlu di-quote manual.
2. Cari `command`: path absolut dipakai langsung. Nama pendek dicari di `PATH` dengan ekstensi `.exe`, `.cmd`, lalu `.bat`.
3. Jalankan sesuai jenisnya:

```js
// .exe
spawn(file, args, { cwd: projectPath, detached: true, stdio: "ignore" });

// .cmd / .bat
const line = `"${[file, ...args].map((a) => `"${a}"`).join(" ")}"`;
spawn(process.env.ComSpec, ["/d", "/s", "/c", line], {
  cwd: projectPath, detached: true, stdio: "ignore",
  windowsHide: true, windowsVerbatimArguments: true,
});
```

4. Untuk jalur `.cmd`, tolak argumen yang memuat `"` atau pola `%NAMA%` dengan `EDITOR_ARGS_UNSAFE`, karena `cmd` tetap memperluas variabel di dalam tanda kutip. Sarankan memakai `.exe`.
5. Untuk `wt`, ganti `;` dalam path menjadi `\;`, karena `wt` membacanya sebagai pemisah perintah.
6. Balas sukses pada event `spawn` dan balas `EDITOR_NOT_FOUND` pada event `error`. Lalu panggil `unref()`. Kode keluar diabaikan.

Hasil uji di komputer target (Node 22.19, Windows 11):

| Cara | Hasil |
| :--- | :--- |
| `spawn("code")` | `ENOENT` |
| `spawn("code.cmd")` | `EINVAL` |
| `shell: true` dengan path berspasi dan `&` | Path terpecah, gagal |
| `.exe` langsung | Path utuh |
| `.cmd` dengan pola di atas | Path utuh |

`Code.exe`, `wt`, dan `explorer` belum diuji sampai jendelanya terbuka saat spesifikasi ini disusun.

## 8. API

### 8.1 Keamanan

- `app.listen(port, "127.0.0.1")`.
- Untuk semua `/api`: `Host` harus `localhost` atau `127.0.0.1` pada port server. Bila ada `Origin`, nilainya harus salah satu host itu pada port server, atau port 5173 dalam mode `--sandbox`. Selain itu balas 403.
- Tidak ada header CORS. Request yang mengubah data harus `Content-Type: application/json`. Batas body 100 KB.
- `path` dari client harus cocok dengan project yang dikenal server. Bila tidak, balas `PROJECT_NOT_FOUND`. Pengecualiannya hanya `GET /api/fs/dirs`, `PUT /api/config`, dan `POST /api/projects/local`, yang mewajibkan path absolut ke folder.

### 8.2 Format error

```json
{ "error": { "code": "EDITOR_NOT_FOUND", "message": "Editor program not found. Check its path in Settings." } }
```

| HTTP | Kode |
| :--- | :--- |
| 400 | `VALIDATION_ERROR`, `EDITOR_ARGS_UNSAFE` |
| 403 | `FORBIDDEN_ORIGIN`, `PATH_NOT_READABLE` |
| 404 | `PROJECT_NOT_FOUND`, `EDITOR_NOT_FOUND`, `PATH_NOT_FOUND`, `NOT_FOUND` (route `/api` tak dikenal) |
| 409 | `GIT_BUSY`, `NOT_FAST_FORWARD`, `ALREADY_GIT`, `ALREADY_EXISTS` |
| 500 | `CONFIG_INVALID`, `INTERNAL_ERROR` |
| 502 | `GIT_AUTH_FAILED`, `GIT_FAILED` |
| 504 | `GIT_TIMEOUT` |

### 8.3 Endpoint

| Method & path | Body / query | Respons sukses |
| :--- | :--- | :--- |
| `GET /api/health` | – | `{ ok: true, app: "local-project-hub" }` |
| `GET /api/presence` | – | `text/event-stream` berisi komentar keep-alive (stream read-only, satu per jendela hub) |
| `GET /api/projects` | `?refresh=true` | `{ projects, warnings, scannedAt }` |
| `POST /api/projects/open` | `{ path, editorId }` | `{ ok: true }` |
| `POST /api/projects/local` | `{ path }` | `{ project }` |
| `DELETE /api/projects/local` | `{ path }` | `{ ok: true }` |
| `PATCH /api/projects/meta` | `{ path, pinned?, tags?, localStatus?, note?, hidden? }` | `{ project }`, atau `{ project: null }` saat disembunyikan |
| `GET /api/projects/hidden` | – | `{ paths }` |
| `GET /api/git/changes` | `?path=` | `{ files: [{ path, code, additions, deletions }] }` |
| `POST /api/git/fetch` | `{ path }` | `{ project }` |
| `POST /api/git/pull` | `{ path }` | `{ project, filesChanged }` |
| `POST /api/git/fetch-all` | `{}` | `{ results: [{ path, ok, error? }] }` |
| `POST /api/git/init` | `{ path }` | `{ project }` |
| `GET /api/fs/dirs` | `?path=` (opsional) | `{ path, parent, dirs: [{ name, path }] }` |
| `GET /api/config` | – | `{ config }` |
| `PUT /api/config` | config lengkap | `{ config }` |

- **Remove from List:** project `manual` memakai `DELETE /api/projects/local`, project hasil scan memakai `hidden: true`. Keduanya tidak menyentuh foldernya.
- `PATCH meta` dengan `hidden: false` menerima path yang ada di `hiddenPaths`.
- `code` pada `changes` adalah `M`, `A`, `D`, `R`, `U`, atau `??`.
- `additions` dan `deletions` berasal dari `git diff --numstat HEAD`. Nilainya `null` untuk file untracked, file biner, dan repo tanpa commit.
- `git init` hanya membuat repo, tanpa commit dan tanpa `.gitignore`.
- Copy Path memakai `navigator.clipboard` di frontend.
- `GET /api/presence` hanya mengirim komentar SSE (`: connected`, `: keep-alive` tiap 25 detik) dan tidak pernah mengubah data. Halaman hub membuka satu `EventSource` selama jendela hidup; bila stream terakhir putus, server yang dijalankan dengan `--exit-on-idle` berhenti sendiri setelah 8 detik.
- Setiap route `/api` yang tidak dikenal membalas JSON 404. Fallback ke `index.html` memakai `'/{*splat}'` dan dipasang paling akhir.

## 9. Launcher

`launch-hub.vbs` **belum ada** dan dibuat pada tugas 3.5. Yang mengikat adalah perilaku berikut:

1. Folder aplikasi diambil dari lokasi skrip, bukan ditulis tetap.
2. Periksa `/api/health` lebih dulu. Bila server sudah menyala, jangan jalankan lagi.
3. Bila belum, jalankan server tanpa jendela CMD dan catat output ke `hub.log`.
4. Tunggu sampai `/api/health` siap, dengan batas waktu. Bila gagal, tampilkan pesan yang menyebut `hub.log`.
5. Buka Edge dalam mode `--app`. Bila Edge tidak ditemukan, buka browser default.
6. Port mengikuti `config.json`.

> **Contoh ilustrasi, bukan skrip jadi.** Jangan disalin mentah. Tulis implementasinya sendiri sesuai kondisi kode, lalu uji di Windows. Port dan path Edge di bawah hanya contoh.

```vbscript
' CONTOH ILUSTRASI, bukan skrip final
Option Explicit
Dim sh, fso, i, edge, baseUrl
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
baseUrl = "http://localhost:4173"

Function IsUp()
  Dim h
  IsUp = False
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setTimeouts 500, 500, 500, 1000
  h.open "GET", "http://127.0.0.1:4173/api/health", False
  h.send
  If Err.Number = 0 Then
    If h.status = 200 And InStr(h.responseText, "local-project-hub") > 0 Then IsUp = True
  End If
  On Error GoTo 0
End Function

If Not IsUp() Then
  sh.Run "cmd /c node server\index.js > hub.log 2>&1", 0, False
  For i = 1 To 40
    If IsUp() Then Exit For
    WScript.Sleep 250
  Next
End If

If Not IsUp() Then
  MsgBox "Server gagal menyala. Lihat hub.log di folder aplikasi.", 16, "Local Project Hub"
  WScript.Quit 1
End If

edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
If fso.FileExists(edge) Then
  sh.Run """" & edge & """ --app=" & baseUrl, 1, False
Else
  sh.Run baseUrl, 1, False
End If
```

Menutup jendela terakhir ikut menghentikan server bila server dinyalakan lewat `launch-hub.vbs`: skrip itu menjalankan `node server\index.js --exit-on-idle`, halaman hub memegang satu stream `GET /api/presence` per jendela, dan server berhenti 8 detik setelah stream terakhir putus. Tanpa flag itu (`npm start`, `npm run dev`) server tetap hidup setelah jendela ditutup; README menjelaskan cara menghentikannya. Bila port dipakai program lain, server mencatat pesan jelas lalu keluar.

Pola pemeriksaan dan penungguan pada contoh pernah dicoba dengan server tiruan. Contoh secara utuh belum pernah dijalankan.

## 10. Pengujian

### 10.1 Folder sandbox

`npm run sandbox` menghapus lalu membuat ulang `sandbox/` di root project. Skrip hanya boleh menghapus folder itu, setelah memastikan path-nya tepat `<root>/sandbox`.

```text
sandbox/
├── .data/                  # config.json dan projects-meta.json khusus dev
├── _remotes/               # bare repo sebagai remote lokal
├── git/
│   ├── repo-bersih  repo-berubah  repo-kosong  repo-detached
│   ├── repo-tanpa-remote  repo-ahead  repo-behind
│   └── grup/repo-dalam     # menguji kedalaman 2
└── lokal/
    ├── laporan-dokumen  praktikum-python  web-statis  laravel-contoh
    └── a & b's (x) 100%
```

- Config sandbox berisi port 4174 dan `gitRoots`/`localRoots` kosong, sehingga pemilihan folder ikut teruji. `npm run sandbox -- --with-roots` langsung mengisi keduanya dengan `sandbox/git` dan `sandbox/lokal`.
- Identitas commit di sandbox di-set per repo, tanpa mengubah konfigurasi Git global.
- Semua remote berupa path lokal, jadi fetch dan pull bisa diuji tanpa internet.

### 10.2 Test otomatis

Yang wajib punya test otomatis:
- Scanner: kedalaman, ignore, junction, duplikat, folder induk repo, root hilang.
- Stack: urutan prioritas, terutama Laravel.
- Git: repo kosong, bersih, berubah, detached, tanpa remote, ahead/behind memakai remote lokal.
- Launcher: pemecahan args, path `a & b's (x) 100%`, `.exe` dan `.cmd` tiruan, program tidak ada.
- Store: penulisan bersamaan, JSON rusak.
- API: Host/Origin asing ditolak, path tak dikenal ditolak.

UI diperiksa langsung di browser.

## 11. Perbedaan dari rancangan awal

| Rancangan awal | Spesifikasi ini | Alasan |
| :--- | :--- | :--- |
| Root ditulis di `config.json` (`D:\Projects`, `D:\Kuliah`) | Kosong, dipilih pengguna di web | Folder pantauan dipilih lewat web; komputer target juga tidak punya drive `D:` |
| Tidak ada data uji | Folder `sandbox/` | Project asli tidak tersentuh saat pengembangan |
| Tema tidak ditentukan | Gelap, mengikuti `design-ref/` | Tema gelap sesuai desain |
| Editor `code` | `Code.exe` dengan path lengkap | `spawn("code")` gagal di Windows |
| Path di-quote manual | Argumen dikirim sebagai array | Lebih aman untuk spasi dan `&` |
| VBS menunggu 1,2 detik | Memeriksa `/api/health` | Tidak gagal saat start lambat, dan tidak membuka server ganda |
| Lokasi VBS ditulis tetap | Diambil dari lokasi skrip | Folder bisa dipindah |
| Tidak ada endpoint fetch tunggal dan daftar file | Ditambahkan | Dibutuhkan tombol di drawer |
| Tidak ada cara menampilkan lagi folder tersembunyi | Ditambahkan di Settings | Tanpa itu, folder harus dipulihkan lewat edit JSON |
| Quick action Diff | Membuka drawer daftar file | Diff per baris di luar cakupan v1 |
| `git pull` | `git pull --ff-only` | Mencegah konflik dari dashboard |
| `config.json` ikut repo | Tidak di-commit | Berisi path pribadi |
