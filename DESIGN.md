---
version: alpha
name: Local Project & Git Hub
description: Dashboard developer gelap yang padat dan datar, bergaya GitHub Primer Dark.
colors:
  canvas: "#0D1117"
  surface: "#161B22"
  surface-hover: "#21262D"
  on-surface: "#E6EDF3"
  muted: "#8D96A0"
  border-default: "#30363D"
  primary: "#238636"
  primary-hover: "#1F7A31"
  on-primary: "#FFFFFF"
  secondary: "#21262D"
  secondary-hover: "#30363D"
  link: "#58A6FF"
  link-tint: "#162436"
  success: "#3FB950"
  success-tint: "#13261E"
  warning: "#D29922"
  warning-tint: "#282012"
  danger: "#F85149"
  danger-tint: "#2B1619"
  local: "#A371F7"
  local-tint: "#221A32"
typography:
  title-lg:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: "-0.2px"
  title-md:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: "-0.1px"
  body-md:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
  body-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
  label-md:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
  label-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
  label-xs:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
  mono-md:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: 500
    lineHeight: 18px
  mono-sm:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
rounded:
  sm: 4px
  md: 6px
  lg: 8px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
components:
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
  top-bar:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    padding: 16px
  table-header:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.muted}"
    typography: "{typography.label-sm}"
    padding: 12px
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    height: 44px
    padding: 12px
  table-row-hover:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.on-surface}"
  table-row-selected:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.link}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 32px
    padding: 12px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 32px
    padding: 12px
  button-secondary-hover:
    backgroundColor: "{colors.secondary-hover}"
    textColor: "{colors.on-surface}"
  button-icon:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.md}"
    size: 32px
  button-icon-hover:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.on-surface}"
  button-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    size: 28px
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 32px
    padding: 12px
  button-danger-hover:
    backgroundColor: "{colors.danger-tint}"
    textColor: "{colors.danger}"
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    height: 32px
    padding: 12px
  tab:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.label-md}"
    padding: 12px
  tab-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
    padding: 12px
  tab-indicator:
    backgroundColor: "{colors.link}"
    height: 2px
  branch-chip:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
    typography: "{typography.mono-sm}"
    rounded: "{rounded.sm}"
    padding: 8px
  badge-clean:
    backgroundColor: "{colors.success-tint}"
    textColor: "{colors.success}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  badge-modified:
    backgroundColor: "{colors.warning-tint}"
    textColor: "{colors.warning}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  badge-behind:
    backgroundColor: "{colors.danger-tint}"
    textColor: "{colors.danger}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  badge-ahead:
    backgroundColor: "{colors.link-tint}"
    textColor: "{colors.link}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  badge-local:
    backgroundColor: "{colors.local-tint}"
    textColor: "{colors.local}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  badge-neutral:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.muted}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 8px
  tag-git:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.label-xs}"
    rounded: "{rounded.sm}"
    padding: 4px
  tag-local:
    backgroundColor: "{colors.local-tint}"
    textColor: "{colors.local}"
    typography: "{typography.label-xs}"
    rounded: "{rounded.sm}"
    padding: 4px
  inset-panel:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: 12px
  drawer:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    width: "30%"
    padding: 16px
  modal:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
    width: 896px
  divider:
    backgroundColor: "{colors.border-default}"
    height: 1px
---

## Overview

Tampilan mengikuti referensi di `design-ref/`: gaya GitHub Primer Dark yang padat, datar, dan teknis. Tabel project adalah isi utama, dengan panel detail di sebelah kanan.

| File referensi | Isi |
| :--- | :--- |
| `design-ref/dashboard.png` | Layar utama dengan panel detail repo Git |
| `design-ref/settings.png` | Settings, bagian Custom Editors |
| `design-ref/*.html` | Kode mockup kedua layar |

Lihat kedua gambar sebelum membuat UI. File HTML hanya contoh untuk memeriksa ukuran dan susunan, **bukan kode jadi**: datanya palsu dan memakai CDN. Jika referensi berbeda dengan dokumen ini, dokumen ini yang berlaku.

Layar yang tidak ada di referensi (panel detail Local, pemilih folder, dan semua keadaan kosong/error) dirancang di dokumen ini dengan gaya yang sama.

## Colors

