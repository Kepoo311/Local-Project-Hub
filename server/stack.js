import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

// TECH_SPEC §5 detection table, in its priority order. `composer.json` comes
// first because a Laravel project also carries `package.json`; a later marker
// must never override it. Each entry is a predicate over the folder's own
// entries, so a marker in a subfolder never counts.
const STACK_RULES = [
  { label: 'PHP', matches: (entries) => entries.has('composer.json') },
  { label: 'Node / JS', matches: (entries) => entries.has('package.json') },
  {
    label: 'Python',
    matches: (entries) => entries.has('requirements.txt') || entries.has('pyproject.toml'),
  },
  { label: 'PHP', matches: (entries) => hasExtension(entries, '.php') },
  { label: 'Python', matches: (entries) => hasExtension(entries, '.py') },
  { label: 'Static Web', matches: (entries) => entries.has('index.html') },
  {
    label: 'Dokumen',
    matches: (entries) =>
      hasExtension(entries, '.docx') || hasExtension(entries, '.pdf') || hasExtension(entries, '.xlsx'),
  },
];

// Lowercased, because Windows writes marker names in whatever case the tool
// that created them chose, while the table spells them lowercase.
function hasExtension(entries, extension) {
  for (const name of entries) {
    if (name.endsWith(extension)) return true;
  }

  return false;
}

async function readEntryNames(dir) {
  try {
    return new Set((await readdir(dir)).map((name) => name.toLowerCase()));
  } catch {
    // An unreadable folder has no readable markers; the project still lists.
    return new Set();
  }
}

// Returns the TECH_SPEC §5 label for the folder root, or null when no marker
// matches. Only the root is inspected: a marker one level down belongs to a
// different project (or a vendored dependency).
export async function detectStack(dir) {
  const entries = await readEntryNames(dir);
  const rule = STACK_RULES.find((candidate) => candidate.matches(entries));

  return rule?.label ?? null;
}

// TECH_SPEC §5 performance: the Local walk stops at 3 levels and 2,000 files,
// so one huge folder cannot make a rescan take minutes. Both caps exist
// because depth alone does not bound a wide tree (a `node_modules`-sized level).
export const LOCAL_WALK_MAX_DEPTH = 3;
export const LOCAL_FILE_LIMIT = 2000;

// A folder's activity is the newest file mtime inside it. Folders are skipped
// on purpose: a directory's mtime moves whenever a child is added or removed,
// which would report work that no file changed. `lstat` keeps links out of the
// walk, matching the skip rules the git scan uses (TECH_SPEC §5).
export async function measureLocalFolder({
  dir,
  isIgnored = () => false,
  maxDepth = LOCAL_WALK_MAX_DEPTH,
  fileLimit = LOCAL_FILE_LIMIT,
} = {}) {
  let fileCount = 0;
  let newest = null;
  let capped = false;

  async function walk(currentDir, depth) {
    let names;

    try {
      names = await readdir(currentDir);
    } catch {
      // A subfolder that cannot be read is skipped; the folder itself already
      // earned its place in the list.
      return;
    }

    for (const name of names) {
      // Same skip rules as the scan: dot entries and the ignored folder names
      // never contribute to the count or the activity. They are filtered before
      // the cap check, so a folder full of ignored names is never "capped".
      if (name.startsWith('.') || isIgnored(name)) continue;

      // Reaching the limit exactly is not the same as exceeding it, so the flag
      // is only set when there is one more countable file waiting.
      if (fileCount >= fileLimit) {
        capped = true;
        return;
      }

      const entryPath = path.join(currentDir, name);
      const info = await lstatOrNull(entryPath);

      if (!info) continue;

      if (info.isDirectory()) {
        // Folders at the depth limit are not entered: the cap is by
        // construction, so no level beyond maxDepth is ever counted.
        if (depth + 1 < maxDepth) await walk(entryPath, depth + 1);
        continue;
      }

      if (!info.isFile()) continue;

      fileCount += 1;
      const modified = await mtimeOf(entryPath, info);
      if (modified !== null && (newest === null || modified > newest)) newest = modified;
    }
  }

  await walk(dir, 0);

  // `capped` is set by the walk itself when it met a countable entry past the
  // limit; counting exactly the limit is not capped, which is why there is no
  // post-walk comparison here.

  return {
    fileCount,
    fileCountCapped: capped,
    lastActivity: newest === null ? null : new Date(newest).toISOString(),
  };
}

async function lstatOrNull(entryPath) {
  try {
    return await lstat(entryPath);
  } catch {
    return null;
  }
}

// The walk stops at the limit, so its own mtime is already at hand; reading it
// again would only be a race with whatever is writing the file right now.
async function mtimeOf(entryPath, info) {
  try {
    return (await stat(entryPath)).mtimeMs;
  } catch {
    return info.mtimeMs ?? null;
  }
}
