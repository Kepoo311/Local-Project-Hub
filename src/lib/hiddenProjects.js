// Hidden Projects > Show Again (DESIGN.md > Settings, ticket 06). The sequence
// is the promise the ticket makes: the PATCH lands first, then the table
// reloads even if re-reading the hidden list fails, and only then is the list
// refreshed. Kept as plain functions with injected effects so the order and the
// failure cases are tested without a DOM.

// `patch(target)` writes `hidden: false` and rejects on failure, in which case
// nothing else runs. `notify()` is the parent's table reload and is called as
// soon as the write landed, because the write cannot be undone by a failed
// re-read. `refresh()` re-reads GET /api/projects/hidden.
//
// Returns `{ ok: true, error }` when the write landed (error tells the caller
// whether the list refresh failed) and `{ ok: false, error }` when the write
// itself was refused.
export async function showAgainPath(targetPath, { patch, refresh, notify } = {}) {
  try {
    await patch(targetPath);
  } catch (error) {
    return { ok: false, error };
  }

  notify?.();

  try {
    await refresh();
    return { ok: true, error: null };
  } catch (error) {
    return { ok: true, error };
  }
}