- **Canvas** untuk latar halaman, header tabel, input, dan panel dalam. **Surface** untuk bar, tabel, panel detail, dan modal.
- **Primary** (hijau) untuk aksi utama: `Fetch All`, `Add Editor`, `Save Changes`, dan toggle aktif.
- **Link** (biru) untuk fokus, tab aktif, nama project terpilih, dan hash commit.
- Warna status selalu berpasangan dengan latar `-tint` dan garis tepi warna yang sama pada opasitas 30%.

| Warna | Arti |
| :--- | :--- |
| Success | Clean, Done, file baru |
| Warning | Modified, In Progress, pin aktif |
| Danger | Behind, Error, hapus |
| Link | Ahead, Review |
| Local (ungu) | Project tanpa Git: stack dan tag-nya |
| Netral | Archive, No Remote, untracked |

`primary-hover` lebih gelap daripada di referensi (`#2EA043`), karena teks putih di atas warna aslinya kurang kontras.

Hanya ada tema gelap. Pasang `color-scheme: dark` pada `:root`. Isi `<meta name="theme-color">` dan latar `<html>` dengan nilai `canvas` langsung di `index.html`, supaya jendela tidak berkedip putih saat dibuka.

## Typography

**Inter** untuk antarmuka. **JetBrains Mono** untuk branch, path, hash, command, kode status file, dan waktu. Keduanya dipaketkan lewat `@fontsource`, tanpa CDN.

- Bobot yang dimuat: Inter 400, 500, 600 dan JetBrains Mono 500.
- Nama project memakai `label-md`, judul panel `title-md`, judul modal `title-lg`.
- Angka dan waktu memakai `tabular-nums`.

**Bahasa UI adalah Inggris**, mengikuti referensi. Tab `Local / Tugas` dan stack `Dokumen` tetap seperti di rancangan awal. Tombol dan tab memakai Title Case, sedangkan placeholder dan pesan memakai sentence case. Waktu ditulis ringkas: `14m ago`, `2h ago`, `3d ago`.

## Layout

```text
┌────────────────────────────────────────────────────────────────────┐
│ [logo] Local Project & Git Hub v1.0.0  [ Search…  / ]  + Add Local │
│                                              [Fetch All]  [gear]   │
├────────────────────────────────────────────────────────────────────┤
│ All (14)  Git Repos (9)  Dirty Only (3)  …    Last scan: 4m ago ↻  │
├──────────────────────────────────────────────┬─────────────────────┤
│ Project   Type/Branch  Status  Activity  Act │ api-gateway-v2      │
│ ─────────────────────────────────────────────│ path, branch        │
│ baris project                                │ HEAD Commit         │
│                                              │ Changed Files       │
│ Showing 9 of 14 projects                     │                     │
└──────────────────────────────────────────────┴─────────────────────┘
          70%                                            30%
```

Top bar sebenarnya satu baris; diagram memecahnya hanya karena lebar teks.

- Grid 8px dengan setengah langkah 4px. Padding halaman `{spacing.lg}`, padding sel 12px × 8px.
- Tabel dan panel detail dipisah garis 1px. Keduanya digulir sendiri-sendiri, dan header tabel tetap terlihat.
- Panel detail selalu tampil. Project pertama terpilih saat halaman dibuka.
- Kolom Project mengambil sisa ruang. Nama panjang diberi elipsis dan path lengkap di tooltip.
- Urutan baris: yang di-pin lebih dulu, lalu aktivitas terbaru.

| Lebar jendela | Penyesuaian |
| :--- | :--- |
| ≥ 1024px | Tabel 70%, panel detail 30% |
| 768–1023px | Tabel penuh. Panel detail muncul dari kanan selebar 400px saat baris diklik |
| < 768px | Kolom Activity dan Type / Branch pindah ke bawah nama project |

## Elevation & Depth

Tanpa bayangan, blur, dan gradient. Kedalaman hanya berasal dari dua tingkat warna, `canvas` dan `surface`, serta garis 1px `border-default`. Menu dan toast memakai `surface` dengan garis tepi yang sama. Latar belakang modal memakai `canvas` dengan opasitas 75%.

## Shapes

- `sm`: tag, chip branch, kode status file, tombol ikon dalam baris.
- `md`: tombol, input, tabel, panel dalam.
- `lg`: modal.
- `full`: badge status, jumlah file, label versi, toggle.

## Components

### Top bar
- Logo `public/logo.png` 32px dengan garis tepi, nama aplikasi, dan versi dari `package.json`.
- Pencarian dengan ikon di kiri dan petunjuk `/` di kanan. Placeholder: `Search projects, tags, or notes...`. Menyaring saat diketik. `/` memindahkan fokus ke sana, `Esc` mengosongkannya.
- `+ Add Local` (secondary) membuka pemilih folder untuk satu project. `Fetch All` (primary). Settings berupa tombol ikon.

