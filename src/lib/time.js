const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Returns null for a missing or unparsable date so the caller can choose the
// text for that case (a repo with no commits says `No commits yet`).
export function relativeTime(iso, now = Date.now()) {
  const then = Date.parse(iso ?? '');
  if (Number.isNaN(then)) return null;

  // A commit stamped slightly in the future (clock skew) is not an error worth
  // showing as a negative duration.
  const elapsed = Math.max(0, now - then);

  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;

  return `${Math.floor(elapsed / DAY)}d ago`;
}
