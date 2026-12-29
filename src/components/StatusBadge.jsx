// The badge classes from DESIGN.md > Components > Status, shared with the Local
// dropdown. Kept in one place (src/lib/badges.js) so StatusBadge and the
// dropdown can never drift apart.
import { badgeClasses } from '../lib/badges.js';

// A badge always carries its text, so the colour is never the only signal
// (DESIGN.md > Accessibility). `title` is optional and only the Error badge
// uses it: DESIGN.md > Keadaan wants the cause of a failed read reachable, and
// the row shows it in full in the detail panel.
export default function StatusBadge({ badge, title }) {
  return (
    <span
      role="status"
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-label-sm tabular-nums ${badgeClasses(badge.variant)}`}
    >
      {badge.label}
    </span>
  );
}