### Tab filter
`All` · `Git Repos` · `Dirty Only` · `Local / Tugas` · `Pinned`, masing-masing dengan jumlah dalam kurung. Tab aktif memakai garis bawah 2px `link`. Di kanan ada `Last scan: 4m ago` dan tombol ikon untuk memindai ulang.

### Baris project
- **Project:** tombol pin, nama, dan maksimal 2 tag lalu `+N`. Pin aktif terisi dengan warna `warning`, yang belum aktif berupa garis `muted`. Tag project Git netral, tag project Local ungu.
- **Type / Branch:** Git memakai `branch-chip`. Local memakai `badge-local` berisi stack.
- **Status:** badge, atau dropdown berbentuk badge untuk Local.
- **Activity:** waktu relatif dengan font mono.
- **Actions:** tombol ikon 28px dengan tooltip dan `aria-label`, misalnya `Open MyApp in VS Code`.
- Klik baris memilih project dan menampilkannya di panel detail. Baris terpilih memakai `surface-hover` dan nama berwarna `link`. Nama juga berupa tombol supaya bisa dipilih dengan keyboard. Kontrol di dalam baris tidak ikut memilih baris.

Tombol Actions mengikuti editor yang aktif di Settings, maksimal 3. Sisanya masuk ke menu `…`. Editor `vscode`, `terminal`, dan `explorer` memakai ikon. Editor lain memakai dua huruf pertama namanya dengan font mono, supaya mudah dibedakan.

Menu `…`:
- Git: `Fetch`, `Pull`, `Copy Path`, `Hide`.
- Local: `Copy Path`, `Convert to Git Repo`, `Remove from List`.

### Status

| Kondisi | Teks | Komponen |
| :--- | :--- | :--- |
| Bersih | `Clean` | `badge-clean` |
| Ada perubahan | `Modified (4)` | `badge-modified` |
| Tertinggal | `Behind 3` | `badge-behind` |
| Lebih maju | `Ahead 1` | `badge-ahead` |
| Tanpa remote | `No Remote` | `badge-neutral` |
| Gagal dibaca | `Error` | `badge-behind` |

Badge bisa tampil berdampingan, misalnya `Modified (4)` dan `Behind 3`. `Clean` disembunyikan bila ada `Behind` atau `Ahead`. Dropdown Local: `In Progress` kuning, `Review` biru, `Done` hijau, `Archive` netral.

### Panel detail: Git
1. Nama, path, dan badge status. Di bawahnya chip branch, lalu tombol `Pull` dan `Fetch`.
2. Kotak `HEAD Commit`: hash 7 karakter, pesan, dan `Committed 2h ago by Nama`.
3. `Changed Files` dengan jumlahnya. Daftar setinggi maksimal 256px berisi kotak kode, path, dan `+42 -8`. File untracked menampilkan `untracked`.

Kode `M` dan `R` kuning, `A` hijau, `D` dan `U` merah, `??` netral. Path dipotong di tengah supaya nama file tetap terbaca.

### Panel detail: Local
1. Nama, path, dan badge stack. Di bawahnya dropdown status dan tombol `Convert to Git Repo`.
2. Kotak ringkas: jumlah file dan waktu perubahan terakhir.
3. `Tags`: tag yang bisa dihapus dan input untuk menambah.
4. `Note`: tersimpan otomatis 600 md setelah berhenti mengetik, dengan tulisan `Saved`.
5. `Remove from List` di bagian paling bawah.

Tag dan catatan juga tersedia untuk project Git, di bawah Changed Files.

### Settings
Modal selebar maksimal 896px: header, navigasi kiri 25%, isi 75%, dan footer. Item navigasi aktif memakai `surface-hover` dan garis kiri 2px `link`.

- **Workspace Paths:** daftar folder yang dipantau. Tiap baris berisi path, pilihan `Git repos` dan `Non-Git folders`, serta tombol hapus. Tombol `+ Add Folder` membuka pemilih folder.
- **Custom Editors:** tiap baris berisi toggle, nama, command dalam kotak mono, args, edit, dan hapus. Path panjang dipotong di tengah. Di bawahnya form `Add Custom Launcher` dengan tiga kolom, `Label`, `Command / Executable Path`, dan `Arguments`, serta tombol `+ Add Editor`.
- **Ignored Folders:** daftar nama folder yang dilewati saat memindai. Di bawahnya ada `Hidden Projects` dengan tombol `Show Again`, yang langsung berlaku.

Perubahan lain baru berlaku setelah `Save Changes`. `Cancel`, `Esc`, dan tombol tutup membuang perubahan, dengan konfirmasi bila ada yang belum disimpan. Error muncul di bawah field terkait.

### Pemilih folder
Modal dengan gaya yang sama, dari atas ke bawah:
1. Input path yang bisa ditempel langsung, dengan font mono.
2. Jejak lokasi yang bisa diklik, misalnya `C: › Projects › work`.
3. Daftar subfolder setinggi 320px di atas `canvas`. Klik atau `Enter` membuka folder, `Backspace` naik satu tingkat.
4. Pilihan `Git repos inside` dan `Non-Git folders`, keduanya aktif. Tidak muncul saat menambah satu project.
5. Path terpilih, `Cancel`, dan `Watch This Folder` atau `Add This Project`.

Folder yang sudah terdaftar diberi teks `Already watched`. Folder yang tidak bisa dibuka menampilkan pesan di dalam daftar.

### Keadaan

| Keadaan | Tampilan |
| :--- | :--- |
| Memuat pertama kali | 8 baris kerangka statis |
| Memindai ulang | Data lama tetap tampil, teks menjadi `Scanning…` |
| Belum ada folder | `Choose a folder to watch.` dan tombol `Choose Folder`. Pilihan langsung disimpan dan dipindai |
| Tidak ada hasil | `No matching projects.` dan tombol `Clear Filters` |
| Dirty Only kosong | `All repos are clean.` |
| Tidak ada file berubah | `No changed files.` |
| Belum ada commit | `No commits yet` |
| Project gagal dibaca | Badge `Error`, penyebabnya di panel detail |
| Folder tidak ditemukan | Satu baris peringatan di atas tabel dengan path-nya |
| Aksi berjalan | Tombol nonaktif dan label berubah, misalnya `Fetching…` |

Toast sukses hilang setelah 4 detik. Toast error tetap ada sampai ditutup. Hasil Fetch All menyebut jumlah berhasil dan nama repo yang gagal.

`Convert to Git Repo` memerlukan konfirmasi. `Hide` dan `Remove from List` tidak, karena ada toast dengan tombol `Undo` dan teks bahwa foldernya tidak dihapus.

### Ikon
Pakai `lucide-react`, bukan Material Symbols seperti di referensi, supaya tetap tampil saat offline. Ukuran 16px, atau 14px di dalam badge dan chip.

| Fungsi | Ikon |
| :--- | :--- |
| Pin, branch | `Pin`, `GitBranch` |
| Stack Local, dokumen | `Folder`, `FileText` |
| VS Code, terminal, explorer | `Code`, `SquareTerminal`, `FolderOpen` |
| Fetch, pull | `RefreshCw`, `Download` |
| Menu, settings, tutup | `Ellipsis`, `Settings`, `X` |
| Edit, hapus | `Pencil`, `Trash2` |

### Aksesibilitas
- Semua aksi bisa dijalankan dengan keyboard. Fokus memakai ring 2px `{colors.link}`.
- Modal mengunci fokus, menutup dengan `Esc`, dan mengembalikan fokus ke pemicunya.
- Badge selalu memuat teks, jadi tidak bergantung pada warna.
- Tabel memakai elemen `<table>` asli. Toast memakai `aria-live`.

### Gerak
Hover dan fokus 100 md, pergantian panel detail 150 md, keduanya `ease-out`. Tidak ada animasi berulang. Semua gerak dimatikan pada `prefers-reduced-motion`.

## Do's and Don'ts

- **Do** bandingkan hasil dengan gambar di `design-ref/` pada ukuran jendela 1280 × 1024.
- **Do** pakai token, termasuk saat menulis class Tailwind.
- **Do** periksa tampilan dengan nama folder panjang dan 50 baris data.
- **Don't** pakai bayangan, blur, gradient, glow, atau titik berkedip.
- **Don't** ambil warna neon dari logo untuk antarmuka.
- **Don't** pakai warna status sebagai hiasan.
- **Don't** pakai teks lebih kecil dari 12px.
- **Don't** buat `Open Diff View` atau menu `Appearance` dari referensi. Keduanya di luar cakupan v1.
